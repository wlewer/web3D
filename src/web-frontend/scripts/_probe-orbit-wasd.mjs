// 补测：环绕模式下按 WASD 会发生什么（键焦点必须真的进到 iframe）
// 用法：node scripts/_probe-orbit-wasd.mjs ["卡片关键字"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '';
const BASE = 'http://127.0.0.1:5173';

// __wbGlobal / __wbCamMgr 都是「取函数的」访问器（m12-entry.js:1614-1616）
const MODE = `(() => {
  const cm = (window.__wbCamMgr || (() => null))();
  const g = (window.__wbGlobal || (() => null))();
  const st = g && g.state;
  const a = cm && cm.camera && cm.camera.position;
  return {
    mode: st ? st.cameraMode : '?',
    gaming: st ? st.gamingControls : '?',
    inputMode: st ? st.inputMode : '?',
    walkAllowed: st ? st.walkAllowed : '?',
    hasCollision: st ? st.hasCollision : '?',
    dist: cm && cm.camera ? cm.camera.distance : NaN,
    pos: a ? [a.x, a.y, a.z] : null,
    focused: document.hasFocus(),
    lock: !!document.pointerLockElement,
    lockTag: document.pointerLockElement ? document.pointerLockElement.tagName : null,
  };
})()`;

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
const card = KEY ? page.locator('.showcase-card', { hasText: KEY }).first() : page.locator('.showcase-card').first();
console.log('卡片 =', (await card.textContent()).replace(/\s+/g, ' ').trim().slice(0, 30));
await card.click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);

const bridgeMode = () => page.evaluate(() => new Promise((res) => {
  const f = document.querySelector('iframe');
  const h = (e) => { if (e.data && e.data.type === 'wb:camera-mode') { window.removeEventListener('message', h); res(e.data.mode); } };
  window.addEventListener('message', h);
  f.contentWindow.postMessage({ type: 'wb:get-camera-mode' }, '*');
  setTimeout(() => { window.removeEventListener('message', h); res('timeout'); }, 2500);
}));

const sample = async () => {
  const r = await frame.evaluate(MODE).catch(() => null);
  if (r) r.bridgeMode = await bridgeMode();
  return r;
};

// 关键：把键焦点真正移进 iframe（点击会触发 pick/对焦，所以用 contentWindow.focus()）
const focusIframe = () => page.evaluate(() => {
  const f = document.querySelector('iframe');
  f.focus(); f.contentWindow.focus();
});

await page.locator('button[aria-label^="环绕"]').first().click();
await sleep(600);
console.log('\n[1] 点「环绕」后:', JSON.stringify(await sample()));
const activeBtn0 = () => page.evaluate(() => {
  const btns = [...document.querySelectorAll('button[aria-label]')]
    .filter((b) => /^(环绕|飞行|行走)/.test(b.getAttribute('aria-label') || ''));
  return btns.map((b) => `${b.getAttribute('aria-label')}=${/255,\s*138,\s*0/.test(b.style.background || '') ? 'ACTIVE' : '-'}`).join(' | ');
});
await page.locator('button[aria-label^="飞行"]').first().click();
await sleep(800);
console.log('[1.1] 点「飞行」800ms 后高亮:', await activeBtn0(), '| 引擎:', await bridgeMode());
await page.locator('button[aria-label^="环绕"]').first().click();
await sleep(800);
console.log('[1.2] 点「环绕」800ms 后高亮:', await activeBtn0(), '| 引擎:', await bridgeMode());

await focusIframe();
console.log('[2] iframe 焦点:', JSON.stringify(await frame.evaluate(() => ({ hasFocus: document.hasFocus(), active: document.activeElement && document.activeElement.tagName }))));

let s0 = await sample();
await page.evaluate(() => {
  window.__modeMsgs = [];
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.type === 'wb:camera-mode') {
      const f = document.querySelector('iframe');
      window.__modeMsgs.push(`${performance.now().toFixed(0)} ${d.mode || d.error}`
        + ` src=${e.source === f?.contentWindow} iframes=${document.querySelectorAll('iframe').length}`);
    }
  });
});
await page.keyboard.press('KeyW');
await sleep(1200);
let s1 = await sample();
console.log(`[3] 环绕中按 1 次 W（焦点在 iframe）: mode ${s0.bridgeMode}→${s1.bridgeMode} 位移=${s0.pos && s1.pos ? Math.hypot(...s1.pos.map((v, i) => v - s0.pos[i])).toFixed(3) : '?'} gaming=${s0.gaming}→${s1.gaming} lock=${s0.lock}→${s1.lock}`);

// 父页按钮高亮是否已跟上引擎真值（P0-2：主动广播，不等 1s 轮询）
const activeBtn = () => page.evaluate(() => {
  const btns = [...document.querySelectorAll('button[aria-label]')]
    .filter((b) => /^(环绕|飞行|行走)/.test(b.getAttribute('aria-label') || ''));
  return btns.map((b) => `${b.getAttribute('aria-label')}=${/255,\s*138,\s*0/.test(b.style.background || '') ? 'ACTIVE' : '-'}`).join(' | ');
});
await sleep(150);
console.log('    [3.1] 按 W 后 150ms 父页高亮:', await activeBtn());
await sleep(1200);
console.log('    [3.1b] 按 W 后 1.35s 父页高亮:', await activeBtn());
console.log('    [3.2] 父页收到的 wb:camera-mode 广播:', JSON.stringify(await page.evaluate(() => window.__modeMsgs)));

s0 = s1;
for (let i = 0; i < 8; i += 1) { await page.keyboard.down('KeyW'); await sleep(200); }
await page.keyboard.up('KeyW');
await sleep(1500);
s1 = await sample();
console.log(`[4] 连续按住 W ≈1.6s: mode ${s0.bridgeMode}→${s1.bridgeMode} 位移=${s0.pos && s1.pos ? Math.hypot(...s1.pos.map((v, i) => v - s0.pos[i])).toFixed(3) : '?'} gaming=${s0.gaming}→${s1.gaming}`);

// gamingControls 是否被锁死、点「环绕」是否被立刻打回 fly
await frame.evaluate(() => {
  const g = window.__wbGlobal();
  window.__modeLog = [];
  g.events.on('cameraMode:changed', (v, p) => window.__modeLog.push(`${performance.now().toFixed(0)} ${p}->${v}`));
  g.events.on('inputEvent', (name) => { if (name === 'requestFirstPerson') window.__modeLog.push(`${performance.now().toFixed(0)} evt:${name}`); });
});
const st0 = await frame.evaluate(MODE);
console.log(`[4.5] WASD 之后：pointerLock=${st0.lock}(${st0.lockTag}) gaming=${st0.gaming}`);

// A) 绕过按钮，直接从父页发消息（等价于 sendCamMode 的报文）
await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ type: 'wb:set-camera-mode', content: { mode: 'orbit' } }, '*'));
await sleep(700);
const stA = await frame.evaluate(MODE);
console.log(`[5A] 父页直发 wb:set-camera-mode=orbit ⇒ mode=${stA.mode} gaming=${stA.gaming} lock=${stA.lock} log=${JSON.stringify(await frame.evaluate(() => window.__modeLog.slice(-6)))}`);

// B) 真正的按钮点击
await frame.evaluate(() => { window.__modeLog = []; });
await page.locator('button[aria-label^="环绕"]').first().click();
for (let i = 0; i < 6; i += 1) {
  await sleep(120);
  const s = await frame.evaluate(MODE);
  console.log(`[5B.${i}] +${(i + 1) * 120}ms mode=${s.mode} gaming=${s.gaming} lock=${s.lock}`);
}
console.log('     模式变更日志:', JSON.stringify(await frame.evaluate(() => window.__modeLog.slice(-12))));
s0 = await sample();

// C) 决定性对照：指针锁期间 vs 解锁后，点同一排按钮
await frame.evaluate(() => { window.__modeLog = []; });
await page.locator('button[aria-label^="飞行"]').first().click();          // 解锁态：按钮应生效
await sleep(700);
console.log(`[5C-1] 解锁态点「飞行」⇒ mode=${(await frame.evaluate(MODE)).mode}`);
const box0 = await iframeEl.boundingBox();
await page.mouse.click(box0.x + box0.width * 0.5, box0.y + box0.height * 0.5);  // 画布内点击：gaming=true + fly ⇒ 重新夺锁
await sleep(800);
const stL = await frame.evaluate(MODE);
console.log(`[5C-2] 画布内单击一次 ⇒ mode=${stL.mode} lock=${stL.lock} gaming=${stL.gaming}`);
await frame.evaluate(() => { window.__modeLog = []; });
await page.locator('button[aria-label^="环绕"]').first().click();          // 锁定期：按钮点击应被吞
await sleep(800);
const stLocked = await frame.evaluate(MODE);
console.log(`[5C-3] 【锁定期】点「环绕」⇒ mode=${stLocked.mode} lock=${stLocked.lock} log=${JSON.stringify(await frame.evaluate(() => window.__modeLog.slice(-6)))}`);
await frame.evaluate(() => document.exitPointerLock());
await sleep(700);
await frame.evaluate(() => { window.__modeLog = []; });
await page.locator('button[aria-label^="环绕"]').first().click();          // 解锁后：应立刻生效
await sleep(800);
const stFree = await frame.evaluate(MODE);
console.log(`[5C-4] 【解锁后】点「环绕」⇒ mode=${stFree.mode} lock=${stFree.lock} gaming=${stFree.gaming} log=${JSON.stringify(await frame.evaluate(() => window.__modeLog.slice(-6)))}`);

// D) gamingControls 是否跨会话持久化（同源 localStorage）
console.log('[5D] localStorage.gamingControls =', JSON.stringify(await page.evaluate(() => localStorage.getItem('gamingControls'))));
s0 = await sample();
const box = await iframeEl.boundingBox();
const cx = box.x + box.width * 0.45, cy = box.y + box.height * 0.5;
await page.mouse.move(cx, cy); await page.mouse.down();
await page.mouse.move(cx + 60, cy, { steps: 6 }); await page.mouse.move(cx + 60, cy + 45, { steps: 6 });
await page.mouse.up(); await sleep(1500);
s1 = await sample();
console.log(`[6] 之后的「环绕」拖拽: mode=${s1.bridgeMode} 位移=${s0.pos && s1.pos ? Math.hypot(...s1.pos.map((v, i) => v - s0.pos[i])).toFixed(2) : '?'}`);

// 有没有「行走」按钮
const modeBtns = await page.locator('button[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')).filter((t) => /环绕|飞行|行走|Orbit|Fly|Walk/.test(t || '')));
console.log('[7] 模式按钮:', JSON.stringify(modeBtns));

await browser.close();
