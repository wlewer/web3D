import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const b = await pw.chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1100, height: 900 } });
await p.goto('http://localhost:5173/test/spark-lod-demo', { waitUntil: 'domcontentloaded' });
await p.getByText('小猫 47M').first().click();
await p.waitForTimeout(36000);

const out = await p.evaluate(() => {
  const txt = document.body.innerText;
  const lines = txt.split('\n');
  return { head: lines.slice(48, 82).map((l, i) => `${i + 49}| ${l}`), ramp: window.__wbRamp ?? null, sil: window.__silDebug ?? null };
});
console.log('════ innerText 第 49~82 行（HUD 区域）════');
out.head.forEach((l) => console.log(l));
console.log('════ __wbRamp ════');
console.log(JSON.stringify(out.ramp));
console.log('════ __silDebug ════');
console.log(JSON.stringify(out.sil));
await b.close();
