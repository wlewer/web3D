import { chromium } from 'playwright';
const ID = '7eb558ed-99d6-4df4-9944-99b236070ed2';
const snap = await (await fetch(`http://localhost:8000/api/v1/models/${ID}/snapshot`)).json();
const real = snap.thumbnail_url || '';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.route('**/api/v1/models/public**', async (route) => {
  const resp = await route.fetch(); const json = await resp.json();
  for (const it of (json.items || json.data || [])) if (it.id === ID) it.thumbnail_url = '/app/covers/__stale_poster__.jpg';
  await route.fulfill({ response: resp, json });
});
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('大橘猫')) { card = c; break; }
await card.click();
const seen = new Set();
for (let i = 0; i < 60; i++) {
  await p.waitForTimeout(120);
  const srcs = await p.evaluate(() => [...document.querySelectorAll('.sg-modal-poster-img')].map((e) => e.getAttribute('src')));
  for (const s of srcs) if (s) seen.add(s);
  if ([...seen].some((s) => s.includes('7eb558ed_thumb'))) break;
}
const arr = [...seen];
console.log(JSON.stringify({ real, seen: arr, staleSeen: arr.filter((s) => s.includes('__stale_poster__')), realSeen: arr.filter((s) => s.includes('7eb558ed_thumb')) }));
await b.close();
