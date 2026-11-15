// 验证：视频抽帧面板精简改版（2026-10-15）——环境无关版（headless 无法解码视频元数据，
// 故对 currentTime 打桩、手动派发 input，验证「设为起/止 → 隐藏数据源 → 摘要刷新」接线）
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const WWW = join(dirname(fileURLToPath(import.meta.url)), '..', 'www');
const PORT = 5735;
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
const A = (cond, msg) => { if (!cond) throw new Error('断言失败: ' + msg); console.log('  ✓', msg); };

await page.goto(`http://127.0.0.1:${PORT}/create.html`, { waitUntil: 'domcontentloaded' });
await page.locator('.module-card', { hasText: '视频抽帧' }).click();
await page.waitForSelector('#frameRangeRow');

// 1) 精简生效
A(await page.locator('.panel-hint').count() === 0, '顶部说明卡已移除');
A(await page.locator('.conn-banner').count() === 0, '后端配置横幅已移除');
A(!(await page.locator('#frameStartSec').isVisible()) && !(await page.locator('#frameEndSec').isVisible()), '起/止数字框已隐藏（保留为数据源）');
A((await page.locator('#frameRangeText').textContent()).trim() === '整段', '默认摘要 = 整段');

// 布局：时间范围/最大帧数 整行（上下），每秒帧数 与 输出格式 并排（左右）
const rangeBox = await page.locator('#frameRangeRow').boundingBox();
const rateBox = await page.locator('#frameRate').boundingBox();
const fmtBox = await page.locator('#frameFormat').boundingBox();
// 注意：绕拍参数行也用 .params-col2 ⇒ 必须取第一个（帧率‖格式 那一行）
const col2Box = await page.locator('.params-col2').first().boundingBox();
A(Math.abs(rateBox.y - fmtBox.y) < 24 && fmtBox.x > rateBox.x + 40, '每秒帧数与输出格式并排同一行（左右分列）');
A(rateBox.width > 100 && fmtBox.width > 100, '两列各占半宽（未被挤压）');
A(!(await page.locator('#frameMax').isVisible()), '最大帧数可见行已移除');
A(await page.evaluate(() => document.getElementById('frameMax').value) === '60', 'max_frames 上限保留 60（提交行为不变）');
A(col2Box.y - (rangeBox.y + rangeBox.height) <= 16, '行间距已收窄（setting-row margin 归零，仅剩 gap）');
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots/frame-simplified-top.png' });

// 未选视频：选择卡位于最上（参数区之上）
const cardBox0 = await page.locator('#framePickCard').boundingBox();
const rrBox0 = await page.locator('#frameRangeRow').boundingBox();
A(cardBox0.y < rrBox0.y, '未选视频时「选择视频」卡位于最上');

// 2) 未选视频点「时间范围」→ 弹选视频框
const fcP = page.waitForEvent('filechooser', undefined, { timeout: 5000 });
await page.locator('#frameRangeRow').click();
const fc = await fcP;
await fc.setFiles(join(WWW, 'test-artifacts', 'probe-5s.mp4'));
await page.waitForSelector('#framePreview', { state: 'visible', timeout: 5000 });
await page.waitForSelector('#frameSeekRow', { state: 'visible', timeout: 5000 });
console.log('  ✓ 点「时间范围」弹选视频框；选完出预览与设为起/止行');

// 选中后：大卡收起 → 紧凑摘要行（本地名）+「替换」重选入口
A(!(await page.locator('#framePickCard').isVisible()), '选中后「选择视频」大卡已收起（不再占地方）');
A(await page.locator('#framePickedRow').isVisible(), '紧凑摘要行显示');
A((await page.locator('#framePickedName').textContent()).includes('probe-5s.mp4'), '摘要行显示本地视频名');
const pBox = await page.locator('#framePreview').boundingBox();
const rBox2 = await page.locator('#frameRangeRow').boundingBox();
const prBox = await page.locator('#framePickedRow').boundingBox();
A(prBox.y < pBox.y && pBox.y < rBox2.y, '布局顺序：视频摘要行 → 预览画面 → 时间范围');
const fc2P = page.waitForEvent('filechooser', undefined, { timeout: 5000 });
await page.locator('#frameReplaceBtn').click();
const fc2 = await fc2P;
await fc2.setFiles(join(WWW, 'test-artifacts', 'probe-5s.avi'));
await page.waitForFunction(() => document.getElementById('framePickedName').textContent.includes('.avi'), undefined, { timeout: 5000 });
A(true, '「替换」重选后摘要更新为新文件（选错可重选）');

// 3) 桩 currentTime=2.5 → 点「设为起始」→ 隐藏数据源 + 摘要同步
await page.evaluate(() => {
  const v = document.getElementById('framePreview');
  Object.defineProperty(v, 'currentTime', { get() { return 2.5; }, configurable: true });
});
await page.locator('#frameSetStart').click();
A(await page.evaluate(() => document.getElementById('frameStartSec').value) === '2.5', '隐藏数据源同步（frameStartSec=2.5）');
A((await page.locator('#frameRangeText').textContent()).includes('0:02'), '摘要更新为 0:02 ~ …');

// 4) 结束值经 input 事件 → 摘要完整形态
await page.evaluate(() => {
  const e = document.getElementById('frameEndSec');
  e.value = '5';
  e.dispatchEvent(new Event('input', { bubbles: true }));
});
A((await page.locator('#frameRangeText').textContent()).trim() === '0:02 ~ 0:05', '摘要 = 0:02 ~ 0:05（与数字框同源）');
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots/frame-simplified-locate.png' });

// 5) 已选视频点「时间范围」→ 定位高亮
await page.locator('#frameRangeRow').click();
await page.waitForFunction(() => document.getElementById('frameSeekRow').classList.contains('frame-seek-flash'), undefined, { timeout: 3000 });
A(true, '点「时间范围」定位到视频画面并高亮设为起/止行');

A(pageErrors.length === 0, '无 pageerror' + (pageErrors.length ? '：' + pageErrors.join(' | ') : ''));
console.log('✅ 全部断言通过');
await browser.close(); srv.close();
process.exit(0);
