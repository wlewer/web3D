/**
 * _verify_199_browser.mjs —— #199「切图案写实闪烁一秒」浏览器级运行时取证（修订版）
 *
 * 修订点（对齐真实环境）：
 *   1) iframe 选择改为【面积最大】的 content= iframe（避开首帧占位无引擎 iframe）；
 *   2) 所有状态读取 / 按钮点击都在 frame.contentWindow / contentDocument 内执行；
 *   3) ShowcasePage 只透传 wbselftest、不透传 wbdiag ⇒ m24 的 [freeze-frame] 日志不会触发，
 *      故本探针不依赖日志，改为【轮询 __wbPhase.revealK 在切换前后的跌落】来判定：
 *        修复后：切图案时 holdAt 把相位钉到尘态半显 ⇒ revealK 从 ~1.0 跌到 ~0.70(L2)再恢复；
 *        旧序(无 holdAt)：冻结帧=写实满模 ⇒ revealK 全程 ≈1.0（无跌落）。
 *
 * 两层证据：
 *   A) 机制校验：直接在 iframe 内调用 window.__wbSkeleton.holdAt(0.55)，确认 m15 的修复函数
 *      在浏览器中真的把 revealK 钉到尘态（与离线 _verify_199.mjs 的 0.7048 互证），endHold 后恢复；
 *   B) 集成校验：真实触发切图案（按钮 → 门面 setStrategy 兜底），轮询 revealK 是否出现跌落再恢复。
 *
 * 运行（前端 5173 + 后端 8000 在线；模型为本地 /static-models，可真跑）：
 *   node tests/_verify_199_browser.mjs [模型名]
 */
import { chromium } from 'playwright';

const NAME = process.argv[2] || '扬州博物馆国宝厅';
const BASE = 'http://127.0.0.1:5173/showcase';

const logs = [];
const freezeLogs = [];
const errors = [];

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => { const t = m.text(); logs.push(t); if (t.includes('[freeze-frame]')) freezeLogs.push(t); });
page.on('pageerror', (e) => errors.push(String(e)));

// 在父页上下文里挑【面积最大】的 content= iframe，并返回其信息
async function pickLargestIframeInfo() {
  return page.evaluate(() => {
    const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    if (!ifs.length) return null;
    let best = null, bestArea = -1;
    for (const f of ifs) {
      try {
        const r = f.getBoundingClientRect();
        const a = r.width * r.height;
        if (a > bestArea) { bestArea = a; best = f; }
      } catch (e) {}
    }
    if (!best) return null;
    const w = best.contentWindow;
    return {
      hasWin: !!w,
      ready: !!(w && w.__wbSkeleton && w.__wbSkeleton.state && w.__wbSkeleton.state().ready),
      hasHoldAt: !!(w && w.__wbSkeleton && typeof w.__wbSkeleton.holdAt === 'function'),
      hasPhase: !!(w && w.__wbPhase),
      revealK: (w && w.__wbPhase) ? +w.__wbPhase.revealK.toFixed(4) : null,
      phase: (w && w.__wbPhase) ? w.__wbPhase.phase : null,
    };
  });
}

// 在 iframe 上下文内读取 __wbPhase（面积最大 content= iframe）
async function readPhase() {
  return page.evaluate(() => {
    const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let best = null, bestArea = -1;
    for (const f of ifs) { try { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > bestArea) { bestArea = a; best = f; } } catch (e) {} }
    const w = best && best.contentWindow;
    const ph = w && w.__wbPhase;
    return ph ? { revealK: +ph.revealK.toFixed(4), phase: ph.phase, tone: +(ph.tone || 0).toFixed(3) } : null;
  });
}

try {
  console.log('→ 打开 showcase 并点击卡片「' + NAME + '」');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(3000);
  let clicked = false;
  for (let i = 0; i < 25 && !clicked; i++) {
    const loc = page.getByText(NAME, { exact: false }).first();
    if (await loc.count() > 0) { await loc.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(400); await loc.click({ force: true }).catch(() => {}); clicked = true; break; }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    await page.waitForTimeout(600);
  }
  if (!clicked) throw new Error('网格里没找到卡片「' + NAME + '」');

  // 等待【面积最大】content= iframe 的 __wbSkeleton 就绪
  console.log('→ 等待 iframe __wbSkeleton 就绪（面积最大者）…');
  const ready = await waitFor(page, async () => {
    const info = await pickLargestIframeInfo();
    return !!(info && info.ready);
  }, 240000);
  if (!ready) throw new Error('__wbSkeleton 未在 240s 内就绪（软件渲染可能过慢或模型未加载）');

  const info0 = await pickLargestIframeInfo();
  console.log('  iframe 就绪：hasHoldAt=' + info0.hasHoldAt + ' hasPhase=' + info0.hasPhase);

  // 压缩显形时长，加速测试（使用已暴露的 setDuration，不改应用代码）
  await page.evaluate(() => {
    const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let best = null, bestArea = -1;
    for (const f of ifs) { try { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > bestArea) { bestArea = a; best = f; } } catch (e) {} }
    const w = best && best.contentWindow;
    try { if (w && w.__wbSkeleton && typeof w.__wbSkeleton.setDuration === 'function') w.__wbSkeleton.setDuration(6); } catch (e) {}
  }).catch(() => {});

  // 等待显形推进到接近终态（revealK>0.85）
  console.log('→ 等待显形推进（revealK>0.85）…');
  await waitFor(page, async () => { const p = await readPhase(); return p && p.revealK > 0.85; }, 120000)
    .catch(() => console.log('  （显形未达 0.85，仍继续）'));

  const before = await readPhase();
  console.log('  切换前 __wbPhase.revealK=' + (before ? before.revealK : '?') + ' phase=' + (before ? before.phase : '?'));
  await page.screenshot({ path: 'tests/data/closed-loop/_199_before.png' }).catch(() => {});

  // ============ A) 机制校验：直接调用 holdAt，确认 m15 修复在浏览器中钉相位 ============
  console.log('\n--- A) 机制校验：iframe 内 window.__wbSkeleton.holdAt(0.55) ---');
  const mech = await page.evaluate(() => {
    const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let best = null, bestArea = -1;
    for (const f of ifs) { try { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > bestArea) { bestArea = a; best = f; } } catch (e) {} }
    const w = best && best.contentWindow;
    if (!w || !w.__wbSkeleton) return { ok: false, reason: 'no skeleton' };
    const before2 = w.__wbPhase ? +w.__wbPhase.revealK.toFixed(4) : null;
    let held = false;
    try { held = !!w.__wbSkeleton.holdAt(0.55); } catch (e) { return { ok: false, reason: 'holdAt threw: ' + e.message }; }
    return { ok: true, held, before: before2 };
  });
  console.log('  holdAt 调用：' + JSON.stringify(mech));
  if (mech.ok && mech.held) {
    await page.waitForTimeout(200); // 等若干帧让 driver 写回尘态相位
    const dust = await readPhase();
    console.log('  holdAt 后 __wbPhase.revealK=' + (dust ? dust.revealK : '?') + ' phase=' + (dust ? dust.phase : '?') + ' tone=' + (dust ? dust.tone : '?'));
    await page.screenshot({ path: 'tests/data/closed-loop/_199_mechanism_dust.png' }).catch(() => {});
    // 解除 hold
    await page.evaluate(() => {
      const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
      let best = null, bestArea = -1;
      for (const f of ifs) { try { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > bestArea) { bestArea = a; best = f; } } catch (e) {} }
      const w = best && best.contentWindow;
      try { if (w && w.__wbSkeleton && typeof w.__wbSkeleton.endHold === 'function') w.__wbSkeleton.endHold(); } catch (e) {}
    }).catch(() => {});
    await page.waitForTimeout(300);
    const afterMech = await readPhase();
    console.log('  endHold 后 __wbPhase.revealK=' + (afterMech ? afterMech.revealK : '?') + ' phase=' + (afterMech ? afterMech.phase : '?'));
    const mechPass = dust && dust.revealK < 0.95 && (!afterMech || afterMech.revealK > dust.revealK);
    console.log('  → 机制校验 ' + (mechPass ? '✅ 通过（holdAt 在浏览器中把相位钉到尘态半显）' : '❌ 未通过（holdAt 未产生尘态跌落）'));
  } else {
    console.log('  ⚠️ 机制校验跳过：' + (mech.reason || 'holdAt 返回 false'));
  }

  // ============ B) 集成校验：真实触发切图案，轮询 revealK 是否跌落再恢复 ============
  console.log('\n--- B) 集成校验：真实切图案（按钮 → 门面 setStrategy 兜底）---');
  const trig = await page.evaluate(() => {
    const ifs = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let best = null, bestArea = -1;
    for (const f of ifs) { try { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > bestArea) { bestArea = a; best = f; } } catch (e) {} }
    const f = best; const w = f && f.contentWindow; const d = f && f.contentDocument;
    // 优先真实按钮
    const pop = d && d.getElementById('wb-fx-pop');
    const btns = pop ? pop.querySelectorAll('button[data-fx]') : [];
    if (btns.length) { btns[0].click(); return { ok: true, method: 'button', key: btns[0].dataset.fx, n: btns.length }; }
    // 兜底：门面 setStrategy（m24.apply 的真实落点）
    try { if (w && w.__wbPattern && typeof w.__wbPattern.setStrategy === 'function') { w.__wbPattern.setStrategy('noise'); return { ok: true, method: 'facade' }; } } catch (e) { return { ok: false, reason: 'facade: ' + e.message }; }
    return { ok: false, reason: 'no button, no facade' };
  });
  console.log('  触发：' + JSON.stringify(trig));

  // 高频轮询 revealK，记录最小值与跌落相位
  let minK = Infinity, dipPhase = null, dipTone = null, dipped = false, dipAt = null, dipScreenshot = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    const p = await readPhase();
    if (p) {
      if (p.revealK < minK) { minK = p.revealK; dipPhase = p.phase; dipTone = p.tone; dipAt = Date.now() - t0; }
      if (p.revealK < 0.95 && !dipped) {
        dipped = true;
        await page.screenshot({ path: 'tests/data/closed-loop/_199_dip.png' }).catch(() => {});
        dipScreenshot = true;
      }
    }
    await page.waitForTimeout(50);
  }
  const afterSwitch = await readPhase();
  console.log('  切换期间 min revealK = ' + (minK === Infinity ? '?' : minK) + '（相位=' + dipPhase + ' tone=' + dipTone + ' 于 ' + dipAt + 'ms）');
  console.log('  切换后 revealK = ' + (afterSwitch ? afterSwitch.revealK : '?') + ' phase=' + (afterSwitch ? afterSwitch.phase : '?'));
  if (dipScreenshot) console.log('  ✎ 跌落帧截图：tests/data/closed-loop/_199_dip.png');

  // [freeze-frame] 日志（若有，则 wbdiag 被透传，作为额外佐证）
  if (freezeLogs.length) {
    console.log('  [freeze-frame] 日志：');
    freezeLogs.forEach(l => console.log('    ' + l));
  }

  console.log('\n======== #199 浏览器取证结果 ========');
  const integPass = dipped && minK < 0.95 && (!afterSwitch || afterSwitch.revealK > 0.9);
  if (integPass) {
    console.log('✅ #199 集成校验通过：切图案时 revealK 从 ~1.0 跌到 ' + minK + '（' + dipPhase + ' 尘态半显），随后恢复到 ' + (afterSwitch ? afterSwitch.revealK : '?') + '。冻结帧=尘态半显，非写实满模，#199 修复在浏览器中生效。');
  } else if (minK === Infinity || !dipped) {
    console.log('❌ #199 集成校验失败：切换期间 revealK 全程 ≈1.0（无跌落）⇒ holdAt 未被 m24 调用（旧序仍在 / 触发未走 apply 路径）。trig=' + JSON.stringify(trig));
  } else {
    console.log('⚠️ #199 集成校验可疑：revealK 跌到 ' + minK + ' 但未恢复（' + (afterSwitch ? afterSwitch.revealK : '?') + '），可能 hold 未解除或重建失败。');
  }
  if (errors.length) { console.log('页面错误：'); errors.slice(0, 5).forEach(e => console.log('  ' + e)); }
} catch (e) {
  console.error('❌ 探针异常：' + e.message);
  if (freezeLogs.length) freezeLogs.forEach(l => console.error('  ' + l));
} finally {
  await browser.close();
}

async function waitFor(page, fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await fn()) return true; } catch {}
    await page.waitForTimeout(1000);
  }
  return false;
}
