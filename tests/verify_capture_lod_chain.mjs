// 抓取模型黑屏闭环验证（单脚本·规则210）：模拟手机端「SuperSplat LOD 整包抓取 → importFromFiles 入库
//   → SW /converted/ 路由 → viewer octree 渲染」全链，在电脑端 Chromium 复现。
// 运行：node tests/verify_capture_lod_chain.mjs   （自带静态服务 :8123，/­_lodfixture/ 映射 backend/static/_lod_lab）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const WWW = path.resolve('mobile-apps/capacitor-app/www');
const FIXTURE = path.resolve('backend/static/_lod_lab');
const PORT = 8123;

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.sog': 'application/octet-stream', '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = p.startsWith('/_lodfixture/')
    ? path.join(FIXTURE, p.slice('/_lodfixture/'.length))
    : path.join(WWW, p);
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('404 ' + p); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream',
      'Service-Worker-Allowed': '/',
    });
    res.end(data);
  });
});
await new Promise(r => server.listen(PORT, r));

// 夹具文件清单（相对 lod-meta.json 平级）
function walk(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}
const fixtureFiles = walk(FIXTURE);
console.log('[fixture] 文件数=' + fixtureFiles.length, fixtureFiles.slice(0, 4));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'],
});

// ⚠ browser.newPage() 每次都建新 context（独立 IndexedDB/SW）——必须显式单 context，
//   模拟真机「同一 WebView 内 create → viewer 导航」的存储共享。
const context = await browser.newContext();
const pageA = await context.newPage();
const consoleA = [];
pageA.on('console', m => consoleA.push('[' + m.type() + '] ' + m.text()));
pageA.on('pageerror', e => consoleA.push('[pageerror] ' + e.message));
await pageA.goto(`http://localhost:${PORT}/create.html`, { waitUntil: 'load', timeout: 60000 });

const importResult = await pageA.evaluate(async (names) => {
  try {
    await navigator.serviceWorker.ready;
    const files = [];
    for (const n of names) {
      const r = await fetch('/_lodfixture/' + n);
      if (!r.ok) throw new Error('fixture fetch ' + n + ' → ' + r.status);
      files.push({ name: n, data: new Uint8Array(await r.arrayBuffer()) });
    }
    const key = await window.__wbLodImport.importFromFiles(files, 'capture-test');
    return { ok: true, key, count: files.length };
  } catch (e) { return { ok: false, error: e.message }; }
}, fixtureFiles);
console.log('[import] ' + JSON.stringify(importResult));
if (!importResult.ok) {
  console.log('\n=== pageA 控制台（尾部）===\n' + consoleA.slice(-12).join('\n'));
  await browser.close(); server.close(); process.exit(1);
}

// ── SW 路由直验：/converted/<key>/lod-meta.json 能否取到 ──
const swCheck = await pageA.evaluate(async (key) => {
  const r = await fetch('/converted/' + key + '/lod-meta.json');
  const t = await r.text();
  return { status: r.status, bytes: t.length, isMeta: t.includes('"filenames"') };
}, importResult.key);
console.log('[sw-route] ' + JSON.stringify(swCheck));

// ── 第 2 页：网格同款 URL 打开 viewer（octree 路线）——同 context（真机导航语义）──
const pageB = await context.newPage();
const consoleB = [];
const failed404 = [];
pageB.on('console', m => consoleB.push('[' + m.type() + '] ' + m.text()));
pageB.on('pageerror', e => consoleB.push('[pageerror] ' + e.message));
pageB.on('response', async r => {
  if (r.status() >= 400 && r.url().includes('/converted/')) {
    let body = '';
    try { body = (await r.text()).slice(0, 60); } catch (e) {}
    failed404.push(r.status() + ' ' + r.url() + ' body="' + body + '"');
  }
});
await pageB.goto(`http://localhost:${PORT}/viewer.html?v=20261027c&content=` +
  encodeURIComponent('/converted/' + importResult.key + '/lod-meta.json'),
  { waitUntil: 'load', timeout: 60000 });
await pageB.waitForTimeout(3000);

// ── SW 接管诊断（pageB）──
const swDiag = await pageB.evaluate(async (key) => {
  const regs = await navigator.serviceWorker.getRegistrations();
  const r = await fetch('/converted/' + key + '/lod-meta.json');
  const body = await r.text();
  // 直读 IDB（页面上下文）——区分「数据消失」vs「SW 读失败」
  const idbRead = await new Promise((res) => {
    const o = indexedDB.open('web3d_convert', 2);
    o.onsuccess = () => {
      const db = o.result;
      try {
        const tx = db.transaction('conv', 'readonly');
        const rq = tx.objectStore('conv').get(key + '/lod-meta.json');
        rq.onsuccess = () => res({ hit: !!rq.result, bytes: rq.result ? rq.result.byteLength : 0, ver: db.version });
        rq.onerror = () => res({ err: 'read-err' });
      } catch (e) { res({ err: e.message }); }
    };
    o.onerror = () => res({ err: 'open-err' });
  });
  const keySample = await new Promise((res) => {
    const o = indexedDB.open('web3d_convert', 2);
    o.onsuccess = () => {
      const db = o.result;
      const tx = db.transaction('conv', 'readonly');
      const cur = tx.objectStore('conv').openKeyCursor();
      const ks = [];
      cur.onsuccess = () => { const c = cur.result; if (!c || ks.length >= 4) return res(ks); ks.push(String(c.key).slice(0, 50)); c.continue(); };
    };
  });
  return {
    controller: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null,
    regs: regs.map(x => ({ scope: x.scope, script: (x.active || x.installing || x.waiting || {}).scriptURL })),
    pageFetch: { status: r.status, bytes: body.length, head: body.slice(0, 50) },
    idbRead, keySample,
  };
}, importResult.key);
console.log('[sw-diag] ' + JSON.stringify(swDiag, null, 1));
await pageB.waitForTimeout(22000);

const live = await pageB.evaluate(() => ({
  live: window.__wbLiveSplats,
  diag: (window.__wbDiag && (() => { try { return window.__wbDiag(); } catch (e) { return null; } })()) || null,
})).catch(e => ({ evalErr: e.message }));
console.log('[viewer] ' + JSON.stringify(live));
console.log('[viewer] /converted/ 4xx 请求数=' + failed404.length +
  (failed404.length ? '\n  ' + failed404.slice(0, 8).join('\n  ') : ''));
console.log('[viewer] 控制台关键行:');
consoleB.filter(l => /error|404|lod|octree|gsplat|fail/i.test(l)).slice(0, 15)
  .forEach(l => console.log('   ' + l.slice(0, 200)));
await pageB.screenshot({ path: 'tests/_out_capture_lod.png' });

const pass = live && live.live > 0;
console.log('\n=== 中段结论: ' + (pass ? '✅ PASS' : '❌ FAIL') +
  '（LOD链路=' + (live && live.live > 0 ? 'OK ' + live.live : 'FAIL') + '） ===');

// ── 段 C（改）：原生 SOG 松散集抓取路径（2026-10-27 重构后：grab 不再打包 .sog）──
//   解包 民宿.sog 条目 → 当作 SuperSplat 抓取产物喂 importRawFiles → 开 /converted/<key>/meta.json（SogParser）
const zlib = await import('node:zlib');
function extractSog(absPath) {
  const fd = fs.readFileSync(absPath);
  const u8 = new Uint8Array(fd.buffer, fd.byteOffset, fd.byteLength);
  const dv = new DataView(fd.buffer, fd.byteOffset, fd.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0; i--) if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) { eocd = i; break; }
  const count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
  const cd = u8.subarray(cdOff, cdOff + cdSize);
  const cdv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries = [];
  let p = 0;
  for (let n = 0; p + 46 <= cd.length && n < count; n++) {
    if (!(cd[p] === 0x50 && cd[p + 1] === 0x4b && cd[p + 2] === 0x01 && cd[p + 3] === 0x02)) break;
    const method = cdv.getUint16(p + 10, true), usize = cdv.getUint32(p + 24, true), csize = cdv.getUint32(p + 20, true);
    const nl = cdv.getUint16(p + 28, true), el = cdv.getUint16(p + 30, true), cl = cdv.getUint16(p + 32, true);
    let name = ''; for (let j = 0; j < nl; j++) name += String.fromCharCode(cd[p + 46 + j]);
    const lho = cdv.getUint32(p + 42, true);
    entries.push({ name, method, usize, csize, lho });
    p += 46 + nl + el + cl;
  }
  function readEnt(e) {
    if (/\/$/.test(e.name)) return null;            // 目录跳过
    const lfh = u8.subarray(e.lho, e.lho + 30); const lfv = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
    const lnl = lfv.getUint16(26, true), lel = lfv.getUint16(28, true);
    const ds = e.lho + 30 + lnl + lel;
    let buf = u8.subarray(ds, ds + (e.method === 0 ? e.usize : e.csize));
    if (e.method !== 0) buf = new Uint8Array(zlib.inflateRawSync(Buffer.from(buf)));
    return { name: e.name, data: buf };
  }
  const metaEnt = entries.find(e => e.name === 'meta.json');
  const others = entries.filter(e => e.name !== 'meta.json').map(readEnt).filter(Boolean);
  const out = (metaEnt ? [readEnt(metaEnt)] : []).concat(others);
  console.log('[raw-fixture] ' + out.length + ' 文件：' + out.map(f => f.name).join(', '));
  return out;
}
const rawFiles = extractSog('models/民宿.sog');

const pageC = await context.newPage();
const consoleC = [];
const failedC = [];
pageC.on('console', m => consoleC.push('[' + m.type() + '] ' + m.text()));
pageC.on('response', async r => { if (r.status() >= 400 && r.url().includes('/converted/')) failedC.push(r.status() + ' ' + r.url()); });
await pageC.goto(`http://localhost:${PORT}/create.html`, { waitUntil: 'load', timeout: 60000 });
await pageC.waitForTimeout(2500);
const rawKey = await pageC.evaluate(async (files) => {
  if (!window.__wbLodImport || !window.__wbLodImport.importRawFiles) throw new Error('importRawFiles 未加载');
  return await window.__wbLodImport.importRawFiles(files, '民宿-原生集', function () {});
}, rawFiles.map(f => ({ name: f.name, data: Array.from(f.data) })));
console.log('[raw-import] key=' + rawKey);
await pageC.goto(`http://localhost:${PORT}/viewer.html?v=20261027c&content=` +
  encodeURIComponent('/converted/' + rawKey + '/meta.json'), { waitUntil: 'load', timeout: 60000 });
await pageC.waitForTimeout(30000);
const rawLive = await pageC.evaluate(() => ({ live: window.__wbLiveSplats })).catch(e => ({ evalErr: e.message }));
console.log('[raw-sog] ' + JSON.stringify(rawLive) + '  /converted/ 4xx=' + failedC.length +
  (failedC.length ? '\n  ' + failedC.slice(0, 6).join('\n  ') : ''));
consoleC.filter(l => /error|404|sogfix|gsplat.*fail/i.test(l)).slice(0, 8).forEach(l => console.log('   ' + l.slice(0, 200)));
await pageC.evaluate((k) => window.__wbLodImport.remove(k)).catch(() => {});
await pageC.screenshot({ path: 'tests/_out_raw_sog.png' });

// ── 段 D（保真）：知天下 .sog 直链 /__local__/ 链路（未改，回归）──
fs.copyFileSync('models/民宿.sog', path.join(WWW, '_rawfix.sog'));
const pageD = await context.newPage();
const consoleD = [];
const failedD = [];
pageD.on('console', m => consoleD.push('[' + m.type() + '] ' + m.text()));
pageD.on('response', async r => { if (r.status() >= 400 && r.url().includes('/__local__/')) failedD.push(r.status() + ' ' + r.url()); });
await pageD.goto(`http://localhost:${PORT}/create.html`, { waitUntil: 'load', timeout: 60000 });
await pageD.waitForTimeout(2000);
const savedD = await pageD.evaluate(async () => {
  const r = await fetch('/_rawfix.sog');
  if (!r.ok) return { ok: false, error: 'fetch ' + r.status };
  const blob = await r.blob();
  await window.LocalModels.save({ id: 'rawfix-test', name: '民宿', format: 'sog', ext: 'sog', blob });
  return { ok: true, size: blob.size };
});
console.log('[local-save] ' + JSON.stringify(savedD));
let localLive = null;
if (savedD.ok) {
  await pageD.goto(`http://localhost:${PORT}/viewer.html?v=20261027c&content=` +
    encodeURIComponent('/__local__/rawfix-test.sog') + '&fmt=sog&webgl=1&noanim=1&local=1&wbfast=1', { waitUntil: 'load', timeout: 60000 });
  await pageD.waitForTimeout(30000);
  localLive = await pageD.evaluate(() => ({ live: window.__wbLiveSplats })).catch(e => ({ evalErr: e.message }));
  console.log('[local-sog] ' + JSON.stringify(localLive) + '  /__local__/ 4xx=' + failedD.length);
  await pageD.evaluate(() => window.LocalModels.remove('rawfix-test')).catch(() => {});
}
try { fs.unlinkSync(path.join(WWW, '_rawfix.sog')); } catch (e) {}

const finalPass = live && live.live > 0 && rawLive && rawLive.live > 0 && (!localLive || localLive.live > 0);
console.log('\n=== 结论: ' + (finalPass ? '✅ PASS' : '❌ FAIL') +
  '（LOD链路=' + (live && live.live > 0 ? 'OK ' + live.live : 'FAIL') +
  '；原生SOG松散集=' + (rawLive && rawLive.live > 0 ? 'OK ' + rawLive.live : (rawLive ? 'FAIL' : '未测')) +
  '；本地SOG直链=' + (localLive ? (localLive.live > 0 ? 'OK ' + localLive.live : 'FAIL') : '未测') + '） ===');
await browser.close(); server.close();
process.exit(finalPass ? 0 : 2);

