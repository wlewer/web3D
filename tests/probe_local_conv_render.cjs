// 用与 probe_local_open 完全一致的成功判据（viewer:first-frame / phase=L4 done=true）
// 验证「本地转换产物 → 本地目录 → 深链打开」是否真渲染。
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.ply': 'application/octet-stream', '.sog': 'application/octet-stream', '.spz': 'application/octet-stream' };
const srv = http.createServer((q, s) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html'; const fp = path.join(ROOT, p); if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { s.writeHead(404); s.end(); return; } s.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(fp).pipe(s); });
const ALL = [], PAGE_ERRS = []; let firstFrame = false, l4 = false;
(async () => {
  await new Promise(r => srv.listen(8099, r));
  const b = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  p.on('dialog', d => d.accept());
  p.on('console', m => { const t = m.text(); ALL.push('[' + m.type() + '] ' + t.slice(0, 180)); if (t.indexOf('viewer:first-frame') >= 0) firstFrame = true; if (m.type() === 'error') PAGE_ERRS.push(t.slice(0, 140)); });
  p.on('pageerror', e => { PAGE_ERRS.push('PAGEERR: ' + e.message.slice(0, 140)); });
  // 1. 转换并入库（与面板完全相同的 LocalConvert.save 路径）
  await p.goto('http://localhost:8099/create.html?panel=convert');
  const id = 'conv:probe';
  await p.evaluate(async (id) => {
    await window.LocalModels.remove && window.LocalModels.remove(id).catch(() => {});
    const r = await fetch('/models/butterfly.ply'); const buf = await r.arrayBuffer();
    const out = await window.LocalConvert.convert(new Blob([buf]), 'sog', null, { name: 'butterfly.ply', timeoutMs: 120000 });
    await window.LocalModels.save({ id, name: 'butterfly.sog', blob: out.blob, format: 'sog', size: out.blob.size });
  }, id);
  console.log('✔ 已转换并入库', id);
  // 2. 深链打开（完全照搬 probe_local_open 的打开方式）
  await p.goto('http://localhost:8099/create.html?panel=local&open=' + id);
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) {
    l4 = ALL.some(x => /phase=L4/.test(x) && /done=true/.test(x));
    if (firstFrame || l4) break;
    await p.waitForTimeout(3000);
  }
  const iframeUrl = await p.evaluate(() => { const f = document.getElementById('localFrame'); return f ? f.src.slice(0, 120) : '(无 iframe)'; });
  console.log('viewer iframe:', iframeUrl);
  console.log('firstFrame=', firstFrame, ' L4done=', l4, ' 用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  try { await p.screenshot({ path: path.join(__dirname, '_probe_conv_render.png') }); console.log('截图: tests/_probe_conv_render.png'); } catch (e) {}
  if (!firstFrame && !l4) {
    console.log('❌ 未渲染。引擎日志尾部:'); ALL.slice(-12).forEach(x => console.log('   ' + x));
    console.log('错误:', PAGE_ERRS.slice(0, 6).join('\n   '));
    await b.close(); srv.close(); process.exit(1);
  }
  console.log('✅ 本地转换产物已通过深链渲染成功');
  await b.close(); srv.close(); process.exit(0);
})().catch(e => { console.error('❌', e.message); ALL.slice(-12).forEach(x => console.error('   ' + x)); srv.close(); process.exit(1); });
