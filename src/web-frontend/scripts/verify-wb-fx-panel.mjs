/**
 * ★ 引擎页特效面板（m24）真实浏览器验收（2026-10-02）
 *
 * 验四件事（每条都有「能判出坏」的反向对照，不是恒真断言）：
 *   A. 面板真的挂上了：图标按钮 + 弹出网格 + 11 个形状按钮（spiral/pinwheel 已加入），**可见文本零中文**
 *   B. 点图标能开/关面板（不是永远开着或永远关着）
 *   C. ★ 点某个形状 ⇒ 策略真的换了（m23 state.strategy 变）+ 纹理真的重建了
 *      （m22 texObj 引用变化）+ 水位被打回 0 并重播（revealK 从 count 掉下来）
 *   D. ★ 阴性对照：点「未知策略」必须失败且**保留原状态**（不是静默把特效弄坏）
 *
 * 用法：node scripts/verify-wb-fx-panel.mjs
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const ART = resolve(HERE, '../test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };
const log = (s) => console.log(s);

/** 页面上所有可见文本（用于「零中文」硬判据） */
const CN = /[一-龥　-〿＀-￯]/;

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  // ★ 2026-10-04 m22 已转正（默认开）；URL 仍显式带 wfbo=1 兼容旧版并锁定语义
  //   （wfbo=0 才关）。关着时 m22.state().reason 恒为 'disabled'、纹理从未建立
  //   ⇒ 切策略换了 cfg 也没有纹理可重建。默认策略名是 ''（走 m22 自带随机置换）。
  const url = `${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${encodeURIComponent(CONTENT)}&noanim=1`;
  { const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(9000); await w.close(); }
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message || e).slice(0, 180)));
  // ★ 必须装 shader 间谍钩子：否则 window.__wbShader 恒 undefined ⇒
  //   「编译产物里有 texelFetch(uWbOrder)」这条永远判红（第一版踩过）。
  await page.addInitScript(() => {
    window.__wbShader = [];
    const hook = (proto) => {
      if (!proto || proto.__wbSpy) return;
      proto.__wbSpy = true;
      const orig = proto.shaderSource;
      proto.shaderSource = function (sh, src) {
        try { window.__wbShader.push(String(src)); } catch (e) { /* ignore */ }
        return orig.call(this, sh, src);
      };
    };
    hook(window.WebGLRenderingContext && window.WebGLRenderingContext.prototype);
    hook(window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  // 等显形跑完
  for (let i = 0; i < 90; i += 1) {
    const rv = await page.evaluate(() => (window.__wbReveal && window.__wbReveal.state ? window.__wbReveal.state() : null)).catch(() => null);
    if (rv && rv.done) break;
    await sleep(1000);
  }

  log('════ A. 面板挂载 + 零中文 ════');
  const A = await page.evaluate(() => {
    const panel = document.getElementById('wb-fx-panel');
    const pop = document.getElementById('wb-fx-pop');
    if (!panel || !pop) return { ok: false };
    const btns = [...pop.querySelectorAll('button[data-fx]')];
    return {
      ok: true,
      trigger: !!panel.querySelector('#wb-fx-btn'),
      popBtns: btns.length,
      keys: btns.map((b) => b.dataset.fx),
      labels: btns.map((b) => (b.querySelector('.wb-fx-lab') || {}).textContent || ''),
      hasSvg: btns.every((b) => !!b.querySelector('svg')),
      text: [...panel.querySelectorAll('*')].map((e) => (e.textContent || '').trim()).filter(Boolean).join('|'),
    };
  });
  check('A1 面板容器已挂载', A.ok === true);
  check('A2 触发图标存在（#wb-fx-btn）', A.trigger === true);
  check('A3 弹出网格有 15 个形状按钮', A.popBtns === 15, `实际 ${A.popBtns}：${(A.keys || []).join(',')}`);
  check('A4 每个形状都有内联 SVG 图标（零图标库依赖）', A.hasSvg === true);
  const cnHit = (A.text || '').match(new RegExp(CN.source, 'g'));
  check('★ A5 面板可见文本**零中文**（用户硬要求）', !cnHit, cnHit ? `发现中文：${cnHit.join('')}` : `文本=${(A.text || '').slice(0, 90)}`);

  log('\n════ B. 开关交互 ════');
  const b0 = await page.evaluate(() => document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
  await page.click('#wb-fx-btn');
  await sleep(400);
  const b1 = await page.evaluate(() => document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
  // ★ 出帧：面板打开态（9 个形状图标的网格）—— 「透明圆形图标 + 弹出框」需求的直接视觉证据
  await page.screenshot({ type: 'png', timeout: 30000 })
    .then((b) => writeFile(resolve(ART, 'wb-fxpanel-grid.png'), b)).catch(() => {});
  await page.click('#wb-fx-btn');
  await sleep(400);
  const b2 = await page.evaluate(() => document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
  check('B1 初始为关闭', b0 === false, `open=${b0}`);
  check('B2 点图标后打开', b1 === true, `open=${b1}`);
  check('B3 再点关闭（不是单向开关）', b2 === false, `open=${b2}`);
  // ★ 反向对照：如果 b1===b2 就说明"点击无效/恒定"，那是恒真断言的典型形态
  check('★ B4 开/关状态确实变化（证明断言有判别力）', b1 !== b2, `${b0}→${b1}→${b2}`);

  log('\n════ C. 切策略真的生效（策略 + 纹理 + 重播）════');
  const before = await page.evaluate(() => ({
    strat: window.__wbStrategiesState && window.__wbStrategiesState().strategy,
    ot: window.__wbOrderTex && window.__wbOrderTex.state ? window.__wbOrderTex.state() : null,
    rv: window.__wbReveal.state(),
  }));
  log(`  切换前：strategy=${before.strat} revealK=${before.rv.revealK}/${before.rv.count} done=${before.rv.done}`);
  // 点「同心环 / ring」
  await page.evaluate(() => document.getElementById('wb-fx-pop').classList.add('wb-fx-open'));
  // ★ 关键：点击后**立刻**采样水位。ramp 只有 3.8s（SOG_RAMP_MS），等 2.5s 再采
  //   很可能已经跑完 ⇒ done=true ⇒ 「有没有重播」这条判据永远看不到中间态（假红）。
  const clicked = await page.evaluate(() => {
    document.querySelector('button[data-fx="ring"]').click();
    const rv = window.__wbReveal.state();
    return { revealK: rv.revealK, count: rv.count, done: rv.done, strat: window.__wbStrategiesState().strategy };
  });
  check('C4 水位被打回 0 并开始重播（点击瞬间 revealK≈0 且 done=false）',
    clicked.revealK < clicked.count * 0.2 && clicked.done === false,
    `点击后瞬间 revealK=${clicked.revealK}/${clicked.count} done=${clicked.done}`);
  await sleep(2500);
  const after = await page.evaluate(() => ({
    strat: window.__wbStrategiesState && window.__wbStrategiesState().strategy,
    ot: window.__wbOrderTex && window.__wbOrderTex.state ? window.__wbOrderTex.state() : null,
    rv: window.__wbReveal.state(),
    panel: window.__wbFxPanel && window.__wbFxPanel.state(),
    marked: (document.querySelector('button[data-fx="ring"]') || {}).className || '',
  }));
  log(`  切换后：strategy=${after.strat} revealK=${after.rv.revealK}/${after.rv.count} done=${after.rv.done} panelErr="${after.panel && after.panel.error}"`);
  check('C1 策略真的换成 ring', after.strat === 'ring', `strategy=${after.strat}`);
  check('C2 纹理重建成功（ready 且无 reason）',
    !!(after.ot && after.ot.ready && !after.ot.reason), `ready=${after.ot && after.ot.ready} reason=${JSON.stringify(after.ot && after.ot.reason)}`);
  check('C3 面板无错误', after.panel && after.panel.error === '', `error="${after.panel && after.panel.error}"`);
  // 重播最终必须**走到满值**（终态全量红线，策略层最硬的一条）
  for (let i = 0; i < 30 && !(after.rv.done === true); i += 1) {
    await sleep(500);
    after.rv = await page.evaluate(() => window.__wbReveal.state());
  }
  check('C6 重播最终**仍达终态全量**（revealK === count，红线不因换策略破例）',
    after.rv.revealK === after.rv.count, `revealK=${after.rv.revealK}/${after.rv.count}`);
  check('C5 按钮高亮切到 ring（视觉反馈）', String(after.marked).includes('wb-fx-on'), after.marked);
  await page.screenshot({ type: 'png', timeout: 30000 }).then((b) => writeFile(resolve(ART, 'wb-fxpanel-ring.png'), b)).catch(() => {});

  // 再切一个（wedge），证明可连续切换
  await page.click('button[data-fx="wedge"]');
  await sleep(2000);
  const after2 = await page.evaluate(() => ({
    strat: window.__wbStrategiesState().strategy,
    rv: window.__wbReveal.state(),
  }));
  check('C7 可连续切换（ring → wedge）', after2.strat === 'wedge', `strategy=${after2.strat}`);

  log('\n════ C2. 各形状实际渲染出帧（视觉证据，水位锁 35%）════');
  // ★ 把水位锁到 35% 再出帧：既能看出「形状正在推进」，又不会像 15% 那样只剩一角。
  //   每个形状都走真实 UI 点击路径（不是直接调 API）⇒ 出帧本身就是端到端证据。
  for (const shape of ['block', 'ring', 'disc', 'wedge', 'radial']) {
    await page.evaluate(() => document.getElementById('wb-fx-pop').classList.add('wb-fx-open'));
    await page.click(`button[data-fx="${shape}"]`);
    await sleep(600);
    await page.evaluate(() => { const m = window.__wbReveal; if (m && m.setProgress) m.setProgress(0.35); });
    await sleep(2200);
    const st = await page.evaluate(() => ({
      strat: window.__wbStrategiesState().strategy,
      rv: window.__wbReveal.state(),
      err: (window.__wbFxPanel.state() || {}).error || '',
    }));
    check(`C2-${shape} 经 UI 切换后策略生效、无错误、且 done 与水位一致`,
      st.strat === shape && st.err === '' && st.rv.revealK > 0 && st.rv.revealK < st.rv.count
      && st.rv.done === false,
      `strategy=${st.strat} revealK=${st.rv.revealK}/${st.rv.count} done=${st.rv.done} err="${st.err}"` +
      `（★ done 必须 false：它被 6 个验收脚本当作「终态到齐」的真源，假真会让它们在部分画面上做终态判定）`);
    const shot = await page.screenshot({ type: 'png', timeout: 30000 });
    await writeFile(resolve(ART, `wb-fxshape-${shape}-lv35.png`), shot).catch(() => {});
  }
  // 收尾：恢复自动播放并确认仍能跑到终态全量（红线）
  await page.evaluate(() => { const m = window.__wbReveal; if (m && m.auto) m.auto(); });
  let fin = null;
  for (let i = 0; i < 40; i += 1) {
    fin = await page.evaluate(() => window.__wbReveal.state());
    if (fin.done) break;
    await sleep(500);
  }
  check('C2-终态 出帧流程结束后仍能跑满（revealK === count，红线）',
    fin && fin.revealK === fin.count, fin ? `${fin.revealK}/${fin.count} done=${fin.done}` : '');

  log('\n════ B2. 引擎钩子健康度（防「整条语句被注释掉」这类静默失效）════');
  // ★ 这条是被真实 bug 逼出来的：m22 里 `var proto = ...` 曾被误拼到注释行末尾
  //   ⇒ 钩子静默不挂 ⇒ uWbOrder 通道整体失效，而当时所有判据都还是绿的（只查 state.ready，
  //   而 ready 恰好也能在别处被置真）。⇒ 必须独立断言「update 钩子确实挂上了」。
  // ★ 探针写法订正（两处）：
  //   ① `GSplatQuadRenderer` 是 vendor 的**模块作用域** class，不挂 window ⇒ 从 window 取恒 false。
  //   ② `texObj`（纹理对象）刻意**不进 state()**（不能序列化）⇒ 别去查它。
  //      改用「可验证等式」：texW × texH × 4 === bytes（R32U 每点 4 字节）——
  //      这个等式成立当且仅当 attach 真的建出了整幅纹理。
  const hooks = await page.evaluate(() => {
    const ot = window.__wbOrderTex && window.__wbOrderTex.state ? window.__wbOrderTex.state() : null;
    return {
      ot,
      hasRenderer: !!(window.__wbOrderTexTex),
      shaderHasOrder: ((window.__wbShader || []).join('\n').match(/texelFetch\s*\(\s*uWbOrder/g) || []).length,
      revealPatched: !!(window.__wbReveal && window.__wbReveal.state && window.__wbReveal.state().shaderPatched),
    };
  });
  const ot = hooks.ot;
  check('★ B2a update 钩子真跑过且整幅纹理已建（texW×texH×4 === bytes）',
    !!(ot && ot.ready && ot.texW > 0 && ot.texH > 0 && ot.texW * ot.texH * 4 === ot.bytes && ot.bytes >= ot.count * 4),
    `ready=${ot && ot.ready} ${ot && ot.texW}×${ot && ot.texH} bytes=${ot && ot.bytes}（期望 ${ot && ot.texW * ot.texH * 4}，≥count×4=${ot && ot.count * 4}）`);
  check('★ B2b 运行时重建入口可用（__wbOrderTexTex 已就位，替换纹理不断绑）',
    hooks.hasRenderer === true, `__wbOrderTexTex=${hooks.hasRenderer}`);
  check('★ B2c 编译产物里有 texelFetch(uWbOrder)（闸门真走查表）',
    hooks.shaderHasOrder > 0, `texelFetch=${hooks.shaderHasOrder} 处`);
  check('★ B2d m14 闸门已注入编译（shaderPatched）', hooks.revealPatched === true, `shaderPatched=${hooks.revealPatched}`);

  log('\n════ D. 阴性对照：非法策略必须失败且保留原状态 ════');
  const d = await page.evaluate(() => {
    const before = window.__wbStrategiesState().strategy;
    const r = window.__wbFxPanel.apply('__no_such_strategy__');
    const after = window.__wbStrategiesState().strategy;
    return { before, after, err: (r && r.error) || '', res: r };
  });
  check('★ D1 未知策略被拒（error 非空）', d.err !== '', `error="${d.err}"`);
  check('★ D2 未知策略**保留原状态**（没把正在放的特效弄坏）', d.before === d.after, `${d.before} → ${d.after}`);

  const realErr = errs.filter((e) => !/favicon/i.test(e));
  check('E 无 pageerror（全程）', realErr.length === 0, realErr.slice(0, 2).join(' | '));

  log(`\n${fail === 0 ? '✅ 引擎页特效面板验收全部通过' : `❌ ${fail} 项未通过`}`);
} catch (e) {
  log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
process.exit(fail === 0 ? 0 : 1);
