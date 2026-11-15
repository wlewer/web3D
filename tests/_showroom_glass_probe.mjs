/**
 * 展厅/预览：两侧面板「半透明玻璃 + 悬浮」、画布全幅撑满（2026-11-13 用户定稿）
 *   G1 画布宽度 = 内容区宽度（全幅），左侧面板悬浮在画布之上
 *   G2 左面板：position=absolute、背景半透明（alpha<1）、有 backdrop blur
 *   G3 右面板：同上
 *   G4 面板在画布之上（z-index 更高，且面板矩形落在画布矩形内）
 *   G5 收缩钮仍可用（收起后面板不可见、再点展开）
 *   G6 桌面无横向溢出
 *   G7 手机：画布仍满屏、面板默认收起、无横向溢出
 * 只读：仅打开已发布真实场景，不改任何数据。
 */
import { chromium, devices } from 'playwright';

const WEB = 'http://localhost:5173';
const SCENE = process.env.SCENE || '68768f84-e1f7-40a1-9764-88d5bfc7a711';
const EXTRA = process.env.EXTRA || '';   // 例如 '&preview=1' 验证预览页同一套布局
let pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const errs = [];

async function snapshot(ctx, tag) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(tag + ' ' + String(e).slice(0, 160)));
  await p.goto(`${WEB}/showroom?scene=${SCENE}${EXTRA}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => !!document.querySelector('.sr-stage canvas'));
    if (ok) break;
    await p.waitForTimeout(500);
  }
  // 等底模真的出来再截图（否则看到的是黑底，无法判断"透明灰"效果）
  for (let i = 0; i < 20; i++) {
    const done = await p.evaluate(() => {
      const cv = document.querySelector('.sr-stage canvas');
      return !!cv && cv.width > 0 && !document.querySelector('.sr-loading, .sr-stage__loading');
    });
    if (done) break;
    await p.waitForTimeout(800);
  }
  await p.waitForTimeout(5000);
  const m = await p.evaluate(() => {
    const body = document.querySelector('.sr-body')?.getBoundingClientRect();
    const stage = document.querySelector('.sr-stage')?.getBoundingClientRect();
    const canvas = document.querySelector('.sr-stage canvas')?.getBoundingClientRect();
    const left = document.querySelector('.sr-left');
    const right = document.querySelector('.sr-right');
    const cs = (el) => (el ? getComputedStyle(el) : null);
    const parseAlpha = (c) => {
      const m2 = /rgba?\(([^)]+)\)/.exec(c || '');
      if (!m2) return 1;
      const parts = m2[1].split(',').map((x) => parseFloat(x));
      return parts.length >= 4 ? parts[3] : 1;
    };
    return {
      body: body && { x: Math.round(body.x), w: Math.round(body.width) },
      stage: stage && { x: Math.round(stage.x), w: Math.round(stage.width) },
      canvas: canvas && { x: Math.round(canvas.x), w: Math.round(canvas.width) },
      left: left && {
        pos: cs(left).position, alpha: parseAlpha(cs(left).backgroundColor), blur: cs(left).backdropFilter,
        z: cs(left).zIndex, rect: (() => { const r = left.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), y: Math.round(r.y), h: Math.round(r.height) }; })(),
      },
      right: right && {
        pos: cs(right).position, alpha: parseAlpha(cs(right).backgroundColor), blur: cs(right).backdropFilter,
        z: cs(right).zIndex, rect: (() => { const r = right.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; })(),
      },
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await p.screenshot({ path: `tests/out/spatial/showroom-glass-${tag}.png` }).catch(() => {});
  return { p, m };
}

try {
  // ── 桌面 ──
  const dctx = await b.newContext({ viewport: { width: 1440, height: 880 } });
  const { p, m } = await snapshot(dctx, 'desktop');
  A('G1 画布全幅撑满（canvas 宽 = 内容区宽）',
    !!m.canvas && !!m.body && Math.abs(m.canvas.w - m.body.w) <= 2 && Math.abs(m.canvas.x - m.body.x) <= 2,
    `canvas=${JSON.stringify(m.canvas)} body=${JSON.stringify(m.body)}`);
  A('G2 左面板悬浮 + 半透明 + 磨砂', !!m.left && m.left.pos === 'absolute' && m.left.alpha < 1 && /blur/.test(m.left.blur || ''),
    `pos=${m.left?.pos} alpha=${m.left?.alpha} blur=${m.left?.blur}`);
  A('G3 右面板悬浮 + 半透明 + 磨砂', !!m.right && m.right.pos === 'absolute' && m.right.alpha < 1 && /blur/.test(m.right.blur || ''),
    `pos=${m.right?.pos} alpha=${m.right?.alpha} blur=${m.right?.blur}`);
  A('G4 面板叠在画布之上（在画布矩形内且层级更高）',
    !!m.canvas && !!m.left && !!m.right && Number(m.left.z) > 0 && Number(m.right.z) > 0
    && m.left.rect.x >= m.canvas.x - 2 && m.right.rect.x + m.right.rect.w <= m.canvas.x + m.canvas.w + 2,
    `z=${m.left?.z}/${m.right?.z} left=${JSON.stringify(m.left?.rect)} right=${JSON.stringify(m.right?.rect)}`);

  // G5 收缩钮：收起 → 不可见；展开 → 回来
  await p.locator('.sr-collapse--left').click();
  await p.waitForTimeout(500);
  const collapsed = await p.evaluate(() => {
    const l = document.querySelector('.sr-left');
    const cs = getComputedStyle(l);
    return { opacity: Number(cs.opacity), transform: cs.transform, pe: cs.pointerEvents };
  });
  await p.locator('.sr-collapse--left').click();
  await p.waitForTimeout(500);
  const reopened = await p.evaluate(() => Number(getComputedStyle(document.querySelector('.sr-left')).opacity));
  A('G5 收缩钮仍可用（收起透明+不可点、再点恢复）',
    collapsed.opacity < 0.2 && collapsed.pe === 'none' && reopened > 0.9,
    `collapsed=${JSON.stringify(collapsed)} reopened=${reopened}`);
  A('G6 桌面无横向溢出', m.overflowX <= 1, `overflowX=${m.overflowX}`);

  // ── 手机（390）──
  const mctx = await b.newContext({ ...devices['iPhone 13'] });
  const { p: mp, m: mm } = await snapshot(mctx, 'mobile');
  const mg = await mp.evaluate(() => {
    const body = document.querySelector('.sr-body')?.getBoundingClientRect();
    const canvas = document.querySelector('.sr-stage canvas')?.getBoundingClientRect();
    const left = document.querySelector('.sr-left');
    return {
      bodyW: Math.round(body?.width ?? 0), canvasW: Math.round(canvas?.width ?? 0),
      leftHidden: left ? Number(getComputedStyle(left).opacity) < 0.2 : true,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  A('G7 手机：画布满屏、面板默认收起、无横向溢出',
    mg.canvasW >= mg.bodyW - 2 && mg.leftHidden && mg.overflowX <= 1, JSON.stringify(mg));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
