/**
 * 源码包「换目录真跑」验收（2026-11-12 用户要求：放到其他目录跑起来看看）
 * ==================================================================
 * 用法：node scripts/verify-source-package.mjs
 *      PKG=release-source/xxx.zip node scripts/verify-source-package.mjs   # 指定包
 *      KEEP=1 ...                                                        # 保留解压目录便于排查
 *
 * 做的事（全部隔离端口，不碰本机 8000/3001/5173/8090）：
 *   1) 解压到系统临时目录（仓库之外）；
 *   2) 起打包内的后端 → /health、登录、读模型列表（验证库 + ORM + 路由）；
 *   3) 起打包内的格式转换服务 → /api/health，并核对 splat-transform CLI 是否真的可解析；
 *   4) 起打包内的手机端静态预览 → GET / 拿到真实 App 首页；
 *   5) 用打包内的前端源码做一次真实 vite build（node_modules 用本机 junction 借，验"代码完整可编译"）；
 *   6) 事后开包核对必需项契约（与后端 REQURIED_PKG_ENTRIES 同源，通过 API 读取）。
 * 依赖：本机已安装 Python(用于解压) 与 Node；后端复用仓库 .venv312 的解释器（依赖已在 requirements 里）。
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const REPO = ROOT;
const PY = process.env.PY_EXE || path.join(REPO, '.venv312', 'Scripts', 'python.exe');
const PKG = process.env.PKG || '';
const KEEP = process.env.KEEP === '1';
const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT || 8011);
const CONVERT_PORT = Number(process.env.E2E_CONVERT_PORT || 3011);
const MOBILE_PORT = Number(process.env.E2E_MOBILE_PORT || 8099);
const fails = [];
const warns = [];
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  · ' + extra : ''}`);
  if (!cond) fails.push(label);
};
const warn = (msg) => { console.log(`WARN  ${msg}`); warns.push(msg); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => fs.existsSync(p);

async function waitHttp(url, ms = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.status < 500) return r;
    } catch { /* retry */ }
    await sleep(700);
  }
  return null;
}

function findZip() {
  if (PKG) return path.resolve(REPO, PKG);
  const dir = path.join(REPO, 'release-source');
  const zips = fs.readdirSync(dir).filter((f) => f.endsWith('.zip')).map((f) => path.join(dir, f));
  zips.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return zips[0];
}

function junction(link, target) {
  execFileSync('cmd', ['/c', 'mklink', '/J', link, target], { stdio: 'ignore' });
}
function unjunction(link) {
  try { execFileSync('cmd', ['/c', 'rmdir', link], { stdio: 'ignore' }); } catch { /* ignore */ }
}

const procs = [];
function start(cmd, args, opts) {
  const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  p.stdout.on('data', (d) => process.env.E2E_VERBOSE === '1' && process.stdout.write(`  [${path.basename(cmd)}] ${d}`));
  p.stderr.on('data', (d) => process.env.E2E_VERBOSE === '1' && process.stderr.write(`  [${path.basename(cmd)}] ${d}`));
  procs.push(p);
  return p;
}
function killAll() {
  for (const p of procs) { try { p.kill(); } catch { /* ignore */ } }
}

const main = async () => {
  const zip = findZip();
  ok(!!zip && exists(zip), '找到源码包', zip ? path.basename(zip) : '无');
  if (!zip) throw new Error('没有源码包');

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'web3d-pkg-'));
  console.log(`      解压到：${work}`);
  execFileSync(PY, ['-c', `import zipfile;zipfile.ZipFile(r"${zip}").extractall(r"${work}")`],
    { env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, stdio: 'ignore' });
  ok(exists(path.join(work, '启动本地开发.bat')) && exists(path.join(work, 'backend/app/main.py')), '解压完成（启动脚本+后端入口在位）');

  try {
    // ── 1) 后端 ─────────────────────────────────────────────
    const be = path.join(work, 'backend');
    if (!exists(path.join(be, '.env'))) fs.copyFileSync(path.join(be, '.env.example'), path.join(be, '.env'));
    start(PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)], { cwd: be });
    const h = await waitHttp(`http://127.0.0.1:${BACKEND_PORT}/health`, 60000);
    const hb = h ? await h.json().catch(() => null) : null;
    ok(h?.status === 200 && hb?.status === 'healthy', '后端从解压目录启动（/health 200）', h ? `HTTP ${h.status}` : '超时');

    const API = `http://127.0.0.1:${BACKEND_PORT}`;
    const lr = await fetch(`${API}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
    });
    const token = (await lr.json().catch(() => null))?.data?.access_token;
    ok(!!token, '登录可用（打包内的库有 admin 用户）');
    const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const models = await fetch(`${API}/api/v1/models?page=1&page_size=1`, { headers: H });
    const mb = await models.json().catch(() => null);
    const total = Number(mb?.total ?? mb?.data?.total ?? 0);
    ok(models.status === 200 && total > 0, '模型列表可读（库+ORM+路由打通）', `total=${total}`);

    const contract = await fetch(`${API}/api/v1/system/ops/pack-contract`, { headers: H }).then((r) => r.json()).catch(() => null);
    ok(Number(contract?.count) >= 40, '打包内自带必需项契约', `${contract?.count ?? 0} 项`);
    const verify = await fetch(`${API}/api/v1/system/ops/pack-verify`, {
      method: 'POST', headers: H, body: JSON.stringify({ path: '' }),
    }).then((r) => r.json()).catch(() => null);
    // 解压目录里没有 release-source，核对必然 false，这里只验证接口活着
    ok(!!verify && typeof verify.ok === 'boolean', '打包内自带包核对接口', verify?.error || `ok=${verify?.ok}`);

    // ── 2) 格式转换服务 ─────────────────────────────────────
    const svc = path.join(work, 'services/splat-convert-service');
    const svcNm = path.join(svc, 'node_modules');
    const repoNm = path.join(REPO, 'services/splat-convert-service/node_modules');
    if (!exists(svcNm)) {
      if (exists(repoNm)) { junction(svcNm, repoNm); console.log('      (转换服务 node_modules 复用本机，仅验证代码可运行)'); }
      else warn('转换服务无 node_modules 且本机也没有，跳过起服务');
    }
    const rootNm = path.join(work, 'node_modules');
    if (!exists(rootNm) && exists(path.join(REPO, 'node_modules'))) {
      junction(rootNm, path.join(REPO, 'node_modules'));
      console.log('      (根 node_modules 复用本机：仅为验证源码完整/可编译，新机器应 npm install)');
    }
    if (exists(svcNm)) {
      start(process.execPath, ['src/index.js'], { cwd: svc, env: { ...process.env, PORT: String(CONVERT_PORT) } });
      const ch = await waitHttp(`http://127.0.0.1:${CONVERT_PORT}/api/health`, 30000);
      const cb = ch ? await ch.json().catch(() => null) : null;
      ok(ch?.status === 200, '转换服务启动（/api/health 200）', ch ? `HTTP ${ch.status}` : '超时');
      ok(cb?.splatTransform === true, 'splat-transform CLI 可解析（转换功能真的可用）', cb?.splatCli ? path.basename(cb.splatCli) : '未检出');
      if (cb && cb.splatTransform !== true) warn(`CLI 路径不存在：${cb.splatCli}`);
    }

    // ── 3) 手机端预览 ───────────────────────────────────────
    start(process.execPath, ['mobile-apps/capacitor-app/scripts/serve.mjs', String(MOBILE_PORT)], { cwd: work });
    const mh = await waitHttp(`http://127.0.0.1:${MOBILE_PORT}/`, 30000);
    const mtxt = mh ? await mh.text().catch(() => '') : '';
    ok(mh?.status === 200 && /web3D|<title>/i.test(mtxt), '手机端预览可打开（App 首页）', mh ? `HTTP ${mh.status} ${mtxt.length}B` : '超时');

    // ── 4) 前端真实构建 ─────────────────────────────────────
    const fe = path.join(work, 'src/web-frontend');
    let built = false;
    if (exists(rootNm)) {
      try {
        execFileSync('cmd', ['/c', 'npx', 'vite', 'build', '--logLevel', 'error'], { cwd: fe, stdio: 'ignore', timeout: 480000 });
        built = exists(path.join(fe, 'dist/index.html'));
      } catch (e) { warn(`前端构建失败：${String(e.message).slice(0, 120)}`); }
    }
    const distKB = built
      ? Math.round(fs.readdirSync(path.join(fe, 'dist/assets')).reduce((s, f) => s + fs.statSync(path.join(fe, 'dist/assets', f)).size, 0) / 1024)
      : 0;
    ok(built && distKB > 500, '前端源码可构建（vite build）', built ? `dist/assets ${distKB}KB · index.html ${Math.round(fs.statSync(path.join(fe, 'dist/index.html')).size / 1024)}KB` : '未生成');

    // ── 5) 启动脚本依赖 ─────────────────────────────────────
    try {
      execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(work, 'tests/clean-port.ps1'),
        '-Port', '8098', '-CheckOnly'], { stdio: 'ignore', timeout: 60000 });
      ok(true, '启动脚本依赖 clean-port.ps1 可执行');
    } catch { ok(false, '启动脚本依赖 clean-port.ps1 可执行'); }

    // ── 6) 侧车清单（记录在册）──────────────────────────────
    const sidecar = zip.replace(/\.zip$/, '.manifest.json');
    if (exists(sidecar)) {
      const sc = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      ok(sc?.contract?.ok === true && sc.contract.passed === sc.contract.total,
        '侧车清单（记录在册）核对通过', `${sc.contract.passed}/${sc.contract.total} · ${sc.files} 文件`);
    } else warn('该包没有侧车 .manifest.json（旧包）');
  } finally {
    killAll();
    await sleep(800);
    for (const l of ['node_modules', 'services/splat-convert-service/node_modules']) {
      const p = path.join(work, l);
      if (exists(p)) unjunction(p);
    }
    if (!KEEP) {
      await sleep(400);
      try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { warn(`临时目录清理失败：${e.message}`); }
    } else console.log(`      KEEP=1，保留：${work}`);
  }

  console.log(fails.length ? `\n${fails.length} 项未通过${warns.length ? ` / ${warns.length} 警告` : ''}` : `\n全部通过${warns.length ? `（${warns.length} 条警告）` : ''}`);
  process.exit(fails.length ? 1 : 0);
};

main().catch((e) => { killAll(); console.error('ERR', e); process.exit(1); });
