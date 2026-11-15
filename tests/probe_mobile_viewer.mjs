// 电脑端 H5 自动复现探针 v3：
//   · --no-rewrite：.sog-gsplat 探测返回 404（干净模拟真机 SW 行为），验证引擎是否回退主文件
//   · 默认：.sog-gsplat 重定向主文件（模拟"回退成功"）
//   · 截图取证 + evaluate 深挖 gsplat 资源内部点数 / reveal 视角 / __wbLiveSplats
// 运行：node tests/probe_mobile_viewer.mjs [sog路径] [--no-rewrite]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(process.argv.find(a => a.startsWith('--root='))?.slice(7) || 'mobile-apps/capacitor-app/www');
const PORT = 8099;
const SOG = process.argv[2] || './models/test.sog';
const NO_REWRITE = process.argv.includes('--no-rewrite');
const FORCE_QUAD = process.argv.includes('--force-quad');
const NO_DS = process.argv.includes('--no-ds'); // 模拟真机旧内核 WebView：删除 DecompressionStream
const NO_BODY = process.argv.includes('--no-body'); // 模拟真机旧内核 WebView：Response.body 为 null（X5 内核常见）

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.sog': 'application/octet-stream',
  '.webp': 'image/webp', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  if (p.endsWith('.sog-gsplat') && !NO_REWRITE) {
    console.log('[server] 拦截探测 ' + p + ' → 返回主文件');
    p = p.slice(0, p.length - '-gsplat'.length);
  }
  const fp = path.join(ROOT, p);
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});

await new Promise(r => server.listen(PORT, r));
console.log('模式=' + (NO_REWRITE ? '404(模拟真机SW)' : '重写主文件') + '  模型=' + SOG);

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan']
});
const page = await browser.newPage();
await page.route('**/sw.js', r => r.abort());
await page.route('**/convert-sw.js', r => r.abort());
await page.addInitScript(() => { try { navigator.serviceWorker.getRegistrations?.().then(rs => rs.forEach(r => r.unregister())); } catch (e) {} });
// 实验：--force-quad ⇒ __wbIsOctreeRoute 恒 false，恢复 quad 补丁路径（count 桥接/live 兜底/reveal 时间线）
if (FORCE_QUAD) {
  await page.addInitScript(() => {
    var iv = setInterval(function () {
      if (typeof window.__wbIsOctreeRoute === 'function') {
        window.__wbIsOctreeRoute = function () { return false; };
        console.log('[probe] ⚡ __wbIsOctreeRoute 已强制恒 false（实验组：走 quad 补丁路径）');
        clearInterval(iv);
      }
    }, 200);
    setTimeout(function () { clearInterval(iv); }, 30000);
  });
}
// 实验：--no-ds ⇒ 模拟真机旧内核 WebView（无 DecompressionStream）
if (NO_DS) {
  await page.addInitScript(() => {
    try { delete window.DecompressionStream; } catch (e) {}
    window.DecompressionStream = undefined;
    console.log('[probe] ⚡ DecompressionStream 已删除（模拟真机旧内核 WebView）');
  });
}
// 实验：--no-body ⇒ 模拟真机 X5/旧内核 WebView：fetch Response 无流式 body
if (NO_BODY) {
  await page.addInitScript(() => {
    Object.defineProperty(Response.prototype, 'body', { get() { return null; }, configurable: true });
    console.log('[probe] ⚡ Response.body 已置 null（模拟真机旧内核无流式 body）');
  });
}

const logs = [];
const KEY = /环境|取数|gsplat|模型加载|abort|octree-fx|pageerror|\[Error|resource|sog/i;
page.on('console', m => { const t = m.text(); if (KEY.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 300)); });
page.on('pageerror', e => logs.push('[pageerror] ' + String(e.message).slice(0, 300)));
page.on('requestfailed', r => { if (/sog/i.test(r.url())) logs.push('[reqfail] ' + r.url().slice(-80) + ' :: ' + (r.failure() && r.failure().errorText)); });

const ENTRY = fs.existsSync(path.join(ROOT, 'viewer.html')) ? 'viewer.html' : 'index.html';
const IS_LOD = /lod-meta\.json$/i.test(SOG);
const url = `http://localhost:${PORT}/${ENTRY}?content=${encodeURIComponent(SOG)}${IS_LOD ? '' : '&fmt=sog'}&debug=1`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => logs.push('[goto-error] ' + e.message));
await page.waitForTimeout(25000);

// 画面取证（CDP 直接截屏，绕过 playwright 字体等待卡死）
fs.mkdirSync('tests/out', { recursive: true });
try {
  // 隐藏🐞调试面板（debug=1 会打开面板挡住画面），只留纯渲染画面
  await page.evaluate(() => {
    document.querySelectorAll('div').forEach(d => {
      const t = (d.textContent || '') + (d.id || '') + (d.className || '');
      if ((/真机调试日志|debug-panel|DebugPanel/i.test(t)) && d.children.length && d.offsetWidth > 200) {
        const cs = getComputedStyle(d);
        if (cs.position === 'fixed' || cs.position === 'absolute') d.style.display = 'none';
      }
    });
  }).catch(() => {});
  const client = await page.context().newCDPSession(page);
  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('tests/out/probe_sog.png', Buffer.from(shot.data, 'base64'));
  logs.push('[shot] CDP 截图成功 tests/out/probe_sog.png');
} catch (e) { logs.push('[shot-error] ' + e.message); }

// 深挖：暴力找 app → gsplat 资源内部点数 / reveal 视角 / live 出口
const probe = await page.evaluate(() => {
  const out = {};
  try { out.liveSplats = window.__wbLiveSplats; } catch (e) {}
  try { out.progressive = window.__wbProgressive && window.__wbProgressive.state(); } catch (e) {}
  try { out.reveal = window.__wbReveal && window.__wbReveal.state && window.__wbReveal.state(); } catch (e) {}
  try { out.isOctreeRouteType = typeof window.__wbIsOctreeRoute; } catch (e) {}
  const ok = v => v && v.assets && v.graphicsDevice ? v : null;
  let app = ok(window.App) || ok(window.pc && window.pc.app);
  if (!app) {
    for (const k of Object.getOwnPropertyNames(window)) {
      try { const v = window[k]; if (ok(v)) { app = v; out.appGlobal = k; break; } } catch (e) {}
    }
  }
  if (!app) { out.appFound = false; return out; }
  out.appFound = true;
  const gs = app.assets.filter(a => a.type === 'gsplat');
  out.gsplatCount = gs.length;
  out.assets = gs.map(a => {
    const r = a.resource;
    return {
      loaded: a.loaded, resourceType: r ? r.constructor.name : 'null',
      numSplats: r ? (r.numSplats != null ? r.numSplats : (r.count != null ? r.count : null)) : null,
      fileContents: a.file ? (a.file.contents ? 'set' : 'null') : null
    };
  });
  return out;
}).catch(e => ({ error: String(e) }));

console.log('\n========== CONSOLE 关键日志 ==========');
console.log(logs.length ? logs.join('\n') : '(无匹配日志)');
console.log('\n========== GSPLAT 深挖 ==========');
console.log(JSON.stringify(probe, null, 2));
console.log('截图: tests/out/probe_sog.png');
console.log('========== 结束 ==========');

await browser.close();
server.close();
