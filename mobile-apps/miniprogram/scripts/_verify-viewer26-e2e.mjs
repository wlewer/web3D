/**
 * 小程序 viewer URL 端到端取证（2026-10-11）
 *
 * 【测什么】
 *   小程序里真正生效的是「URL 字符串」。前面静态脚本只能证明字符串长什么样，
 *   证明不了**引擎拿到这个 URL 后四层真的开了**。所以这里：
 *     1) 用小程序真实的 utils/viewer.js 构造 URL（不是手抄的）；
 *     2) 起本地静态服务，按后端同样的挂载规则暴露 /app 与 /static-models；
 *     3) 用 Chromium(SwiftShader=WebGL2) 打开，读引擎运行时真相：
 *        window.__wbM14（四层总开关）、window.__wbPhase（四层相位）、__wbDiag（渲染路径）。
 *
 * 【阴性对照（必做）】
 *   同一条 URL 去掉 wb=1 ⇒ __wbM14 必须是 false。若这条不红，说明上面的断言是恒真的假绿。
 *
 * 用法：
 *   node mobile-apps/miniprogram/scripts/_verify-viewer26-e2e.mjs
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';

const PROJECT = 'D:/HBuilderProjects/web3D';
const MP = join(PROJECT, 'mobile-apps/miniprogram');
const PORT = 8123;

// playwright 装在 src/web-frontend/node_modules
const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium } = feRequire('playwright');
const require = createRequire(import.meta.url);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ply': 'application/octet-stream', '.spz': 'application/octet-stream',
  '.splat': 'application/octet-stream', '.sog': 'application/octet-stream',
  '.ksplat': 'application/octet-stream', '.map': 'application/json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

/** 复刻后端挂载： /app → backend/static，/static-models → 项目根 models */
function resolvePath(urlPath) {
  const p = decodeURIComponent(urlPath.split('?')[0]);
  if (p.startsWith('/app/')) return join(PROJECT, 'backend/static', p.slice('/app/'.length));
  if (p.startsWith('/static-models/')) return join(PROJECT, 'models', p.slice('/static-models/'.length));
  if (p.startsWith('/supersplat-models/')) return join(PROJECT, 'models/supersplat', p.slice('/supersplat-models/'.length));
  return null;
}

const server = createServer(async (req, res) => {
  const file = resolvePath(req.url || '/');
  if (!file) { res.writeHead(404); res.end('no route'); return; }
  try {
    const st = await stat(file);
    if (st.isDirectory()) { res.writeHead(404); res.end('dir'); return; }
    const buf = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Access-Control-Allow-Origin': '*',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (e) { res.writeHead(404); res.end('404'); }
});

let pass = 0, fail = 0; const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

async function main() {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  console.log(`静态服务已启动 http://127.0.0.1:${PORT}`);

  // ---- wx 桩 + 指向本地服务 ----
  const store = {};
  global.wx = {
    getStorageSync: (k) => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: (k) => { delete store[k]; },
    getSystemInfoSync: () => ({ platform: 'devtools', pixelRatio: 2 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  };
  store['web3d_api_url'] = `http://127.0.0.1:${PORT}/api/v1`;
  store['web3d_viewer_engine'] = 'v26';

  const viewer = require(join(MP, 'utils/viewer.js'));
  const content = '/static-models/supersplat/1e19a2c1/meta.json';
  const url = viewer.buildGsplatUrl({ content });
  console.log('\n[小程序真实构造的 URL]\n ', url);

  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
           '--ignore-gpu-blocklist', '--no-sandbox'],
  });

  async function probe(targetUrl, label) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));
    await page.goto(targetUrl, { waitUntil: 'load', timeout: 120000 });

    // 等四层模块挂载（m13~m18 是 body 末尾的经典脚本，load 后才跑）
    let snap = null;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      snap = await page.evaluate(() => ({
        m14: window.__wbM14,
        phase: window.__wbPhase ? window.__wbPhase.phase : null,
        revealK: window.__wbPhase ? window.__wbPhase.revealK : null,
        diag: window.__wbDiag || null,
        mods: (window.__wbBundleMods || []).length,
        canvasW: (() => { const c = document.getElementById('application-canvas'); return c ? c.width : 0; })(),
      }));
      if (snap.m14 !== undefined && snap.m14 !== null && (snap.phase || snap.canvasW > 1)) break;
      await page.waitForTimeout(500);
    }
    // 再等一会儿让相位推进（L1 有骨架 hold，revealK 一开始不涨）
    await page.waitForTimeout(6000);
    const after = await page.evaluate(() => ({
      phase: window.__wbPhase ? window.__wbPhase.phase : null,
      revealK: window.__wbPhase ? window.__wbPhase.revealK : null,
      diag: window.__wbDiag || null,
      canvasW: (() => { const c = document.getElementById('application-canvas'); return c ? c.width : 0; })(),
      canvasH: (() => { const c = document.getElementById('application-canvas'); return c ? c.height : 0; })(),
    }));
    console.log(`\n[${label}] 运行时快照:`, JSON.stringify({ ...snap, ...after }));
    await page.close();
    return { snap, after, errors };
  }

  console.log('\n=== A. 小程序默认 URL（带 wb=1） ===');
  const A = await probe(url, 'A');
  ok('引擎已加载（canvas 有尺寸）', A.after.canvasW > 1, `canvas=${A.after.canvasW}x${A.after.canvasH}`);
  ok('★ __wbM14 === true（四层总开关被 wb=1 打开）', A.snap.m14 === true, `__wbM14=${A.snap.m14}`);
  // ⚠ 别用 JSON 全文做正则匹配（"isWebGPU" 这个 key 本身就含 webgpu ⇒ 恒真/恒假的假断言），
  //    必须按**字段值**判定。
  const diag = A.after.diag || {};
  ok('★ 渲染路径是 WebGL（非 WGSL）', diag.isWebGPU === false && diag.shaderLang === 'GLSL',
    JSON.stringify({ isWebGPU: diag.isWebGPU, shaderLang: diag.shaderLang, deviceType: diag.deviceType }));
  ok('★ 四层具备运行条件（fourLayerCanRun / m14Installed / shaderPatched）',
    diag.fourLayerCanRun === true && diag.m14Installed === true && diag.shaderPatched === true,
    JSON.stringify({ fourLayerCanRun: diag.fourLayerCanRun, m14Installed: diag.m14Installed, shaderPatched: diag.shaderPatched }));
  ok('★ 显形水位在推进（uRevealK > 0 且未到终态）',
    (diag.fourLayer?.reveal?.revealK || 0) > 0 && (diag.fourLayer?.reveal?.count || 0) > 0,
    JSON.stringify(diag.fourLayer?.reveal || {}));
  ok('★ 四层在跑：__wbPhase.phase 已脱离 off',
    A.after.phase && A.after.phase !== 'off', `phase=${A.after.phase} revealK=${A.after.revealK}`);
  ok('无致命 JS 错误', A.errors.length === 0, A.errors.join(' | '));

  console.log('\n=== B. 阴性对照：同一 URL 去掉 wb=1 ===');
  const noFx = url.replace(/&wb=1/, '').replace(/\?wb=1&/, '?');
  console.log(' ', noFx);
  const B = await probe(noFx, 'B');
  ok('★ 去掉 wb=1 后 __wbM14 === false（证明 A 组断言不是恒真）',
    B.snap.m14 === false, `__wbM14=${B.snap.m14}`);

  await browser.close();
  server.close();

  console.log(`\n${'='.repeat(56)}`);
  console.log(`结果：通过 ${pass} / 失败 ${fail}`);
  if (fail) { console.log('失败项：'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
  console.log('全部通过 ✅');
}

main().catch((e) => { console.error('脚本异常:', e); server.close(); process.exit(1); });
