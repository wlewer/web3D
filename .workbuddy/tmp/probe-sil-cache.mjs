/**
 * 复现「第二次加载出现立方体线框」并直读 IndexedDB 剪影缓存条目。
 * 用法：BASE_URL=http://localhost:5181 MODEL="其域 沙发" node ../../.workbuddy/tmp/probe-sil-cache.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5181';
const MODEL = process.env.MODEL || '其域 沙发';

/** 直读剪影缓存：返回条目元信息 + 反量化后的实际 bbox */
const readCache = () => async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('wb-sil-cache', 2);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = db.transaction('sil', 'readonly');
  const store = tx.objectStore('sil');
  const keys = await new Promise((res) => { const r = store.getAllKeys(); r.onsuccess = () => res(r.result || []); });
  const out = [];
  for (const k of keys) {
    const e = await new Promise((res) => { const r = store.get(k); r.onsuccess = () => res(r.result); });
    if (!e) continue;
    // 反量化后实际坐标范围（抽样每 n/2000 个点算）
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const step = Math.max(1, Math.floor(e.n / 2000));
    for (let i = 0; i < e.n; i += step) {
      const X = e.mn[0] + (e.pos[i * 3] / 65535) * (e.mx[0] - e.mn[0]);
      const Y = e.mn[1] + (e.pos[i * 3 + 1] / 65535) * (e.mx[1] - e.mn[1]);
      const Z = e.mn[2] + (e.pos[i * 3 + 2] / 65535) * (e.mx[2] - e.mn[2]);
      if (X < x0) x0 = X; if (X > x1) x1 = X;
      if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
      if (Z < z0) z0 = Z; if (Z > z1) z1 = Z;
    }
    out.push({
      key: String(k), n: e.n, hasEdge: !!e.edge, hasIdx: !!e.idx,
      mn: e.mn.map((v) => +v.toFixed(2)), mx: e.mx.map((v) => +v.toFixed(2)),
      actual: [[x0, y0, z0].map((v) => +v.toFixed(2)), [x1, y1, z1].map((v) => +v.toFixed(2))],
      sizeAB: 0,
    });
  }
  return out;
};

const b = await pw.chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
p.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 140)); });

await p.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1500);

// dump 可用模型名（前 30 条）
const names = await p.evaluate(() => {
  const out = [];
  document.querySelectorAll('*').forEach((el) => {
    if (el.children.length === 0) {
      const t = (el.textContent || '').trim();
      if (t && t.length < 24 && /沙发|伊娃|茶馆|混元|郴州|房间|首富|小猫|蝴蝶/.test(t)) out.push(t);
    }
  });
  return [...new Set(out)].slice(0, 30);
});
console.log('页面可点模型名候选：', JSON.stringify(names));

const openCache = readCache();

/** 首次/二次加载：从 __silMs 出现起高频截帧（抓剪影期）+ 落定后再截终态 */
const run = async (tag) => {
  await p.getByText(MODEL).first().click();
  // 等剪影上屏
  await p.waitForFunction(() => window.__silMs != null, null, { timeout: 180_000 });
  const shots = [];
  for (let i = 0; i < 5; i += 1) {
    await p.waitForTimeout(300);
    const f = `test-artifacts/sil-${tag}-${i}.png`;
    await p.locator('canvas').first().screenshot({ path: f });
    shots.push(f);
  }
  const dbg = await p.evaluate(() => ({
    sil: window.__silDebug, silMs: Math.round(window.__silMs),
    fillSlots: window.__wbFillSlots ?? null,
    cam: window.__wbCamObj
      ? [window.__wbCamObj.position.x, window.__wbCamObj.position.y, window.__wbCamObj.position.z].map((v) => +v.toFixed(2))
      : null,
    fit: (() => { const t = document.body.innerText; return /已采用模型包头参数/.test(t) ? '库机位' : /骨架自动取景/.test(t) ? '自动取景' : '未知'; })(),
  }));
  const cache = await p.evaluate(openCache);
  console.log(`\n════ ${tag} ════`);
  console.log('  剪影：', JSON.stringify(dbg.sil));
  console.log('  取景：', dbg.fit, 'cam =', JSON.stringify(dbg.cam), ' silMs =', dbg.silMs);
  console.log('  ★ 骨架槽位补全：', JSON.stringify(dbg.fillSlots));
  console.log('  缓存条目：');
  cache.forEach((c) => console.log('   ', JSON.stringify(c)));
  return { dbg, cache };
};

// 清缓存 → 首次 miss
await p.evaluate(() => new Promise((res) => {
  const r = indexedDB.deleteDatabase('wb-sil-cache');
  r.onsuccess = r.onerror = r.onblocked = () => res(null);
}));
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1200);

const first = await run('first');
await p.waitForFunction(() => window.__wbRamp?.done === true, null, { timeout: 300_000 }).catch(() => {});
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1200);
const second = await run('second');

console.log('\n════ 对比 ════');
console.log('首次  剪影 n =', first.dbg.sil?.n, ' hit =', first.dbg.sil?.hit, ' cam =', JSON.stringify(first.dbg.cam));
console.log('二次  剪影 n =', second.dbg.sil?.n, ' hit =', second.dbg.sil?.hit, ' cam =', JSON.stringify(second.dbg.cam));
await b.close();
