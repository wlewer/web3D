/**
 * 训练日志体检：把 COLMAP + openSplat 日志折成「录制有效度」判据。
 * 用法：node scripts/analyze-training-log.mjs <uid|日志路径>
 * 输出：控制台摘要 + .workbuddy/training-audit-<uid>.json
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = process.argv[2];
if (!arg) { console.error('usage: node scripts/analyze-training-log.mjs <uid|log-path>'); process.exit(2); }
const logPath = arg.endsWith('.log') ? arg : path.join('backend', 'logs', 'opensplat', `${arg}.log`);
if (!fs.existsSync(logPath)) { console.error(`log not found: ${logPath}`); process.exit(1); }
const text = fs.readFileSync(logPath, 'utf8');
const uid = path.basename(logPath).replace(/\.log$/, '');

const num = (re) => {
  const g = re.flags.includes('g') ? re : new RegExp(re.source, re.flags + 'g');
  const m = [...text.matchAll(g)];
  return m.length ? Number(m[m.length - 1][1].replace(/,/g, '')) : null;
};

const features = num(/Features:\s+([\d,]+)/g);
const matches = num(/(\d[\d,]*)\s+inlier matches/i);
const registered = num(/(?:Registered|注册)[^\d]*(\d+)/i);
const points3d = num(/points3D[^\d]*(\d+)/i);
const steps = num(/(?:step|迭代)[^\d]*(\d+)/gi);
const loss = num(/loss[=:\s]+([0-9.]+)/i);
const elapsed = num(/Elapsed time:\s*([0-9.]+)\s*\[minutes\]/gi);
const totalMs = num(/TOTAL_ELAPSED_MS=(\d+)/);
const failed = /ERROR|failed to create sparse model|失败/i.test(text);
const plyLogged = (text.match(/([\w.-]+\.ply)/g) || []).pop() || null;
const plyPath = path.join('models', 'opensplat', `${uid}.ply`);
const ply = fs.existsSync(plyPath) ? `${uid}.ply` : null;
const knownPoses = /colmap=known_poses/.test(text);
const imagesN = num(/colmap=known_poses images=(\d+)/g);
const pointsNraw = num(/points=(\d+)/g);
const pointsN = pointsNraw != null && pointsNraw >= 100 ? pointsNraw : null; // <100 视为旧日志口径(字典键数)，不当真

// 步进速率：首末 step 与时间差
const stepRe = /\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]PROGRESS=\d+ step=(\d+)\/(\d+)/g;
const stepMatches = [...text.matchAll(stepRe)];
let rate = null;
let etaSec = null;
if (stepMatches.length >= 2) {
  const a = stepMatches[0]; const b = stepMatches[stepMatches.length - 1];
  const ta = Date.parse(a[1].replace(' ', 'T'));
  const tb = Date.parse(b[1].replace(' ', 'T'));
  const ds = Number(b[2]) - Number(a[2]);
  const dt = (tb - ta) / 1000;
  if (ds > 0 && dt > 0) {
    rate = +(dt / ds).toFixed(3);
    const remain = Number(b[3]) - Number(b[2]);
    etaSec = Math.round(remain * rate);
  }
}

const checks = knownPoses ? [
  { name: '已知位姿帧数', value: imagesN, pass: imagesN != null && imagesN >= 8, hint: '少于 8 帧训练不稳定' },
  { name: '初始点云', value: pointsN ?? '未记录', pass: pointsN == null || pointsN >= 500, hint: '点数过少会影响初始化（旧日志只记键数，标未记录）' },
  { name: '训练步数', value: stepMatches.length ? Number(stepMatches[stepMatches.length-1][2]) : null, pass: stepMatches.length > 0, hint: '未起步=训练未开始' },
  { name: '产物 PLY', value: ply, pass: !!ply, hint: '无 PLY=本轮未完成' },
] : [
  { name: 'COLMAP 特征点', value: features, pass: features != null && features >= 200, hint: '特征过少说明纹理/光照不足或图片糊' },
  { name: '匹配内点', value: matches, pass: matches == null || matches >= 100, hint: '内点少=视角重叠不足' },
  { name: '注册相机', value: registered, pass: registered == null || registered >= 6, hint: '注册率低=位姿解算失败，常见于帧间差异过大' },
  { name: '稀疏点', value: points3d, pass: points3d == null || points3d >= 500, hint: '点云过稀=视差/覆盖不足' },
  { name: '训练步数', value: steps, pass: steps != null && steps > 0, hint: '未到步数=训练中断' },
  { name: '产物 PLY', value: ply, pass: !!ply, hint: '无 PLY=本轮素材不可训练' },
];
const passed = checks.filter((c) => c.pass).length;
const score = Math.round((passed / checks.length) * 100);

function plyStats(file) {
  try {
    const buf = fs.readFileSync(file);
    const end = buf.indexOf('end_header');
    if (end < 0) return null;
    let off = end + 'end_header'.length;
    while (buf[off] !== 0x0a) off += 1;
    off += 1;
    const head = buf.slice(0, end).toString('latin1');
    const fmt = /binary_little_endian/.test(head) ? 'bin' : 'ascii';
    const size = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, double: 8 };
    let n = 0;
    const props = [];
    for (const line of head.split('\n')) {
      const p = line.trim().split(/\s+/);
      if (p[0] === 'element' && p[1] === 'vertex') n = Number(p[2]);
      if (p[0] === 'property') props.push({ name: p[2], type: p[1] });
    }
    if (fmt !== 'bin' || !n) return { vertices: n, format: fmt };
    let rec = 0; let xo = -1; let yo = -1; let zo = -1; let xt = 'float';
    for (const pr of props) {
      if (pr.name === 'x') { xo = rec; xt = pr.type; }
      if (pr.name === 'y') yo = rec;
      if (pr.name === 'z') zo = rec;
      rec += size[pr.type] || 4;
    }
    const rd = (b, o) => (xt === 'double' ? b.readDoubleLE(o) : b.readFloatLE(o));
    const mn = [Infinity, Infinity, Infinity]; const mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i += 1) {
      const base = off + i * rec;
      const vals = [rd(buf, base + xo), rd(buf, base + yo), rd(buf, base + zo)];
      for (let k = 0; k < 3; k += 1) { mn[k] = Math.min(mn[k], vals[k]); mx[k] = Math.max(mx[k], vals[k]); }
    }
    return { vertices: n, bboxMin: mn.map((v) => +v.toFixed(2)), bboxMax: mx.map((v) => +v.toFixed(2)), size: [0, 1, 2].map((k) => +(mx[k] - mn[k]).toFixed(2)) };
  } catch { return null; }
}

const out = {
  uid, logPath, failed, score, passedChecks: passed, totalChecks: checks.length,
  mode: knownPoses ? 'known_poses' : 'colmap',
  metrics: { features, matches, registered, points3d, steps, loss, elapsedMin: elapsed, totalMs, ply, rateSecPerStep: rate, etaSec, images: imagesN, points: pointsN },
  checks,
  plyStats: ply ? plyStats(path.join('models', 'opensplat', `${uid}.ply`)) : null,
};
fs.writeFileSync(path.join('.workbuddy', `training-audit-${uid}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ uid, score, failed, metrics: out.metrics }, null, 1));
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'WARN'} ${c.name}: ${c.value ?? '—'} · ${c.hint}`);
