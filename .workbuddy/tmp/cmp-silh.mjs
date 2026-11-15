/**
 * 对比「首次加载 vs 二次加载（剪影缓存命中）」的 L2 剪影观感差异。
 * 用户反馈：第一次看着很不错，第二次重新加载效果变了、骨架像「虚假的」。
 * 用法：BASE_URL=http://localhost:5178 MODEL=西红柿首富 node ../../.workbuddy/tmp/cmp-silh.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5178';
const MODEL = process.env.MODEL || '西红柿首富';

const b = await pw.chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
p.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 120)); });

await p.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });

// 清剪影缓存 → 保证首次为 miss
await p.evaluate(() => new Promise((res) => {
  const r = indexedDB.deleteDatabase('wb-sil-cache');
  r.onsuccess = r.onerror = r.onblocked = () => res(null);
}));
await p.reload({ waitUntil: 'domcontentloaded' });

/** 等加载**完全结束**（L4 done）后采样：此时取景必定已完成，两次对比才公平。 */
const shootAtDone = async (tag) => {
  // ⚠ waitForFunction 签名是 (fn, arg, options)：timeout 必须放第三参，否则被当成 arg 传给页面
  await p.waitForFunction(() => window.__wbRamp?.done === true, null, { timeout: 300_000 });
  await p.waitForTimeout(2500);   // 终态稳定（骨架退场 + 泼溅接管完成）
  await p.locator('canvas').first().screenshot({ path: `test-artifacts/cmp-${tag}.png` });
  const dbg = await p.evaluate(() => {
    const txt = document.body.innerText;
    const m = txt.match(/骨架自动取景[^\n]*/) || txt.match(/已采用模型包头参数[^\n]*/);
    return {
      sil: window.__silDebug,
      silMs: window.__silMs,
      rampN: window.__wbRamp?.n ?? null,
      cam: window.__wbCamObj
        ? [window.__wbCamObj.position.x, window.__wbCamObj.position.y, window.__wbCamObj.position.z].map((v) => +v.toFixed(3))
        : null,
      fitFrom: /已采用模型包头参数/.test(txt) ? '库机位' : (/骨架自动取景/.test(txt) ? '自动取景' : '未知'),
      fitLine: m ? m[0].slice(0, 90) : '(页面无取景日志)',
    };
  });
  console.log(`── ${tag}（终态）──  __silMs=${Math.round(dbg.silMs)}ms  取景=${dbg.fitFrom}`);
  console.log('   相机位置 =', JSON.stringify(dbg.cam));
  console.log('   取景日志 =', dbg.fitLine);
  console.log('   终态点数 =', dbg.rampN);
  return dbg;
};

console.log('① 首次加载（缓存 miss）');
await p.getByText(MODEL).first().click();
const first = await shootAtDone('first');

console.log('② reload → 二次加载（缓存 hit）');
await p.reload({ waitUntil: 'domcontentloaded' });
await p.getByText(MODEL).first().click();
const second = await shootAtDone('second');

console.log('\n════ 对比（终态）════');
for (const [k, v] of [['首次', first], ['二次', second]]) {
  console.log(`${k}  n=${v.sil?.n} hit=${v.sil?.hit} 取景=${v.fitFrom} cam=${JSON.stringify(v.cam)} 终态=${v.rampN}`);
}
console.log('剪影点数一致:', first.sil?.n === second.sil?.n ? '✓' : '✗');
console.log('取景来源一致:', first.fitFrom === second.fitFrom ? '✓' : '✗');
console.log('★ 相机位置一致:', JSON.stringify(first.cam) === JSON.stringify(second.cam) ? '✓ 一致（取景无问题）' : '✗ 不一致 ← 观感差异来源');
await b.close();
