// 验证：手机端「训练 3D 模型」闭环 + 登录取 Token + 转换目标格式（2026-10-16，纯手机端改动）
//   后端全部 page.route mock。真端契约已由 tests/verify_mobile_pipeline.py 对真后端实测过：
//   抽帧免鉴权可用；训练 POST /api/v1/generation/opensplat 免鉴权；抓取/转换需 Admin Token。
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const WWW = join(dirname(fileURLToPath(import.meta.url)), '..', 'www');
const PORT = 5743;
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

// 预置不可达地址 ⇒ 验证自愈网关先纠正到 127.0.0.1:8000 再用
await page.addInitScript(() => { try { localStorage.setItem('web3d_api_base', 'http://127.0.0.1:9'); } catch (e) {} });

const PLY = Buffer.from('ply\nformat ascii 1.0\nelement vertex 0\nend_header\n', 'utf8');
const SOG = Buffer.from('PKfake-sog', 'utf8');
let trainBodyFields = [], trainFiles = 0, convertedTarget = '', loginBody = '', savedModel = null;

await page.route('**/api/v1/system/ping', route => {
  if (route.request().url().startsWith('http://127.0.0.1:8000/')) {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
  } else { route.abort('connectionrefused'); }
});
// 训练提交
await page.route('**/api/v1/generation/opensplat', route => {
  const pd = route.request().postDataBuffer();
  const s = pd ? pd.toString('latin1') : '';
  trainFiles = (s.match(/name="files"/g) || []).length;
  trainBodyFields = ['device', 'num_threads', 'max_image_size', 'iters', 'ai_enabled']
    .filter(k => s.includes(`name="${k}"`));
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ uid: 'opensplat_ab12cd34', status: 'processing' }) });
});
// 训练轮询：首次 processing，之后 completed
let pollCount = 0;
await page.route('**/api/v1/generation/status/**', route => {
  pollCount++;
  if (pollCount < 2) {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'processing', progress: 42, message: '[OpenSplat] 训练中', step_info: '300/7000' }) });
  } else {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'completed', progress: 100, message: '完成', result_url: '/static-models/opensplat/opensplat_ab12cd34.ply' }) });
  }
});
await page.route('**/static-models/opensplat/**', route => route.fulfill({ status: 200, contentType: 'application/octet-stream', body: PLY }));
// 登录
await page.route('**/api/v1/auth/login', route => {
  loginBody = route.request().postData() || '';
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: { access_token: 'tok_test_123', user: { email: 'me@demo.com' } } }) });
});
// 转换
let convBody = '';
await page.route('**/model-convert/upload', route => {
  convBody = route.request().postData() || '';
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ task_id: 'cv1', status_url: '/api/v1/settings/model-convert/status/cv1' }) });
});
await page.route('**/model-convert/status/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'completed', progress: 100, message: 'ok', file_size: 3.5 }) }));
await page.route('**/model-convert/download/**', route => route.fulfill({ status: 200, contentType: 'application/octet-stream', body: SOG }));
// 抽帧（供「抽完直接训练」链路）
await page.route('**/extract-frames*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ task_id: 't9' }) }));
let frameCount = 3;   // 先给 3 帧验证"不足 8 帧被拦"，再切换成 10 帧验证成功路径
await page.route('**/media/tasks/**', route => {
  const frames = Array.from({ length: frameCount }, (_, i) => ({ name: `f${i + 1}.jpg`, url: `/api/v1/media/frames/t9/f${i + 1}.jpg` }));
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'done', count: frameCount, percent: 100, frames, zip_url: '/api/v1/media/frames/t9/archive.zip' }) });
});
await page.route('**/media/frames/**', route => route.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from('ffd8ffe000104a46494600010100000100010000ffdb004300', 'hex') }));

await page.goto(`http://127.0.0.1:${PORT}/create.html`, { waitUntil: 'domcontentloaded' });

// ── 1) 训练卡片存在并可进入
A(await page.locator('.module-card', { hasText: '训练 3D 模型' }).count() === 1, '制作页出现「训练 3D 模型」卡片');
await page.locator('.module-card', { hasText: '训练 3D 模型' }).click();
await page.waitForSelector('#trainFiles', { state: 'attached' });   // file input 是 display:none
A(await page.locator('#trainGo').isVisible() === false, '未选输入时不显示「开始训练」');

// ── 2) 选 3 张照片 → 训练 → 存本地目录
const fc = await Promise.all([
  page.waitForEvent('filechooser'),
  page.locator('label[for="trainFiles"]').click(),
]).then(r => r[0]);
const IMGS = [
  'fx-mob-final.png', 'fx-mob-open.png', 'fx-mob-panel.png', 'fx-mob-mobius.png',
  'fx-mob-full-res.png', 'h5-final.png', 'h5-modal.png', 'h5-panel.png', 'h5-shape.png',
].map(n => join(WWW, 'test-artifacts', n));
// 先验证「不足 8 张」被前端拦住（后端实测单图/少视角直接 400 ⇒ 不能让用户白等）
await fc.setFiles(IMGS.slice(0, 3));
await page.waitForSelector('#trainGo', { state: 'visible' });
A(/已选 3 张/.test(await page.locator('#trainPicked').textContent()), '选中 3 张照片后显示摘要');
await page.locator('#trainGo').click();
await page.waitForFunction(() => /至少需要 8 张/.test(document.querySelector('#toast')?.textContent || ''), undefined, { timeout: 8000 });
A(true, '不足 8 张照片时被前端拦下并提示（后端硬约束前移）');
// 再选满 8 张正式训练
const fc8 = await Promise.all([
  page.waitForEvent('filechooser'),
  page.locator('label[for="trainFiles"]').click(),
]).then(r => r[0]);
await fc8.setFiles(IMGS.slice(0, 8));
A(/已选 8 张/.test(await page.locator('#trainPicked').textContent()), '改选 8 张后摘要更新');
await page.locator('#trainGo').click();
await page.waitForFunction(() => /已存入本地模型目录/.test(document.querySelector('#trainStatus')?.textContent || ''), undefined, { timeout: 30000 });
A(await page.locator('#trainOpen').isVisible(), '训练完成后出现「立即打开查看」');
savedModel = await page.evaluate(() => JSON.parse(localStorage.getItem('web3d_local_models_index') || '[]')[0]);
A(savedModel && savedModel.id === 'train:opensplat_ab12cd34', '产物以 train:<uid> 存入本地模型目录');
A(savedModel && savedModel.format === 'ply', '存为 ply 格式（离线可渲染）');
A(trainFiles === 8, '提交训练时上传了 8 个文件: ' + trainFiles);
A(trainBodyFields.length === 5, '训练参数齐全（device/num_threads/max_image_size/iters/ai_enabled）');
const base = await page.evaluate(() => localStorage.getItem('web3d_api_base'));
A(base === 'http://127.0.0.1:8000', '训练同样走自愈网关（地址已自动纠正）: ' + base);

// ── 3) 抽帧结果出现「用这 N 帧训练 3D 模型」出口
await page.locator('#subBack').click();
await page.locator('.module-card', { hasText: '视频抽帧' }).click();
await page.waitForSelector('#frameRangeRow', { state: 'visible' });
// 未选视频时点「时间范围」⇒ 直接弹选视频框（与既有抽帧验证同路径）
const fc2 = await Promise.all([page.waitForEvent('filechooser'), page.locator('#frameRangeRow').click()]).then(r => r[0]);
await fc2.setFiles(join(WWW, 'test-artifacts', 'probe-5s.mp4'));
await page.waitForSelector('#frameGo', { state: 'visible' });
await page.locator('#frameGo').click();
await page.waitForSelector('#frameTrain', { timeout: 30000 });
A(/用这 3 帧训练/.test(await page.locator('#frameTrain').textContent()), '抽帧结果出现「用这 3 帧训练 3D 模型」出口');
await page.locator('#frameTrain').click();
await page.waitForFunction(() => /至少需要 8 帧/.test(document.querySelector('#toast')?.textContent || ''), undefined, { timeout: 15000 });
A(true, '不足 8 帧时抽帧→训练被拦下并给出明确提示');

// 切到 10 帧再抽一次 ⇒ 走成功路径
frameCount = 10;
await page.locator('#frameGo').click();
await page.waitForFunction(() => /用这 10 帧训练/.test(document.querySelector('#frameTrain')?.textContent || ''), undefined, { timeout: 30000 });
await page.locator('#frameTrain').click();
await page.waitForFunction(() => /已训练并存入本地目录/.test(document.querySelector('#frameTrain')?.textContent || ''), undefined, { timeout: 30000 });
A(true, '抽帧 → 训练 全链路在手机端跑通（帧回取 + 训练 + 存本地）');

// ── 4) 后端连接：邮箱密码登录取 Token
await page.locator('#subBack').click();
await page.locator('.module-card', { hasText: '后端连接' }).click();
await page.waitForSelector('#svcLogin');
await page.locator('#svcEmail').fill('me@demo.com');
await page.locator('#svcPwd').fill('secret');
await page.locator('#svcLogin').click();
await page.waitForFunction(() => /已登录/.test(document.querySelector('#svcStatus')?.textContent || ''), undefined, { timeout: 10000 });
A(await page.evaluate(() => localStorage.getItem('web3d_api_token')) === 'tok_test_123', '登录取到的 Token 写入统一配置');
A(/me@demo.com/.test(loginBody) && /secret/.test(loginBody), '登录请求带邮箱与密码');

// ── 5) 格式转换：默认目标 = 单文件 sog（可存手机）
await page.locator('#subBack').click();
await page.locator('.module-card', { hasText: '格式转换' }).click();
await page.waitForSelector('#convTargetSeg');
A(await page.locator('#convTargetSeg button.on').getAttribute('data-tf') === 'sog', '转换默认目标 = 单文件 SOG（存手机）');
const fc3 = await Promise.all([page.waitForEvent('filechooser'), page.locator('label[for="convFile"]').click()]).then(r => r[0]);
await fc3.setFiles(join(WWW, 'test-artifacts', 'probe-5s.mp4'));
await page.waitForFunction(() => /已存入本地模型目录/.test(document.querySelector('#convStatus')?.textContent || ''), undefined, { timeout: 30000 });
convertedTarget = (await page.evaluate(() => JSON.parse(localStorage.getItem('web3d_local_models_index') || '[]')[0])) || {};
A(convertedTarget.id === 'conv:cv1' && convertedTarget.format === 'sog', '转换产物（SOG）已存进手机本地目录');
A(await page.locator('#convOpen').isVisible(), '转换完成出现「立即打开查看」');

A(pageErrors.length === 0, '无 pageerror' + (pageErrors.length ? '：' + pageErrors.join(' | ') : ''));
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots/mobile-train-flow.png' });
console.log('✅ 全部断言通过');
await browser.close(); srv.close();
process.exit(0);
