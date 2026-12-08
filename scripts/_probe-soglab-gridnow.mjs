import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
for (const vp of [{width:1440,height:860},{width:1920,height:1080}]) {
  const p = await (await b.newContext({ viewport: vp })).newPage();
  await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
  await p.waitForTimeout(7000);
  await p.screenshot({ path:`scripts/_ui-soglab-grid-${vp.width}.png` });
  const info = await p.evaluate(() => {
    const g = document.querySelector('.sg-grid-webp');
    const cs = g ? getComputedStyle(g) : null;
    return { cols: cs && cs.gridTemplateColumns, gap: cs && cs.gap, w: g && Math.round(g.getBoundingClientRect().width), overflowX: document.documentElement.scrollWidth - window.innerWidth, navH: document.querySelector('.app-header,header')?.getBoundingClientRect().height };
  });
  console.log(vp.width, JSON.stringify(info));
  await p.close();
}
await b.close();
