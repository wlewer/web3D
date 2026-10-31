// verify_lod_offline.mjs — LOD 离线包全链路验证（一次性脚本，规则210：合并单跑）
// 链路：PC 打包 zip（pack_lod_zip.py）→ 手机端导入 UI（lod-import.js：zip 原样入库）
//   → convert-sw.js 从 zip 切片服务 /converted/{key}/lod-meta.json + 瓦片
//   → viewer.html IS_LOD→octree 渲染（离线，无任何模型网络请求）。
// 运行：node tests/verify_lod_offline.mjs   （前置：python scripts/pack_lod_zip.py tests/out/mobile-probe-assets/lodtest tests/out/lodtest.zip）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve('mobile-apps/capacitor-app/www');
const PORT = 8098;
const ZIP = path.resolve('tests/out/lodtest.zip');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webp': 'image/webp', '.png': 'image/png', '.sog': 'application/octet-stream'
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  // 模拟"完全离线"：对模型/瓦片请求一律 503——离线包渲染必须零网络依赖
  if (/\/models\/|lodtest/.test(p)) { res.writeHead(503); res.end('OFFLINE'); return; }
  const fp = path.join(ROOT, p);
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise(r => server.listen(PORT, r));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan']
});
const page = await browser.newPage();
// ⚠ 不做任何 route 拦截：sw.js（含 convert-sw 逻辑）是本链路主角，必须真实注册并接管
const logs = [];
const KEY = /lod-import|convert-sw|octree|lod|webgpu|hybrid|pageerror|Error|count=|renderers=/i;
page.on('console', m => { const t = m.text(); if (KEY.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 260)); });
page.on('pageerror', e => logs.push('[pageerror] ' + String(e.message).slice(0, 260)));

// 1. 首页：注册 convert-sw（scope /converted/）+ 挂载导入器
await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(1200);
const swState = await page.evaluate(async () => {
  for (let i = 0; i < 30; i++) {
    const reg = await navigator.serviceWorker.getRegistration('./');
    if (reg && reg.active) return 'active:' + reg.active.scriptURL.split('/').pop();
    await new Promise(r => setTimeout(r, 300));
  }
  return 'missing';
}).catch(e => 'err:' + e.message);
console.log('根 SW（含 convert-sw 逻辑）状态 =', swState);

// 2. 导入 zip（走导入器真实入口 importFromBlob）
const zipBuf = new Uint8Array(fs.readFileSync(ZIP));
const importKey = await page.evaluate(async (u8) => {
  const f = new File([u8], 'lodtest.zip', { type: 'application/zip' });
  return await window.__wbLodImport.importFromBlob(f, 'lodtest.zip', () => {});
}, zipBuf).catch(e => 'IMPORT-FAIL: ' + e.message);
console.log('导入 key =', importKey);
if (String(importKey).startsWith('IMPORT-FAIL') || !String(importKey).startsWith('lodzip-')) {
  console.log('\n===== 日志 =====\n' + logs.join('\n'));
  await browser.close(); server.close(); process.exit(1);
}

// 3. 打开离线包（/converted/ 路由 → convert-sw 从 zip 切片）
await page.goto(`http://localhost:${PORT}/viewer.html?content=${encodeURIComponent('/converted/' + importKey + '/lod-meta.json')}&debug=1`,
  { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => logs.push('[goto-error] ' + e.message));
await page.waitForTimeout(16000);

// 4. 取证：清单 + 截图（隐藏🐞面板）
const listState = await page.evaluate(() => window.__wbLodImport && window.__wbLodImport.list()).catch(e => 'err:' + e.message);
fs.mkdirSync('tests/out', { recursive: true });
try {
  await page.evaluate(() => {
    document.querySelectorAll('div').forEach(d => {
      const t = (d.textContent || '') + (d.id || '');
      if (/真机调试日志|debug-panel/i.test(t) && d.offsetWidth > 200) {
        const cs = getComputedStyle(d);
        if (cs.position === 'fixed' || cs.position === 'absolute') d.style.display = 'none';
      }
    });
  }).catch(() => {});
  const client = await page.context().newCDPSession(page);
  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('tests/out/verify_lod_offline.png', Buffer.from(shot.data, 'base64'));
  logs.push('[shot] 已存 tests/out/verify_lod_offline.png');
} catch (e) { logs.push('[shot-error] ' + e.message); }

console.log('\n===== 导入清单 =====');
console.log(String(JSON.stringify(listState, null, 2) ?? 'null').slice(0, 500));
console.log('\n===== 关键日志 =====');
console.log(logs.join('\n'));
console.log('\n判定要点：octree 诊断行应有 renderers>=1 count>0 coarseReady=true（且瓦片请求全部来自 zip 切片，server 侧模型请求=503 仍成功）');
await browser.close();
server.close();
