// 验证：视频抽帧「自动连接后端 + 精简面板 + 完整帧网格 + 转发分享」（2026-10-15，纯手机端改动）
//   ★ 后端全部 page.route mock，不需要真后端；自动连接用「候选2 真网络失败、候选3 mock 成功」验证。
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const WWW = join(dirname(fileURLToPath(import.meta.url)), '..', 'www');
const PORT = 5741;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.mp4': 'video/mp4' };
const srv = createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/') p = '/create.html';
  const f = join(WWW, p);
  if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(String(e)));
const A = (c, m) => { if (!c) throw new Error('断言失败: ' + m); console.log('  ✓', m); };

// 预置一个**连不上**的后端地址（端口 9 会被立刻拒绝），验证自动连接能自救
await page.addInitScript(() => { try { localStorage.setItem('web3d_api_base', 'http://127.0.0.1:9'); } catch (e) {} });
// 桩：Web Share API（headless 没有），记录调用以便断言
await page.addInitScript(() => {
  window.__share = null;
  try {
    Object.defineProperty(navigator, 'canShare', { value: (d) => !!(d && d.files && d.files.length), configurable: true });
    Object.defineProperty(navigator, 'share', {
      value: (d) => { window.__share = { n: d.files.length, name: d.files[0].name, text: d.text }; return Promise.resolve(); },
      configurable: true,
    });
  } catch (e) {}
});

// mock 后端（仅对候选3 = http://127.0.0.1:8000 生效；其它候选确定性失败，不受真机后端是否在跑影响）
let lastBody = '', lastUrl = '';
await page.route('**/api/v1/system/ping', route => {
  if (route.request().url().startsWith('http://127.0.0.1:8000/')) {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  } else { route.abort('connectionrefused'); }   // 其它候选确定性失败（app-config.json 默认地址可能随环境漂移）
});
await page.route('**/extract-frames*', route => {
  lastBody = route.request().postData() || '';
  lastUrl = route.request().url();
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ task_id: 't1' }) });
});
await page.route('**/tasks/**', route => {
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    status: 'done', count: 12, percent: 100,
    frames: Array.from({ length: 12 }, (_, i) => `f${i + 1}.jpg`),
    zip_url: '/zipfile',
  }) });
});
await page.route('**/frames/**', route => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ff0300000600057', 'hex') }));
await page.route('**/zipfile*', route => route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from('PKfake') }));

const field = (name) => { const m = new RegExp('name="' + name + '"\\r?\\n\\r?\\n([^\\r\\n]*)').exec(lastBody); return m ? m[1] : null; };

await page.goto(`http://127.0.0.1:${PORT}/create.html`, { waitUntil: 'domcontentloaded' });
await page.locator('.module-card', { hasText: '视频抽帧' }).click();
await page.waitForSelector('#frameRangeRow');

// ── 0) 静态：不得出现同名函数二次声明（曾因 ensureBackend 重名覆盖掉 :457 的同步守卫）
const src = readFileSync(join(WWW, 'create.html'), 'utf8');
const declCount = (src.match(/function\s+ensureBackend\s*\(/g) || []).length;
A(declCount === 1, 'ensureBackend 仅声明 1 次（自愈函数改名为 ensureBackendLive，无覆盖）: ' + declCount);
A((src.match(/function\s+ensureBackendLive\s*\(/g) || []).length === 1, 'ensureBackendLive 已独立声明');

// ── 1) 面板精简：「抽帧方式」整块已删除
A(await page.locator('#frameModeTime').count() === 0, '「抽帧方式」切换已删除');
A(await page.locator('#frameAngleRow').count() === 0, '绕拍参数行已删除');
A(await page.locator('#frameFilterRow').count() === 0, '智能过滤行已删除');

// ── 2) 选视频 → 抽帧（此时配置的 apiBase 是连不上的 127.0.0.1:9）
const fcP = page.waitForEvent('filechooser');
await page.locator('#frameRangeRow').click();
const fc = await fcP;
await fc.setFiles(join(WWW, 'test-artifacts', 'probe-5s.mp4'));
await page.waitForSelector('#frameGo', { state: 'visible' });
await page.locator('#frameGo').click();
await page.waitForSelector('.frame-grid img', { timeout: 30000 });

// ── 3) 自动连接自救：候选③（本页主机:8000）命中并写回统一配置
A(await page.evaluate(() => localStorage.getItem('web3d_api_base')) === 'http://127.0.0.1:8000',
  '自动连接：不可达地址已自动纠正为 http://127.0.0.1:8000 并写回统一配置');
A(lastUrl.startsWith('http://127.0.0.1:8000/'), '抽帧请求发往自动纠正后的地址');
A(field('mode') === 'time', '提交 mode=time（恒为时间均匀，无方式切换）');
A(field('rotation_period') === null && field('blur_threshold') === null, '不再携带绕拍/过滤字段');
A(field('time_start') !== null && field('time_end') !== null, '起止时间照常提交');

// ── 4) 完整帧网格 + 双按钮
A(await page.locator('.frame-grid img').count() === 12, '结果渲染全部 12 帧（原实现只显示前 8 张）');
A(await page.locator('#frameZip').isVisible() && await page.locator('#frameShare').isVisible(), '下载 ZIP 与 转发分享 两个按钮并排');

// ── 5) 转发分享真的调用了 Web Share（文件为 zip）
await page.locator('#frameShare').click();
await page.waitForFunction(() => window.__share !== null, undefined, { timeout: 8000 });
const sh = await page.evaluate(() => window.__share);
A(sh.n === 1 && sh.name === 'frames_t1.zip', '转发调用 navigator.share，附件为 frames_t1.zip');
A(sh.text.includes('12 帧'), '分享文案含帧数（12 帧）');
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots/frame-extract-flow.png' });
A(pageErrors.length === 0, '无 pageerror' + (pageErrors.length ? '：' + pageErrors.join(' | ') : ''));

// ── 6) 阴性对照：所有候选都不可达 → 必须给「明确失败文案」，不许甩 raw Failed to fetch
//      这正是用户截图里的症状。去掉 ensureBackendLive 网关 ⇒ 此处必然退化成 raw fetch 错误。
const p2 = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const p2err = [];
p2.on('pageerror', e => p2err.push(String(e)));
await p2.addInitScript(() => { try { localStorage.setItem('web3d_api_base', 'http://127.0.0.1:9'); } catch (e) {} });
await p2.route('**/api/v1/system/ping', route => route.abort('connectionrefused'));
await p2.route('**/extract-frames*', route => route.abort('connectionrefused'));
await p2.goto(`http://127.0.0.1:${PORT}/create.html`, { waitUntil: 'domcontentloaded' });
await p2.locator('.module-card', { hasText: '视频抽帧' }).click();
await p2.waitForSelector('#frameRangeRow');
const fc2 = await Promise.all([p2.waitForEvent('filechooser'), p2.locator('#frameRangeRow').click()]).then(r => r[0]);
await fc2.setFiles(join(WWW, 'test-artifacts', 'probe-5s.mp4'));
await p2.waitForSelector('#frameGo', { state: 'visible' });
await p2.locator('#frameGo').click();
await p2.waitForFunction(() => /后端不可达/.test(document.querySelector('#frameStatus')?.textContent || ''),
  undefined, { timeout: 20000 });
const stTxt = await p2.locator('#frameStatus').textContent();
A(/后端不可达/.test(stTxt) && !/Failed to fetch/i.test(stTxt), '全部候选不可达时给出明确文案，不暴露 raw fetch 错误');
A(await p2.locator('#frameGo').isVisible(), '失败后可重试（按钮仍在，未卡死 uploading 态）');
A(p2err.length === 0, '阴性对照无 pageerror' + (p2err.length ? '：' + p2err.join(' | ') : ''));

console.log('✅ 全部断言通过');
await browser.close(); srv.close();
process.exit(0);
