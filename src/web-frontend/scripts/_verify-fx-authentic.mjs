/**
 * ★ 观赏时长 + m22 转正 真实性验收（2026-10-04）
 *
 * 每条判据都带「能判出坏」的阴性/阳性对照，不是恒真断言：
 *   N1 阴性对照：?wfbo=0 ⇒ m22 真的关闭（installed=false）——证明 P1 不是恒真
 *   P1 m22 默认开：裸 ?wb=1（无任何 wfbo 参数）⇒ installed/ready/samplerBound=true
 *      且编译产物含 texelFetch(uWbOrder)（shader 间谍钩，非注入日志）
 *   N2 阴性对照：不带 wbdur / 无 localStorage ⇒ durationLocked()=false 且无「观赏时长」日志
 *      ——证明 P2 的分支不是恒开
 *   P2 ?wbdur=8 ⇒ durationLocked()=true + console 出现「观赏时长（显式 8s）」
 *      （m15.setDuration 真被 m18 调用）
 *   P3 面板时长按钮：点击后 label 循环、localStorage 持久化、durationLocked 翻真、
 *      且四层**真重播**（revealK 从当前值显著回落 + done=false）
 *
 * 用法：node scripts/_verify-fx-authentic.mjs
 */
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

/** 装 shader 间谍（只信编译产物，不信注入日志——项目铁律） */
const SPY = `
  window.__wbShader = [];
  const hook = (proto) => {
    if (!proto || proto.__wbSpy) return;
    proto.__wbSpy = true;
    const orig = proto.shaderSource;
    proto.shaderSource = function (sh, src) {
      try { window.__wbShader.push(String(src)); } catch (e) {}
      return orig.call(this, sh, src);
    };
  };
  hook(WebGL2RenderingContext.prototype);
  hook(WebGLRenderingContext.prototype);
`;

try {
  // ── N1 阴性对照：wfbo=0 必须真的关掉 ──────────────────────────────
  {
    const p = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await p.addInitScript(SPY);
    await p.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=0&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' });
    await sleep(8000);
    const s = await p.evaluate(() => window.__wbOrderTex && window.__wbOrderTex.state());
    check('N1 阴性：?wfbo=0 ⇒ m22 installed=false（关得掉，P1 才可信）',
      s && s.installed === false, `installed=${s && s.installed} reason=${s && s.reason}`);
    await p.close();
  }

  // ── P1 m22 默认开（裸 wb=1）───────────────────────────────────────
  {
    const p = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await p.addInitScript(SPY);
    await p.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' });
    await sleep(9000);
    const r = await p.evaluate(() => {
      const s = window.__wbOrderTex && window.__wbOrderTex.state();
      const n = (window.__wbShader || []).filter((x) => x.indexOf('texelFetch(uWbOrder') >= 0).length;
      return { s, n, patch: window.__wbReveal && window.__wbReveal.state() };
    });
    check('P1a m22 默认开：installed/ready/samplerBound 全 true（裸 ?wb=1，无 wfbo 参数）',
      r.s && r.s.installed === true && r.s.ready === true && r.s.samplerBound === true,
      `installed=${r.s && r.s.installed} ready=${r.s && r.s.ready} samplerBound=${r.s && r.s.samplerBound}`);
    check('P1b 编译产物含 texelFetch(uWbOrder)（查表闸门真进 GPU，非日志自证）',
      r.n >= 1, `编译产物命中 ${r.n} 处`);
    await p.close();
  }

  // ── N2 + P2 + P3：同一页面按序验证（wbdur 生效 → 面板按钮 → 重播）────
  {
    const p = await browser.newPage({ viewport: { width: 900, height: 620 } });
    const logs = [];
    p.on('console', (m) => { const t = m.text(); if (/观赏时长|wb:(skeleton|adaptive)/.test(t)) logs.push(t.slice(0, 160)); });
    await p.addInitScript(SPY);
    // 注意：URL 不带 wbdur，先证 N2；面板按钮在 P3 注入时长
    await p.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' });
    await sleep(11000);
    const st0 = await p.evaluate(() => ({
      locked: window.__wbSkeleton && window.__wbSkeleton.durationLocked && window.__wbSkeleton.durationLocked(),
      rev: window.__wbReveal && window.__wbReveal.state(),
      dur: document.querySelector('#wb-fx-dur') && document.querySelector('#wb-fx-dur').textContent,
    }));
    check('N2 阴性：无 wbdur/无 localStorage ⇒ durationLocked=false（分支不是恒开）',
      st0.locked === false, `locked=${st0.locked}`);
    check('N2b 阴性：全程无「观赏时长」日志（m18/m15 分支未触发）',
      !logs.some((l) => /观赏时长/.test(l)), `命中 ${logs.filter((l) => /观赏时长/.test(l)).length} 条`);

    // P2：URL wbdur=8 重载 ⇒ setDuration 真被调用
    await p.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&wbdur=8&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' });
    logs.length = 0;
    await sleep(11000);
    const st1 = await p.evaluate(() => ({
      locked: window.__wbSkeleton && window.__wbSkeleton.durationLocked && window.__wbSkeleton.durationLocked(),
      dur: document.querySelector('#wb-fx-dur') && document.querySelector('#wb-fx-dur').textContent,
      rev: window.__wbReveal && window.__wbReveal.state(),
    }));
    check('P2a ?wbdur=8 ⇒ durationLocked=true（m15.setDuration 被 m18 真调用）',
      st1.locked === true, `locked=${st1.locked}`);
    check('P2b console 出现「观赏时长（显式 8s）」（m18 分支真走）',
      logs.some((l) => /观赏时长（显式 8s）/.test(l)),
      (logs.find((l) => /观赏时长/.test(l)) || '(无)').slice(0, 110));
    check('P2c 面板时长钮显示 8s（与 URL 同真源）', st1.dur === '8s', `label=${st1.dur}`);

    // P3：点击时长钮 8s → 15s，断言持久化 + 真重播（revealK 回落 + done=false）
    const before = st1.rev || {};
    await p.click('#wb-fx-dur');
    await sleep(1200);
    const st2 = await p.evaluate(() => ({
      label: document.querySelector('#wb-fx-dur').textContent,
      ls: localStorage.getItem('wb:fxdur'),
      locked: window.__wbSkeleton && window.__wbSkeleton.durationLocked && window.__wbSkeleton.durationLocked(),
      rev: window.__wbReveal && window.__wbReveal.state(),
    }));
    check('P3a 点击后 label 8s→15s（循环切换）', st2.label === '15s', `label=${st2.label}`);
    check('P3b localStorage wb:fxdur=15（跨加载持久化）', st2.ls === '15', `ls=${st2.ls}`);
    check('P3c 四层真重播：revealK 从重播前显著回落',
      st2.rev && before.count > 0 && st2.rev.revealK < before.count * 0.5,
      `revealK ${before.revealK} → ${st2.rev && st2.rev.revealK} / count=${before.count}`);
    check('P3d 重播期 done=false（终态标志被正确复位）', st2.rev && st2.rev.done === false,
      `done=${st2.rev && st2.rev.done}`);
    // 重播后仍能到终态全量（红线：重播不许把终态弄丢）
    let fin = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(1000);
      fin = await p.evaluate(() => window.__wbReveal && window.__wbReveal.state());
      if (fin && fin.done) break;
    }
    check('P3e 重播后仍达终态全量（红线）', fin && fin.done && fin.revealK === fin.count,
      `revealK=${fin && fin.revealK}/${fin && fin.count} done=${fin && fin.done}`);
    await p.close();
  }

  // ── P4 showcase 同参（noui=1）：面板必须可见（修「showcase 里面板消失」）──
  {
    const p = await browser.newPage({ viewport: { width: 900, height: 620 } });
    await p.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&noui=true&noanim=true&webgl=1&content=${encodeURIComponent(CONTENT)}`,
      { waitUntil: 'domcontentloaded' });
    await sleep(6000);
    const vis = await p.evaluate(() => {
      const el = document.getElementById('wb-fx-panel');
      if (!el) return { exists: false };
      const r = el.getBoundingClientRect();
      const inHiddenUi = !!el.closest('#ui.hidden');
      return { exists: true, w: r.width, h: r.height, inHiddenUi };
    });
    check('P4a noui=1（showcase 同参）⇒ 面板存在且不在被藏的 #ui 里',
      vis.exists && vis.inHiddenUi === false, JSON.stringify(vis));
    check('P4b noui=1 ⇒ 面板实际可见（宽高 > 0）',
      vis.exists && vis.w > 30 && vis.h > 30, `w=${vis.w} h=${vis.h}`);
    await p.close();
  }
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
console.log(`\n${fail === 0 ? '✅ 真实性验收全部通过' : `❌ ${fail} 项未通过`}`);
process.exit(fail === 0 ? 0 : 1);
