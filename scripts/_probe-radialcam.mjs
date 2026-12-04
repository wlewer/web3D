// LOD 图案映射验证：random vs radialcam vs heart（WebGPU，水位钉 0.55）
import { chromium } from 'playwright';
import sharp from 'sharp';

const NAME = process.argv[2] || '2026年丽水世界摄影';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs = [];
p.on('console', (m) => { const t = m.text(); if (/漂移|WGSL|编译|error|radialcam|heart/i.test(t)) logs.push(t.slice(0, 160)); });
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
const findCard = async () => {
  const cs = await p.locator('.showcase-card').all();
  for (const c of cs) {
    const t = await c.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null)
      || await c.innerText().catch(() => '');
    if ((t || '').includes(NAME)) return c;
  }
  return null;
};
for (let i = 0; i < 80 && !card; i++) {
  card = await findCard();
  if (!card) {
    await p.evaluate(() => { const el = document.querySelector('.app-main') || document.querySelector('main'); if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); } }).catch(() => {});
    await p.mouse.wheel(0, 3000);
    await p.waitForTimeout(700);
  }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_IFRAME'); await b.close(); process.exit(1); }
for (let i = 0; i < 200; i++) {
  await p.waitForTimeout(150);
  const ok = await f.evaluate(() => !!(window.__wbPattern && window.__wbPattern.setStrategy && window.__wbOctreeFx && window.__wbOctreeFx.setProgress)).catch(() => false);
  if (ok) break;
}
await p.waitForTimeout(20000);   // 等流式稳定 + 揭幕擦拭跑完（擦拭期 k 变化会盖过图案差异）
const clip = await p.locator('.sg-modal-viewer').last().boundingBox();

const shoot = async (tag, key) => {
  const r = await f.evaluate((k) => {
    const a = window.__wbPattern.setStrategy(k, {});
    window.__wbOctreeFx.setProgress(0.55);
    let imm = null;
    try { const m = window.__wbOctreeFx.materials()[0]; imm = m.getParameter('wbRevealK').data; } catch (e) { imm = String(e).slice(0, 40); }
    const fx = window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : {};
    return { apply: a, mode: fx.mode, modeKey: fx.modeKey, err: fx.error || '', imm };
  }, key);
  const tickRead = async (ms) => {
    await p.waitForTimeout(ms);
    return f.evaluate(() => { try { const m = window.__wbOctreeFx.materials()[0]; return { k: m.getParameter('wbRevealK').data, sw: window.__wbLodSelfWipe, pr: window.__wbOctreeFx.state().progress }; } catch (e) { return { err: String(e).slice(0, 40) }; } });
  };
  const t100 = await tickRead(100);
  const t500 = await tickRead(400);
  // ★ 按需渲染：必须主动驱动帧，否则截图还是切换前那一帧（三张逐位相同）
  await f.evaluate(() => new Promise((res) => { const app = getApplication(); let k = 0; const tick = () => { app.renderNextFrame = true; if (++k < 40) requestAnimationFrame(tick); else setTimeout(res, 150); }; requestAnimationFrame(tick); })).catch(() => {});
  await p.waitForTimeout(600);
  const buf = await p.screenshot({ clip });
  await p.screenshot({ clip, path: `scripts/_radialcam-${tag}.png` });
  const st = await f.evaluate(() => {
    const fx = window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : {};
    let u = null;
    try {
      const mats = window.__wbOctreeFx.materials ? window.__wbOctreeFx.materials() : [];
      const m = mats[0];
      if (m && m.getParameter) u = { n: mats.length, k: m.getParameter('wbRevealK'), mode: m.getParameter('wbFxMode'), on: m.getParameter('wbFxOn') };
      else u = { n: mats.length, err: 'no-material' };
    } catch (e) { u = { err: String(e).slice(0, 60) }; }
    return { mode: fx.mode, modeKey: fx.modeKey, k: fx.progress, err: fx.error || '', u,
      phase: fx.phase, playing: fx.playing, running: fx.running, ph: window.__wbPhase ? { p: window.__wbPhase.phase, r: window.__wbPhase.revealK } : null, sw: window.__wbLodSelfWipe };
  });
  return { tag, key, r, st, buf, imm: r.imm, t100, t500 };
};

const A = await shoot('random', 'random');
const B = await shoot('radialcam', 'radialcam');
const C = await shoot('heart', 'heart');
const diff = async (x, y) => {
  const rx = await sharp(x).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ry = await sharp(y).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let s = 0; const n = Math.min(rx.data.length, ry.data.length) / 3;
  for (let i = 0; i < rx.data.length && i < ry.data.length; i += 3) {
    s += Math.abs(rx.data[i] - ry.data[i]) + Math.abs(rx.data[i + 1] - ry.data[i + 1]) + Math.abs(rx.data[i + 2] - ry.data[i + 2]);
  }
  return +(s / (n * 3 * 255)).toFixed(4);
};
console.log(JSON.stringify({
  states: [A.r, A.st, B.r, B.st, C.r, C.st],
  timing: { random: { imm: A.imm, t100: A.t100, t500: A.t500 }, radialcam: { imm: B.imm, t100: B.t100, t500: B.t500 }, heart: { imm: C.imm, t100: C.t100, t500: C.t500 } },
  diff_random_vs_radialcam: await diff(A.buf, B.buf),
  diff_random_vs_heart: await diff(A.buf, C.buf),
  logs: logs.slice(-6),
}, null, 1));
await b.close();
