// 色调对照：我方默认(L4调色+后处理) vs 我方关闭(m33/m34 off) vs 官方 viewer，同模型同视口
import { chromium } from 'playwright';

const MODEL = '/static-models/converted/%E7%BA%A2%E5%86%9B%E9%9D%A9%E5%91%BD%E7%BA%AA%E5%BF%B5%E7%A2%91/meta.json';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function shot(name, url, kind) {
  const p = await (await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })).newPage();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  if (kind === 'ours') {
    let st = null;
    for (let i = 0; i < 400; i++) {
      await p.waitForTimeout(300);
      st = await p.evaluate(() => {
        const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
        return sk ? { count: sk.count, phase: sk.phase, frame: sk.contentFrame } : null;
      }).catch(() => null);
      if (st && st.count > 0 && st.frame && st.phase === 'L4') break;
    }
    const look = await p.evaluate(() => window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null).catch(() => null);
    const fx = await p.evaluate(() => window.__wbPostFx && window.__wbPostFx.state ? window.__wbPostFx.state() : null).catch(() => null);
    const filter = await p.evaluate(() => {
      const c = document.getElementById('application-canvas');
      return c ? (c.style.filter || getComputedStyle(c).filter) : null;
    }).catch(() => null);
    console.log(name, 'STATE', JSON.stringify(st), 'LOOK', JSON.stringify(look), 'FX', JSON.stringify(fx && { active: fx.active, vig: fx.now && fx.now.vig, sharp: fx.now && fx.now.sharpness }), 'FILTER', filter);
    await p.waitForTimeout(3000);
  } else {
    await p.waitForTimeout(22000);
  }
  await p.screenshot({ path: 'scripts/_tone-' + name + '.png' });
  await p.close();
}

await shot('ours-default', 'http://localhost:5173/app/supersplat-viewer26/index.html?content=' + MODEL, 'ours');
await shot('ours-off', 'http://localhost:5173/app/supersplat-viewer26/index.html?content=' + MODEL + '&wblook=0&wbpostfx=0', 'ours');
await shot('official', 'http://localhost:5173/app/supersplat-viewer-official/index.html?content=' + MODEL, 'official');
await b.close();
