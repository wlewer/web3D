/** 手机端制作页截图（iPhone 视口）：网格 + AI 生成面板 + 上传面板。 */
import http from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';

const PROJECT = 'D:/HBuilderProjects/web3D';
const WWW = join(PROJECT, 'mobile-apps/capacitor-app/www');
const OUT = join(PROJECT, 'outputs', 'mobile-create');
const PORT = 5059;
const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium, devices } = feRequire('playwright');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  const f = join(WWW, p === '/' ? 'index.html' : p.replace(/^\//, ''));
  try {
    const i = await stat(f);
    if (i.isDirectory()) { res.writeHead(404); res.end(); return; }
    const b = await readFile(f);
    res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'Content-Length': b.length });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function main() {
  await mkdir(OUT, { recursive: true });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const base = `http://127.0.0.1:${PORT}`;
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const iphone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
  const ctx = await browser.newContext({ ...iphone });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const screen = async (n) => { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, n), Buffer.from(data, 'base64')); console.log('📸', n); };
  // subPage 是铺满屏的 fixed 覆盖层：直接整页截图即可，禁用动画避免 rAF/过渡抖动
  const shootSub = async (n) => {
    await page.locator('#subPage').screenshot({ path: join(OUT, n), animations: 'disabled' });
    console.log('📸', n);
  };

  let polls = 0;
  await ctx.route('**/api/v1/generation/**', (route) => {
    const u = route.request().url();
    if (u.includes('/status/')) { polls++; const done = polls >= 2;
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ status: done ? 'completed' : 'processing', message: done ? '生成完成' : '正在生成中…', progress: done ? 100 : 50 }) }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ uid: 'hunyuan_test123' }) });
  });
  await ctx.route('**/api/v1/models/upload', (route) =>
    route.fulfill({ status: 201, contentType: 'application/json',
      body: JSON.stringify({ id: 'model_test', display_name: '手机上传测试', format: 'glb', status: 'approved' }) }));

  await ctx.route('**/api/v1/system/ping', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, version: 'test', message: 'pong' }) }));

  // ① 未配置后端（把 app-config.json 抹空）⇒ 首屏徽标 + 守卫触发
  await ctx.route('**/app-config.json', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ apiBase: '', webBase: '', useBackend: true }) }));
  await page.goto(`${base}/create.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(700);
  await screen('00-grid-unconfigured.png');
  await page.click('.module-card[data-id="ai-gen"]');
  await page.waitForTimeout(500);
  await shootSub('01-guard-to-service.png');

  // ② 配好后端并在连接卡片自检通过
  await page.fill('#svcBase', base);
  await page.fill('#svcToken', 'tok_demo');
  await page.click('#svcSave'); await page.waitForTimeout(200);
  await page.click('#svcPing');
  await page.waitForSelector('#svcStatus.ok', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(200);
  await shootSub('02-service-ping-ok.png');

  await page.click('#subBack'); await page.waitForTimeout(400);
  await screen('03-grid-connected.png');

  await page.click('.module-card[data-id="ai-gen"]');
  await page.waitForTimeout(450);
  await shootSub('04-ai-engines.png');

  await page.setInputFiles('#aiFile', { name: 't.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForSelector('#aiResult .result-card', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  await shootSub('05-ai-done.png');

  await page.click('#subBack'); await page.waitForTimeout(400);
  await page.click('.module-card[data-id="upload"]'); await page.waitForTimeout(450);
  await shootSub('06-upload-form.png');

  await page.setInputFiles('#upFile', { name: 'm.glb', mimeType: 'model/gltf-binary', buffer: PNG });
  await page.waitForSelector('#upResult .result-card', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  await shootSub('07-upload-done.png');

  await page.click('#subBack'); await page.waitForTimeout(400);
  await page.click('.module-card[data-id="convert"]'); await page.waitForTimeout(450);
  await shootSub('08-convert-panel.png');

  await page.click('#subBack'); await page.waitForTimeout(400);
  await page.click('.module-card[data-id="frame"]'); await page.waitForTimeout(450);
  await shootSub('09-frame-panel.png');

  await browser.close(); server.close();
  console.log('完成:', OUT);
}
main().catch((e) => { console.error(e); server.close(); process.exit(1); });
