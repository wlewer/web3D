/**
 * LOD v2 全链路验证（2026-10-26）：导入(分块解包) → 网格合并 → 卡片URL → SW条目直读 → 渲染
 * 自包含：内置静态服务 + puppeteer/CDP。用法：node tests/verify_lod_v2_grid.mjs
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'mobile-apps/capacitor-app/www');
const PORT = 5199;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.zip': 'application/zip', '.webp': 'image/webp', '.png': 'image/png', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const fp = path.join(WWW, rel === '/' ? 'index.html' : rel);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end('404'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

// 驱动：playwright（与 tests/verify_lod_offline.mjs 同驱动，勿换 puppeteer）
let chromium;
try { ({ chromium } = await import('playwright')); } catch (e) { console.error('缺少 playwright'); server.close(); process.exit(1); }

const zipPath = path.join(ROOT, 'tests/out/lodtest-verify.zip');
fs.copyFileSync(zipPath, path.join(WWW, '__verify_lod.zip')); // 临时：供页面 fetch
const base = `http://localhost:${PORT}`;
const results = [];
const ok = (n, c, extra = '') => { results.push(`${c ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); return c; };

const browser = await chromium.launch({ args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-gl=swiftshader'] });
try {
  // ── 步骤1：在 index 页真实导入（v2 分块解包）──
  const ctx = await browser.newContext(); // 显式 context：两页共享 IndexedDB/localStorage
  const p1 = await ctx.newPage();
  const errs = [];
  p1.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p1.goto(base + '/index.html', { waitUntil: 'networkidle' });
  await new Promise((r) => setTimeout(r, 1500)); // 等 SW 注册

  const importRes = await p1.evaluate(async () => {
    const r = await fetch('/__verify_lod.zip');
    const blob = await r.blob();
    const file = new File([blob], 'verify-lod.zip', { type: 'application/zip' });
    const key = await window.__wbLodImport.importFromBlob(file, 'verify-lod.zip', () => {});
    const list = window.__wbLodImport.list();
    return { key, listCount: list.length, first: list[0] };
  });
  ok('① 导入成功（v2 分块解包入库）', !!importRes.key && importRes.listCount > 0, JSON.stringify(importRes.first && { key: importRes.first.key, count: importRes.first.count, v: importRes.first.v }));

  // 校验条目是否真写入索引库（按 {key}/lod-meta.json 直查）
  const entryCheck = await p1.evaluate((key) => new Promise((res) => {
    const rq = indexedDB.open('web3d_convert', 2);
    rq.onsuccess = () => {
      const db = rq.result, tx = db.transaction('conv', 'readonly'), os = tx.objectStore('conv');
      const g = os.get(key + '/lod-meta.json');
      g.onsuccess = () => res({ has: !!g.result, size: g.result ? (g.result.byteLength || g.result.size || 0) : 0 });
      g.onerror = () => res({ has: false });
    };
    rq.onerror = () => res({ has: false });
  }), importRes.key);
  ok('② 条目直读键存在（{key}/lod-meta.json）', entryCheck.has, `${entryCheck.size} bytes`);

  // ── 步骤2：重载首页，网格应出现 LOD 卡片且 URL 指向 /converted/ ──
  await p1.reload({ waitUntil: 'networkidle' });
  await new Promise((r) => setTimeout(r, 2500));
  const grid = await p1.evaluate((key) => {
    const links = Array.from(document.querySelectorAll('a[href]'));
    const hit = links.filter((a) => decodeURIComponent(a.getAttribute('href')).includes(key));
    return { n: hit.length, href: hit[0] ? decodeURIComponent(hit[0].getAttribute('href')) : '', text: hit[0] ? hit[0].textContent.replace(/\s+/g, ' ').trim().slice(0, 40) : '' };
  }, importRes.key);
  ok('③ 网格出现 LOD 卡片且直进 viewer', grid.n > 0 && /\/converted\/.+\/lod-meta\.json/.test(decodeURIComponent(grid.href || '')), `${grid.n} 张, ${grid.text}`);

  // ── 步骤3：打开 viewer，验证 SW 条目直读（/converted/** 全 200）──
  // ⚠ 必须复用 p1 的 context：playwright 的 browser.newPage() 会新建独立 BrowserContext
  //   （IndexedDB/localStorage 不共享）⇒ 会导致「导入成功但 viewer 读不到」的假失败。
  const p2 = await ctx.newPage();
  const conv = [];
  const wantKey = importRes.key;
  p2.on('response', (r) => { const u = r.url(); if (u.includes('/converted/')) conv.push({ u: u.split('/').slice(-1)[0], s: r.status() }); });
  const viewerUrl = `${base}/viewer.html?content=${encodeURIComponent('/converted/' + importRes.key + '/lod-meta.json')}`;
  await p2.goto(viewerUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 9000));
  const bad = conv.filter((c) => c.s !== 200);
  ok('④ SW 条目直读：/converted/** 全部 200', conv.length > 0 && bad.length === 0, `${conv.length} 个请求, 非200=${bad.length}${bad.length ? ' 例:' + JSON.stringify(bad[0]) : ''}`);

  // 定点：viewer 页内直接 fetch（区分「SW 未接管」与「接管后条目 miss」）
  const probe = await p2.evaluate(async (k) => {
    const ctl = navigator.serviceWorker.controller;
    let st = -1, body = '', hdr = '';
    try { const r = await fetch('/converted/' + k + '/lod-meta.json'); st = r.status; hdr = r.headers.get('X-Conv-Sw') || '(无版本头=旧SW)'; body = (await r.text()).slice(0, 60); } catch (e) { body = 'ERR ' + e.message; }
    return { controller: !!ctl, script: (ctl && ctl.scriptURL) || '', st, hdr, body };
  }, importRes.key);
  ok('④-b viewer 页内 fetch 条目', probe.st === 200, JSON.stringify(probe));

  // ④-c 页面（非 SW）视角读同一键：区分「数据没写进去」与「SW 侧存储视角不一致」
  const pageRead = await p2.evaluate((k) => new Promise((res) => {
    const rq = indexedDB.open('web3d_convert', 2);
    rq.onsuccess = () => {
      const db = rq.result;
      let hasStores = Array.from(db.objectStoreNames).join(',');
      try {
        const g = db.transaction('conv', 'readonly').objectStore('conv').get(k + '/lod-meta.json');
        g.onsuccess = () => res({ has: !!g.result, size: g.result ? (g.result.byteLength || 0) : 0, stores: hasStores });
        g.onerror = () => res({ has: false, stores: hasStores, err: 'get error' });
      } catch (e) { res({ has: false, err: e.message, stores: hasStores }); }
    };
    rq.onerror = () => res({ has: false, err: 'open error' });
  }), importRes.key);
  ok('④-c viewer 页面(非SW)能读到条目', pageRead.has, JSON.stringify(pageRead));

  const render = await p2.evaluate(() => ({ splats: window.__wbLiveSplats || 0, diag: (typeof window.__wbDiag === 'function' ? window.__wbDiag() : null) }));
  ok('⑤ 渲染有点数（>0）', render.splats > 0, `splats=${render.splats}`);
  ok('⑥ 无 console.error', errs.length === 0, errs.slice(0, 2).join(' | '));

  await p2.screenshot({ path: path.join(ROOT, 'tests/out/lod_v2_grid_verify.png') });
} catch (e) {
  results.push('❌ 脚本异常: ' + e.message);
} finally {
  fs.unlinkSync(path.join(WWW, '__verify_lod.zip')); // 清理临时包，避免进 APK
  await browser.close();
  server.close();
}
console.log('\n=== LOD v2 全链路验证 ===');
results.forEach((r) => console.log(r));
console.log(results.every((r) => r.startsWith('✅')) ? '\n🎉 全部通过' : '\n⚠ 有失败项，需排查');
