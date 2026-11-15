/**
 * _verify_196.mjs —— #196 最终结论的回归守卫：**保存机位不得再被 r 闸误杀**
 *
 * ── #196 定案（2026-10-19，同模型 A/B 推翻了最初诊断）────────────────────────
 * 最初以为「保存机位 r=d/halfLen<0.35 ⇒ 相机在模型内部 ⇒ 只见碎片」，因此 m10 在
 * `frame:ready` 把 config.camera 中和、退回 sceneBound auto-fit。A/B 证明这是**假阳性**，
 * 且 auto-fit 反而更差：
 *
 *   | 模型 | 放行保存机位 | 退回 auto-fit |
 *   | 叁月陶艺 r=0.09 | litRatio 0.972 / meanLuma 111.9 内景清晰 | 0.364 / 34.9 灰糊 |
 *   | 好八连   r=0.26 | litRatio 0.998 / meanLuma 150.4 展板文字可读 | 0.477 / 38.7 拉丝碎片 |
 *   | 扬州     r=0.08 | litRatio 0.999 / meanLuma 125.1 | 0.612 / 75.3 |
 *
 * 原因：内景/展馆类场景「相机在室内」本就是正确取景，r 小只代表轨道距离相对取景盒小；
 * 而 auto-fit 把相机推到 ~1.64×halfLen 远 ⇒ LOD 只给粗层 ⇒ 整块糊掉。
 * ⇒ 修复 = m10 的 r 闸**收窄为只拦 r>8（太远/萎缩）**，r<0.35 一律放行；
 *   真退化机位仍由 pitch>±80° / 退化 target 守卫拦截；m12 的 restore-camera 入口不加机位闸门。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────────
 *   A1 终态 d ≈ DB 保存机位 d（机位确实被应用，没被 auto-fit 顶替）
 *   A2 终态 r == DB r（r<0.35 时同样必须应用）
 *   A3 不带「瞬态坏位 ⇒ 跳过应用」（r<0.35 不再触发该分支）
 *   A4 交互回归：滚轮缩放后 d 变化（闸门不误伤正常交互）
 *
 * 用法：node tests/_verify_196.mjs [模型名]
 *   前置：frontend 5173 + backend 8000 在线
 */
import { chromium } from 'playwright';

const NAME = (process.argv[2] && !process.argv[2].startsWith('--')) ? process.argv[2] : '叁月陶艺工作室';
const POLL = 150, MAX = 90000;

// ── 从 API 取 DB 保存机位（判据真源，避免硬编码漂移）──
let dbD = null, dbP = null;
try {
  const r = await fetch('http://127.0.0.1:8000/api/v1/models/public?page=1&page_size=100');
  const j = await r.json();
  for (const m of (j.data || [])) {
    if (m.name === NAME && m.camera_params) {
      const o = JSON.parse(m.camera_params);
      dbD = o.d ?? o.distance ?? null;
      dbP = o.p ?? o.position ?? null;
      break;
    }
  }
} catch (e) { console.log('(API 读取失败：' + String(e).slice(0, 80) + ')'); }
if (dbD == null) { console.log(`❌ 模型「${NAME}」无 camera_params，无法做本项判据`); process.exit(2); }
console.log(`模型=${NAME}  DB 保存机位 d=${dbD}  p=${JSON.stringify(dbP)}`);

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });

let T0 = null;
const logs = [];
page.on('console', m => {
  const t = m.text();
  logs.push(t);
  if (/\[engine\]|瞬态坏位|wb:fit/.test(t)) {
    console.log('  [+' + (T0 ? Date.now() - T0 : 'pre') + 'ms]', t.slice(0, 200));
  }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);

let clicked = false;
for (let i = 0; i < 20 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => { });
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => { });
    clicked = true; break;
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 网格里没找到卡片：' + NAME + '（懒加载 flake，重跑或换模型）'); await b.close(); process.exit(2); }
T0 = Date.now();

const readState = () => page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    if (!w) return { iframe: false };
    const cam = w.__wbCam ? w.__wbCam() : null;
    const sb = w.__wbSceneBound;
    return {
      iframe: true,
      cam: cam ? { d: cam.d, p: cam.p.map(v => +v.toFixed(2)) } : null,
      halfLen: sb && sb.halfExtents ? +sb.halfExtents.length().toFixed(2) : null,
    };
  } catch (e) { return { iframe: false, err: String(e).slice(0, 60) }; }
}).catch(() => ({ iframe: false }));

let settled = null;
const traj = [];
const t0 = Date.now();
while (Date.now() - t0 < MAX) {
  const s = await readState();
  if (s.cam) {
    const last = traj[traj.length - 1];
    if (!last || Math.abs(last.d - s.cam.d) > 1e-9) traj.push({ t: Date.now() - T0, d: s.cam.d });
  }
  if (s.cam && s.halfLen) settled = { t: Date.now() - T0, ...s };
  if (Date.now() - T0 > 14000) break;   // 14s 覆盖「加载完 + 机位应用」窗口
  await page.waitForTimeout(POLL);
}
await page.waitForTimeout(500);
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/tests/out/196-applied.png' }).catch(() => { });

// A4 交互回归：滚轮缩放
let zoomD = null;
try {
  await page.mouse.move(640, 430);
  await page.mouse.move(640, 432);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(1500);
  const s2 = await readState();
  zoomD = s2.cam ? s2.cam.d : null;
} catch { /* ignore */ }

const d = settled?.cam?.d ?? null;
const halfLen = settled?.halfLen ?? null;
const r = (d != null && halfLen) ? d / halfLen : null;
const rDb = (halfLen != null) ? dbD / halfLen : null;
const skipLog = logs.find(l => /瞬态坏位/.test(l));

console.log('\n========== #196 回归守卫（保存机位不得被 r 闸误杀）==========');
console.log(`终态 d=${d}  halfLen=${halfLen}  r=${r == null ? '?' : r.toFixed(3)}  DB r=${rDb == null ? '?' : rDb.toFixed(3)}`);
console.log('d 轨迹：' + traj.slice(0, 20).map(x => `+${x.t}ms:${x.d.toFixed(3)}`).join('  '));

const results = [];
results.push(['A1 终态 d ≈ DB 保存机位 d', d != null && Math.abs(d - dbD) < 1e-3, `终态 ${d} / DB ${dbD}`]);
results.push(['A2 终态 r == DB r（r<0.35 也必须应用）', r != null && rDb != null && Math.abs(r - rDb) < 2e-3, `r=${r == null ? '?' : r.toFixed(3)} / DB r=${rDb == null ? '?' : rDb.toFixed(3)}`]);
results.push(['A3 未触发「瞬态坏位 ⇒ 跳过应用」', !skipLog, skipLog ? skipLog.slice(0, 100) : '✅ 未打印']);
results.push(['A4 滚轮缩放生效（交互未误伤）', zoomD != null && Math.abs(zoomD - (d ?? 0)) > 1e-3, `缩放后 d=${zoomD}`]);

let pass = 0;
for (const [name, ok, detail] of results) {
  console.log(`  ${ok ? '✅' : '❌'} ${name}  — ${detail}`);
  if (ok) pass++;
}
console.log(`\n通过 ${pass}/${results.length}`);
await b.close();
process.exit(pass === results.length ? 0 : 1);
