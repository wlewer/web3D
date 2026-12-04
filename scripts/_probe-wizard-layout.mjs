import { chromium } from 'playwright';

const sizes = [[1500, 950], [1366, 768], [1280, 720]];
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

for (const [w, h] of sizes) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  const ins = p.locator('input:not([type=hidden])');
  if (await ins.count() >= 2) { await ins.nth(0).fill('admin'); await ins.nth(1).fill('Admin123456'); await p.keyboard.press('Enter'); await p.waitForTimeout(3000); }
  await p.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2600);
  await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
  await p.waitForTimeout(1000);
  const footer = p.locator('.ant-modal-footer');
  const go = footer.getByRole('button', { name: /继续下一步|跳过上传/ }).first();
  if (await go.count()) { await go.click({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(1200); }
  for (let i = 0; i < 6; i += 1) {
    if (await p.locator('.ant-steps-item-active:has-text("预览")').count()) break;
    const nx = p.getByRole('button', { name: '保存并下一个' }).first();
    if (!(await nx.count())) break;
    await nx.click({ timeout: 4000 }).catch(() => {});
    await p.waitForTimeout(900);
  }
  await p.waitForTimeout(1200);
  // 拦截保存（如果后续误点）
  const boxes = await p.evaluate(() => {
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) }; };
    const modal = document.querySelector('.ant-modal-content');
    const body = document.querySelector('.ant-modal-body');
    const wrap = document.querySelector('.ant-modal-wrap');
    // 队列：包含“队列”文字的底部横排
    let queue = null;
    const spans = [...document.querySelectorAll('span')];
    const qs = spans.find((s) => (s.textContent || '').trim().startsWith('队列'));
    if (qs) queue = qs.closest('div[style*="overflow-x"]') || qs.parentElement;
    const iframe = document.querySelector('iframe[title="预览"]');
    const foot = document.querySelector('.ant-modal-footer');
    const canvasWrap = iframe ? iframe.parentElement : null;
    return {
      vw: innerWidth, vh: innerHeight,
      modal: rect(modal), body: rect(body), wrap: rect(wrap),
      queue: rect(queue), iframe: rect(iframe), footer: rect(foot),
      canvasPad: canvasWrap ? getComputedStyle(canvasWrap).padding : null,
      footerText: foot ? (foot.innerText || '').replace(/\s+/g, ' ') : null,
      docScroll: { sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight },
    };
  });
  console.log(`--- ${w}x${h} ---`);
  console.log(JSON.stringify(boxes));
  const q = boxes.queue, m = boxes.modal, ft = boxes.footer;
  console.log('footerVisible=', !!(ft && ft.h > 20 && ft.bottom <= m.bottom), '| footerH=', ft?.h,
    '| queueInsideModal=', !!(q && m && q.bottom <= m.bottom - 8),
    '| queueBelowIframe=', boxes.iframe ? q.y >= boxes.iframe.bottom : null,
    '| canvasPad=', boxes.canvasPad, '| footerText=', boxes.footerText);
  await p.screenshot({ path: `scripts/_ui-wizard-${w}x${h}.png` });
  console.log('pageerrors=', errs.slice(0, 2));
  await ctx.close();
}
await b.close();
