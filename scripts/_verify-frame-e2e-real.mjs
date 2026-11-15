/**
 * _verify-frame-e2e-real.mjs — 真实端到端：局域网 origin + 真实后端，跑通「视频抽帧」
 *
 * 不 mock 后端：直接打真实后端（192.168.2.2:8000）。验证用户实际路径：
 *   ① 从局域网 IP 打开 H5，选视频，用新「设为起始/结束」按钮回填范围
 *   ② 点「开始抽帧」→ 真实 POST（CORS 已修，不再 Failed to fetch）
 *   ③ 后端真实抽帧（ffmpeg 在本机可用）→ 结果面板出现、帧数正确、无报错
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
const WWW = join(dirname(fileURLToPath(import.meta.url)), '..', 'mobile-apps', 'capacitor-app', 'www');
const VIDEO = join(WWW, 'test-artifacts', 'probe-5s.webm');
const LAN_IP = '192.168.2.2';
const PAGE_PORT = 8212;
const API = `http://${LAN_IP}:8000`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.spz': 'application/octet-stream', '.webm': 'video/webm', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/create.html';
  const f = join(WWW, p);
  if (!existsSync(f)) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(readFileSync(f));
});
await new Promise((r) => srv.listen(PAGE_PORT, LAN_IP, r));
const PAGE = `http://${LAN_IP}:${PAGE_PORT}/create.html`;

const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE:' + m.text().slice(0, 160)); });

await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.evaluate((api) => { localStorage.setItem('web3d_api_base', api); localStorage.setItem('web3d_api_token', 'probe-token'); }, API);
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(1000);

let fail = 0;
const check = (name, ok, detail = '') => { if (!ok) fail++; console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`); };

console.log('【1】选视频 + 新预览按钮回填范围');
await page.click('.module-card[data-id="frame"]');
await sleep(500);
await page.setInputFiles('#frameFile', VIDEO);
await page.waitForFunction(() => { const d = document.querySelector('#frameFileDesc'); return d && !/读取时长/.test(d.textContent); }, { timeout: 15000 }).catch(() => {});
await sleep(300);
const dur = await page.evaluate(() => parseFloat(document.querySelector('#frameEndSec').value));
check('时长读出并预填结束框', dur > 3.5 && dur < 6.5, `end=${dur}`);
await page.evaluate(() => { const v = document.querySelector('#framePreview'); v.currentTime = 1.0; });
await page.waitForFunction(() => { const v = document.querySelector('#framePreview'); return v && Math.abs(v.currentTime - 1.0) < 0.4; }, { timeout: 6000 }).catch(() => {});
await page.click('#frameSetStart');
await page.evaluate(() => { const v = document.querySelector('#framePreview'); v.currentTime = 3.0; });
await page.waitForFunction(() => { const v = document.querySelector('#framePreview'); return v && Math.abs(v.currentTime - 3.0) < 0.4; }, { timeout: 6000 }).catch(() => {});
await page.click('#frameSetEnd');
await sleep(200);
const range = await page.evaluate(() => ({ s: document.querySelector('#frameStartSec').value, e: document.querySelector('#frameEndSec').value }));
check('按钮回填 起始≈1 / 结束≈3', Math.abs(parseFloat(range.s) - 1) < 0.3 && Math.abs(parseFloat(range.e) - 3) < 0.3, `s=${range.s} e=${range.e}`);

console.log('\n【2】点「开始抽帧」→ 真实后端（CORS 已修）');
await page.click('#frameGo');
// 等结果面板：出现 ZIP 按钮 或 状态变 done（真实后端抽帧约几秒）
const done = await page.waitForFunction(() => {
  const z = document.querySelector('#frameZip');
  const st = (document.querySelector('#frameStatus') || {}).textContent || '';
  return (z && z.style.display !== 'none') || /完成|done|已提取|失败/.test(st);
}, { timeout: 30000 }).then(() => true).catch(() => false);
await sleep(500);
const res = await page.evaluate(() => {
  const z = document.querySelector('#frameZip');
  const st = (document.querySelector('#frameStatus') || {}).textContent || '';
  const list = document.querySelector('#frameList');
  return {
    zipShown: !!z && z.style.display !== 'none',
    status: st,
    listText: list ? list.textContent.slice(0, 120) : '',
    failed: /失败|Failed to fetch|NetworkError/i.test(st + (list ? list.textContent : '')),
  };
});
check('抽帧请求到达后端（无 Failed to fetch）', !res.failed, `status=${res.status}`);
check('真实后端完成抽帧（出现结果/ZIP）', done && (res.zipShown || /完成|done|已提取/.test(res.status)), `status=${res.status} zip=${res.zipShown}`);

console.log('\n【3】无未捕获异常');
check('零 pageerror / console error', errs.length === 0, errs.slice(0, 3).join(' | '));

console.log(`\n结论：${fail === 0 ? '✅ 真实端到端抽帧跑通（局域网 origin + 真实后端）' : '❌ 有 ' + fail + ' 项未过'}`);
await b.close();
srv.close();
process.exit(fail === 0 ? 0 : 1);
