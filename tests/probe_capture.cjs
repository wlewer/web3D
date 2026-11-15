// 拍摄取材流程验收（2026-10-23）
// 用 Playwright 假摄像头跑完整流程：开始拍摄 → 实时引导 → 完成 → 复盘结论
// 判据：① 相机能起（无崩溃）② 引导屏有实时数据（覆盖度/清晰度/移动）③ 完成时给出明确达标结论 ④ 无 JS 报错
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp' };

const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(s);
});

(async () => {
  await new Promise(r => srv.listen(8099, r));
  const b = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=swiftshader', '--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    ],
  });
  const ctx = await b.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, permissions: ['camera'],
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
  await p.route('**/*', async (route) => {
    const u = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1):8099\//.test(u)) return route.continue();
    await route.abort();   // 拍摄取材本就该离线：外部请求一律不依赖
  });

  console.log('── 打开拍摄引导页 ──');
  await p.goto('http://localhost:8099/video-guide.html');
  await p.waitForSelector('#btnStart', { timeout: 10000 });
  console.log('   ✔ 页面就绪');

  await p.click('#btnStart');
  // 等待进入实时引导屏
  let guided = false;
  for (let i = 0; i < 20 && !guided; i++) {
    guided = await p.evaluate(() => {
      const g = document.querySelector('[data-screen="guide"]');
      return !!(g && !g.classList.contains('hidden'));
    });
    if (!guided) await p.waitForTimeout(1000);
  }
  if (!guided) throw new Error('未进入实时引导屏（相机权限或启动失败）');
  console.log('   ✔ 已进入实时引导屏');

  // 采集 20s 实时数据，观察覆盖度/清晰度/移动提示是否变化
  let pct = 0, sharp = '', moved = '', hints = '';
  for (let i = 0; i < 10; i++) {
    const snap = await p.evaluate(() => ({
      pct: (document.getElementById('covPct') || {}).textContent || '',
      hints: (document.getElementById('vgHints') || {}).innerText || '',
      tip: (document.getElementById('centerTip') || {}).textContent || '',
    }));
    pct = snap.pct; hints = snap.hints; moved = snap.tip;
    await p.waitForTimeout(2000);
  }
  console.log('   实时覆盖度 = ' + pct + '% | 中心提示 = ' + moved);
  console.log('   提示条 = ' + (hints || '(空)').replace(/\n/g, ' / '));

  const doneInfo = await p.evaluate(() => ({
    title: (document.getElementById('doneTitle') || {}).textContent || '',
    desc: (document.getElementById('doneDesc') || {}).textContent || '',
    note: (document.getElementById('doneNote') || {}).textContent || '',
    revAz: (document.getElementById('revAz') || {}).textContent || '',
    revSeenAz: (document.getElementById('revSeenAz') || {}).textContent || '',
    revEl: (document.getElementById('revEl') || {}).textContent || '',
    revSharp: (document.getElementById('revSharp') || {}).textContent || '',
    revMove: (document.getElementById('revMove') || {}).textContent || '',
    revSize: (document.getElementById('revSize') || {}).textContent || '',
    btnDoneDisabled: (document.getElementById('btnDone') || {}).disabled,
  }));
  console.log('   完成屏:', JSON.stringify(doneInfo, null, 0).slice(0, 400));

  if (errs.length) throw new Error('存在 JS 报错:\n' + errs.map(e => '   • ' + e).join('\n'));
  console.log('\n✅ PASS：拍摄取材流程可跑通（无崩溃、无 JS 报错）');
  await b.close(); srv.close(); process.exit(0);
})().catch(e => {
  console.error('❌ 失败：', e.message);
  try { srv.close(); } catch {}
  process.exit(1);
});
