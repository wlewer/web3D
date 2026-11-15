import fs from 'node:fs';
import { chromium } from 'playwright';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/overlay-ui';
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1660, height: 960 }, deviceScaleFactor: 2 });
const errs = [];
p.on('pageerror', e => errs.push('[pageerror] ' + e.message.slice(0,200)));
await p.goto('http://localhost:5173/src/overlay/harness.html', { waitUntil: 'networkidle', timeout: 90000 });
await p.waitForSelector('.ov-card', { timeout: 30000 });
await p.waitForTimeout(1200);
// ★ 只看"文字在不在"是不够的：令牌没加载时文字照样在、卡壳全丢（实测踩过）。
//   这里直接查**外壳计算样式**，把"无底无描边"这类静默降级钉住。
const shells = await p.evaluate(() => Array.from(document.querySelectorAll('.ov-card')).map(n => {
  const cs = getComputedStyle(n); const r = n.getBoundingClientRect();
  return {
    t: (n.querySelector('.ov-card__title') || n).textContent?.trim().slice(0, 12) || '',
    bg: cs.backgroundImage !== 'none',
    border: parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none',
    radius: parseFloat(cs.borderTopLeftRadius) > 0,
    w: Math.round(r.width), h: Math.round(r.height),
  };
}));
console.log(JSON.stringify(shells, null, 1));
const noChrome = shells.filter(s => !s.bg || !s.border || !s.radius);
console.log(`卡片数=${shells.length}  外壳残缺=${noChrome.length}`);
if (errs.length) console.log('页面错误:', errs.slice(0,4).join(' | '));
await p.screenshot({ path: `${OUT}/4-harness.png` });
await p.locator('#stage').screenshot({ path: `${OUT}/5-harness-stage.png` }).catch(()=>{});
await b.close();
process.exit(noChrome.length ? 1 : 0);
