import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
const models = [];
page.on('response', async r => {
  const u = r.url();
  if (/models/i.test(u) && u.includes('api') && !u.includes('static-models')) {
    try {
      const j = await r.json();
      const arr = j?.data?.items || j?.data || j?.items || [];
      if (Array.isArray(arr) && arr.length) {
        for (const m of arr) {
          const url = m.streamUrl || m.stream_url || m.modelUrl || '';
          models.push({ name: m.name, url });
        }
      }
    } catch {}
  }
});
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(6000);
const seen = new Set();
console.log('=== showcase models (name || url) ===');
for (const m of models) {
  const key = m.name + m.url;
  if (seen.has(key)) continue; seen.add(key);
  console.log(`${m.name} || ${m.url}`);
}
await b.close();
console.log('DONE count=', models.length);
