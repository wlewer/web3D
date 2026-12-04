import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const cards = await p.locator('.showcase-card').all();
for (const c of cards) console.log((await c.innerText()).replace(/\s+/g, ' ').slice(0, 70));
await b.close();
