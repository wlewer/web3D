/**
 * probe-fx-switch-e2e.mjs —— 图案切换 端到端取证（真实 UI 点击，不直调 facade）
 *
 * 背景（2026-10-13 用户反馈）：「不管切换哪个图案都是同一个效果，无痕浏览器也一样」
 * 旧探针 probe-quad-pattern-switch.mjs 直调 __wbFxPanel.apply() 绕过了真实点击链路，
 * 本探针补上盲区：像真用户一样 打开面板 → 点按钮 → 看画面/日志/像素差分。
 *
 * 每个模型采集：
 *   S0 基线截图（等显形稳定后）
 *   S1 真实点击 ring       → 6s 后截图 + 与上一步像素差分
 *   S2 真实点击 shape:star → 6s 后截图 + 差分
 *   S3 真实点击 shape:heart→ 6s 后截图 + 差分（LOD 上 heart→random 降级对照）
 *   全程 console 全文落盘 + 每步的面板/ordertex/octree 状态快照
 *
 * 用法：node tests/probe-fx-switch-e2e.mjs   （默认双模型：四合院 + 石头绿植园）
 *      CARDS=四合院 node tests/probe-fx-switch-e2e.mjs   只跑一个
 * 输出：tests/out/fx-switch-e2e/<模型>/…
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CARDS = (process.env.CARDS || '四合院,石头绿植园').split(',');
const ROOT = join(process.cwd(), 'tests', 'out', 'fx-switch-e2e');
mkdirSync(ROOT, { recursive: true });

const args = ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs', '--disable-http-cache'];
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });

async function diffShots(page, bufA, bufB) {
  const b64a = bufA.toString('base64'), b64b = bufB.toString('base64');
  try {
    return await page.evaluate(async ({ a, b }) => {
      const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + src; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const cv = document.createElement('canvas');
      cv.width = Math.min(ia.width, ib.width); cv.height = Math.min(ia.height, ib.height);
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      const grab = (img) => { ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height); return ctx.getImageData(0, 0, cv.width, cv.height).data; };
      const da = grab(ia), db = grab(ib);
      let diff = 0;
      for (let i = 0; i < da.length; i += 4) {
        if (Math.abs(da[i] - db[i]) > 14 || Math.abs(da[i + 1] - db[i + 1]) > 14 || Math.abs(da[i + 2] - db[i + 2]) > 14) diff++;
      }
      return { changedPx: diff, totalPx: da.length / 4, pct: +(100 * diff / (da.length / 4)).toFixed(2) };
    }, { a: b64a, b: b64b });
  } catch (e) { return { err: String(e).slice(0, 120) }; }
}

for (const KEYWORD of CARDS) {
  const T0 = Date.now();
  const OUT = join(ROOT, KEYWORD);
  mkdirSync(OUT, { recursive: true });
  const consoleLines = [];
  const report = { card: KEYWORD, steps: [] };
  const page = await b.newPage({ viewport: { width: 1100, height: 700 } });
  page.on('console', (msg) => {
    const txt = `[${Date.now() - T0}ms][${msg.type()}] ${msg.text()}`;
    consoleLines.push(txt);
    if (/wb:(pattern|ordertex|skeleton|reveal|strategies|octree-fx|path)|图案|策略|重播|切换|失败|⚠|⛔|error/i.test(txt)) {
      console.log(`[${KEYWORD}]`, txt.slice(0, 220));
    }
  });
  page.on('pageerror', (err) => consoleLines.push(`[${Date.now() - T0}ms][pageerror] ${err.message}`));

  const shot = async (label) => {
    const f = join(OUT, `${label}.png`);
    let buf = null;
    for (let t = 0; t < 3 && !buf; t++) {
      try { buf = await page.screenshot({ type: 'png', timeout: 20000 }); }
      catch (e) { console.log(`[${KEYWORD}] screenshot 重试${t + 1}: ${String(e).slice(0, 80)}`); await page.waitForTimeout(1500); }
    }
    if (!buf) return { label, buf: null, f };
    writeFileSync(f, buf);
    return { label, buf, f };
  };

  const iframeState = async () => {
    try {
      const fr = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
      if (!fr) return { err: 'no-iframe' };
      return await fr.evaluate(() => {
        const out = {};
        try { const sk = window.__wbSkeleton; if (sk && sk.state) out.sk = sk.state(); } catch (e) { /* */ }
        try { const ot = window.__wbOrderTex; if (ot && ot.state) out.order = ot.state(); } catch (e) { /* */ }
        try { const fx = window.__wbOctreeFx; if (fx && fx.state) out.octree = fx.state(); } catch (e) { /* */ }
        try { const fp = window.__wbFxPanel; if (fp && fp.state) out.panel = fp.state(); } catch (e) { /* */ }
        return out;
      });
    } catch (e) { return { err: String(e).slice(0, 100) }; }
  };

  // ── 1. 打开模型 ──
  await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const card = page.locator('.showcase-card', { hasText: KEYWORD }).first();
  if ((await card.count()) === 0) {
    console.log(`[${KEYWORD}] 卡片不存在，跳过`);
    await page.close(); continue;
  }
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
  console.log(`[${KEYWORD}] 模型已打开，等待引擎就绪…`);

  // ── 2. 等就绪 + 等显形稳定（done 或 75s 封顶）──
  let ready = false, settled = false;
  for (let i = 0; i < 150; i++) {
    await page.waitForTimeout(500);
    const st = await iframeState();
    const skDone = st.sk && (st.sk.done === true || st.sk.phase === 'L4');
    const ocDone = st.octree && st.octree.coarseReady && st.octree.count > 0 && st.octree.progress >= 0.99;
    if (!ready && ((st.sk && st.sk.count > 0) || (st.octree && st.octree.coarseReady))) {
      ready = true; console.log(`[${KEYWORD}] 引擎就绪 @${Date.now() - T0}ms`);
    }
    if (ready && (skDone || ocDone)) { settled = true; break; }
  }
  console.log(`[${KEYWORD}] ready=${ready} settled=${settled} @${Date.now() - T0}ms`);
  const s0 = await shot('S0-baseline');
  const st0 = await iframeState();
  report.steps.push({ step: 'S0-baseline', state: st0 });

  // ── 3. 真实点击序列 ──
  const CLICKS = ['ring', 'shape:star', 'shape:heart'];
  let prev = s0;
  const fr = () => page.frames().find((f) => /supersplat-viewer26/.test(f.url()));

  for (let i = 0; i < CLICKS.length; i++) {
    const key = CLICKS[i];
    let clickErr = null;
    try {
      const f = fr();
      // pop 已打开则不再点 #wb-fx-btn（再点会收起 ⇒ 后续选择器点不到）
      const open = await f.evaluate(() => {
        const p = document.getElementById('wb-fx-pop');
        return !!(p && p.classList.contains('wb-fx-open'));
      });
      if (!open) {
        try { await f.click('#wb-fx-btn', { timeout: 4000, force: true }); }
        catch (e1) { await f.evaluate(() => { const b = document.getElementById('wb-fx-btn'); if (b) b.click(); }); }
      }
      await f.waitForSelector('#wb-fx-pop button[data-fx]', { timeout: 4000 });
      // force=true：面板有位移动画，常规可点性检查会一直等「稳定」而超时
      try {
        await f.click(`#wb-fx-pop button[data-fx="${key}"]`, { timeout: 5000, force: true });
      } catch (e2) {
        await f.evaluate((k) => {
          const b = document.querySelector(`#wb-fx-pop button[data-fx="${k}"]`);
          if (b) b.click(); else throw new Error('button-missing:' + k);
        }, key);
      }
    } catch (e) { clickErr = String(e).slice(0, 160); }
    await page.waitForTimeout(6000);                                     // 覆盖 1.5s 回填 + 余量
    const s = await shot(`S${i + 1}-${key.replace(/[^a-z:]/gi, '')}`);
    const d = await diffShots(page, prev.buf, s.buf);
    const st = await iframeState();
    report.steps.push({ step: `S${i + 1}-click:${key}`, clickErr, diff: d, state: {
      sk: st.sk ? { phase: st.sk.phase, done: st.sk.done, revealK: st.sk.revealK } : null,
      order: st.order ? { strategy: st.order.strategy, texGen: st.order.texGen ?? st.order.genCount ?? null } : null,
      octree: st.octree ? { modeKey: st.octree.modeKey, mode: st.octree.mode, progress: st.octree.progress } : null,
      panel: st.panel ? { strategy: st.panel.strategy, error: st.panel.error } : null,
    } });
    console.log(`[${KEYWORD}] 点击 ${key} ⇒ clickErr=${clickErr || '无'} 像素变化=${JSON.stringify(d)}`);
    prev = s;
    // 面板保持打开也行；下一次点击会先点 #wb-fx-btn（若已开则收起）——所以再点一次展开
  }

  writeFileSync(join(OUT, 'console.log'), consoleLines.join('\n'));
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  const summary = report.steps.filter((s) => s.diff).map((s) => `${s.step}: ${s.diff.pct ?? s.diff.err}%`);
  console.log(`\n===== [${KEYWORD}] 摘要 =====\nready=${ready} settled=${settled}\n${summary.join('\n')}\n`);
  await page.close();
}

await b.close();
console.log('DONE');
