/**
 * 复现「第二次加载出现稀疏框架轮廓 / 正方体网格」。
 *
 * ★ 必须模拟用户的真实路径：**先加载模型 A 让相机停在 A 的机位，再点回目标模型**
 *   （而不是 reload —— reload 会把相机重置到默认机位，恰好掩盖问题）。
 *   机理：缓存命中使剪影 400ms 上屏，而「骨架自动取景」发生在剪影上屏**之后**
 *   （用户日志：0.87s 缓存命中 → 1.00s 骨架自动取景）⇒ 定标时相机仍是 A 的机位
 *   ⇒ 投影区极小 ⇒ 逐格上限极小 ⇒ 若用 Math.min 写回则永久钉死。
 *
 * 用法：BASE_URL=http://localhost:5181 MODEL="其域-沙发" OTHER="房间" node ../../.workbuddy/tmp/repro-framework.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5181';
const MODEL = process.env.MODEL || '其域-沙发';
const OTHER = process.env.OTHER || '房间';

const b = await pw.chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
p.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 120)); });

await p.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await p.evaluate(() => new Promise((res) => {
  const r = indexedDB.deleteDatabase('wb-sil-cache');
  r.onsuccess = r.onerror = r.onblocked = () => res(null);
}));
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1200);

// ① 首次加载目标模型（cache miss）→ 写入缓存
console.log(`① 首次加载「${MODEL}」（miss，写缓存）…`);
await p.getByText(MODEL).first().click();
await p.waitForFunction(() => window.__silDebug?.hit === false && window.__silMs != null, null, { timeout: 200_000 });
console.log('   剪影上屏：', JSON.stringify(await p.evaluate(() => window.__silDebug)));
await p.waitForTimeout(4000);   // 让它跑一会儿（保证缓存已落盘）

// ② 切到另一个模型，把相机挪到它的机位
console.log(`② 切到「${OTHER}」把相机挪走…`);
await p.getByText(OTHER).first().click();
await p.waitForFunction(() => window.__silMs != null, null, { timeout: 200_000 }).catch(() => {});
await p.waitForTimeout(2500);
const camOther = await p.evaluate(() => (window.__wbCamObj
  ? [+window.__wbCamObj.position.x.toFixed(2), +window.__wbCamObj.position.y.toFixed(2), +window.__wbCamObj.position.z.toFixed(2)] : null));
console.log('   相机已移到', JSON.stringify(camOther));

// ③ 点回目标模型（cache hit + 相机从 OTHER 机位飞来）→ 高频采样
console.log(`③ 点回「${MODEL}」（cache hit + 相机从上一机位飞来）→ 采样中…`);
await p.getByText(MODEL).first().click();
const samples = [];
for (let i = 0; i < 10; i += 1) {
  await p.waitForTimeout(250);
  const s = await p.evaluate(() => ({
    t: Math.round(performance.now()),
    silHit: window.__silDebug?.hit ?? null,
    silN: window.__silDebug?.n ?? null,
    cap: window.__wbCap ?? null,
    cam: window.__wbCamObj
      ? [+window.__wbCamObj.position.x.toFixed(2), +window.__wbCamObj.position.y.toFixed(2), +window.__wbCamObj.position.z.toFixed(2)] : null,
  }));
  samples.push(s);
  if (i >= 2) break;   // 前 3 帧足够看"定标瞬间"
}
// 落定后再取终值
await p.waitForTimeout(3000);
const settled = await p.evaluate(() => ({ cap: window.__wbCap ?? null, cov: window.__wbCov ?? null }));

console.log('\n──── 定标瞬间的逐帧（每 250ms）────');
console.log('  t(ms)   cap.cellCap  cap.filmCap  cap.effective  cap.revealed  cam');
samples.forEach((s) => {
  const c = s.cap || {};
  console.log(`  ${String(s.t % 100000).padStart(6)}  ${String(c.cellCap ?? '-').padStart(11)}  ${String(c.filmCap ?? '-').padStart(11)}  ${String(c.effective ?? '-').padStart(13)}  ${String(c.revealed ?? '-').padStart(12)}  ${JSON.stringify(s.cam)}`);
});
console.log('\n──── 取景落定后 ────');
console.log('  __wbCap =', JSON.stringify(settled.cap));
console.log('  __wbCov =', JSON.stringify(settled.cov));

await p.locator('canvas').first().screenshot({ path: 'test-artifacts/repro-final.png' });
await p.waitForTimeout(2500);
await p.locator('canvas').first().screenshot({ path: 'test-artifacts/repro-late.png' });
console.log('\n截图：test-artifacts/repro-final.png / repro-late.png');
await b.close();
