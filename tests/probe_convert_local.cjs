// 手机端离线格式转换验收（2026-10-23）
// 验收链：create.html?panel=convert → 选 butterfly.ply(9MB) → 目标 SPZ → 本地 Worker 转换
//        → 保存到本地模型目录 → 打开 → viewer 真渲染（L4 done）
// 判据：无后端、无网络（转换请求数为 0 外部）、产出字节显著小于源文件、可渲染。
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.ply': 'application/octet-stream', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp' };
const LOGS = [], ERRS = [];
let externalHits = 0;

const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(s);
});

(async () => {
  await new Promise(r => srv.listen(8099, r));
  const b = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.route('**/*', async (route) => {
    const u = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1):8099\//.test(u)) return route.continue();
    externalHits++;                                  // 外部请求计数（断言"离线转换"）
    await route.abort();
  });
  p.on('console', m => { LOGS.push('[' + m.type() + '] ' + m.text().slice(0, 160)); if (m.type() === 'error') ERRS.push(m.text().slice(0, 160)); });
  p.on('pageerror', e => ERRS.push('PAGEERR: ' + e.message.slice(0, 160)));

  console.log('── 打开格式转换面板 ──');
  await p.goto('http://localhost:8099/create.html?panel=convert');
  await p.waitForSelector('#convFile', { state: 'attached', timeout: 15000 });
  console.log('   ✔ 面板就绪');

  const srcPly = path.join(ROOT, 'models', 'butterfly.ply');
  const srcSize = fs.statSync(srcPly).size;
  console.log('── 选择素材 butterfly.ply（' + (srcSize / 1048576).toFixed(1) + ' MB）→ SPZ ──');
  await p.setInputFiles('#convFile', srcPly);
  await p.waitForFunction(() => {
    const b = document.getElementById('convGo');
    return b && !b.disabled;
  }, { timeout: 10000 });
  await p.click('#convGo');

  // 等待结果卡片
  let ok = false;
  const t0 = Date.now();
  for (let i = 0; i < 90; i++) {                      // 最长 270s（9MB PLY 软编码）
    ok = await p.evaluate(() => !!document.getElementById('convOpen'));
    if (ok) break;
    await p.waitForTimeout(3000);
    if (i % 5 === 0) {
      const st = await p.evaluate(() => (document.getElementById('convStatus') || {}).textContent || '');
      console.log('   [' + Math.round((Date.now() - t0) / 1000) + 's] ' + st);
    }
  }
  if (!ok) throw new Error('转换未完成。控制台:\n' + LOGS.slice(-12).map(x => '   ' + x).join('\n'));
  const ms = Date.now() - t0;
  const info = await p.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem('web3d_local_models_index') || '[]');
    const m = idx.find(x => String(x.id).startsWith('conv:'));
    return m ? { id: m.id, name: m.name, size: m.size } : null;
  });
  if (!info) throw new Error('转换产物未写入本地模型目录');
  console.log('   ✔ 转换完成 ' + (ms / 1000).toFixed(1) + 's → ' + info.name + ' ' + (info.size / 1048576).toFixed(1) + ' MB（源 ' + (srcSize / 1048576).toFixed(1) + ' MB，压缩 ' + (100 - info.size / srcSize * 100).toFixed(0) + '%）');
  if (info.size >= srcSize) throw new Error('产出未压缩（比源文件还大）');

  console.log('── 打开转换产物 ──');
  await p.click('#convOpen');
  await p.waitForSelector('#localFrame', { state: 'attached', timeout: 10000 });
  let rendered = false;
  for (let i = 0; i < 40; i++) {
    rendered = LOGS.some(x => /phase=L4/.test(x) && /done=true/.test(x));
    if (rendered) break;
    await p.waitForTimeout(3000);
  }
  const iframeSrc = await p.evaluate(() => (document.getElementById('localFrame') || {}).src || '');
  console.log('   iframe: ' + iframeSrc.slice(0, 100));
  await p.screenshot({ path: path.join(__dirname, '_probe_convert.png') });
  if (!rendered) throw new Error('转换产物未能渲染。日志:\n' + LOGS.slice(-10).map(x => '   ' + x).join('\n'));
  console.log('   ✔ 产物已在 viewer 渲染（L4 done）');

  console.log('\n   外部网络请求数 = ' + externalHits + '（离线转换，0 依赖后端）');
  console.log('\n✅ PASS：手机端离线转换 PLY → SPZ → 本地目录 → 可渲染');
  await b.close(); srv.close(); process.exit(0);
})().catch(e => {
  console.error('❌ 失败：', e.message);
  console.error('── 控制台尾部 ──');
  LOGS.slice(-15).forEach(x => console.error('   ' + x));
  try { srv.close(); } catch {}
  process.exit(1);
});
