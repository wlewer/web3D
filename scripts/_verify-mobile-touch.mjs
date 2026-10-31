#!/usr/bin/env node
/**
 * _verify-mobile-touch.mjs — 移动端触摸手势的 A/B 行为级取证
 *
 * 【调查结论先行（这点很重要）】
 *   最初的假设是「canvas 缺 touch-action ⇒ 浏览器抢手势 ⇒ pointercancel ⇒ 转一半卡住」。
 *   A/B 对照把假设证伪了：**即使完全不加任何东西，canvas computed touch-action 也是 none**
 *   —— 因为 index.css 第 5~9 行有全局守卫 `* { margin:0; padding:0; touch-action: none; }`。
 *   所以本轮真正的改动不是"补一份 touch-action"（那会形成第二份事实，违反红线），
 *   而是：① 补上 A/B 实测确实缺失的 overscroll-behavior；
 *        ② 给 index.css 那道守卫加**运行时漂移监测**（这种回归桌面 headless 看不出来）。
 *
 * 【本脚本验什么】
 *   ① 手指事件序列是否完整到达 canvas（down→move→up，cancel 必须为 0）
 *   ② overscroll-behavior 的 A/B 差异（?wbtouch=0 为对照组，必须真的回退到 auto）
 *   ③ ★ 阴性对照：人为把 canvas 的 touch-action 改坏 ⇒ 守卫必须报 lost(...) 并告警
 *
 * 【红线】本脚本只读不写，不修改任何源文件。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
// 默认挑 www/models 里最小的模型：本脚本验的是**手势是否到达 canvas**，
// 与模型大小无关；小模型能把四组加载的等待时间压掉一大半。
const MODEL = process.argv[2] || 'models/robot-head.spz';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream', '.ply': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const f = join(WWW, p);
    if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
    res.end(await readFile(f));
  } catch { res.writeHead(500); res.end('500'); }
});

const PORT = 8613;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runCase(browser, { key, name, query }) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });
  const page = await ctx.newPage();
  const url = `http://127.0.0.1:${PORT}/viewer.html?content=/${MODEL}${query}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  //   ★★ 关键教训：判断"手指能不能点到 canvas"必须用 elementFromPoint 实测，不能猜。
  //      .load-poster 是 z-index:9999 的全屏层，只有 .hidden 的 display:none 才让它退出
  //      命中测试；淡出过程中（opacity 1→0）它**全程仍然拦着**——这是设计如此
  //      （viewer.html 淡出结束后才 add('hidden')，注释写明"避免透明层挡触摸"）。
  //      若将来有人改成"只淡出不隐藏"，这里会立刻变红，正是我们要的保护。
  //   ★★ 关键教训（本轮最大收获）：判断"手指能不能点到 canvas"必须用 elementFromPoint 实测。
  //      不能猜，也不能只看 opacity/class —— 曾发现引擎原生封面 #poster 被运行期改成
  //      display:block/opacity:1/pointer-events:auto 压在 canvas 之上，成为一堵
  //      **看不见却吃掉全部手指操作**的透明墙（详见 viewer.html 的 wbPosterGuard 注释）。
  const CX = 195, CY = 420;
  // 等自研封面 #loadPoster 走完 L0 淡出（它对组都一样快；对照组也要等到同一时刻才公平）
  await page.waitForFunction(
    () => { const p = document.getElementById('loadPoster'); return p && p.classList.contains('hidden'); },
    { timeout: 40000 }).catch(() => {});

  const hit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    const p = document.getElementById('loadPoster');
    return {
      centerHit: el ? (el.id || el.tagName) : null,
      posterCls: p ? p.className : 'no-poster',
      posterDisplay: p ? getComputedStyle(p).display : null,
    };
  }, [CX, CY]);
  await sleep(500);

  const css = await page.evaluate(() => {
    const c = document.getElementById('application-canvas');
    return {
      canvasTouchAction: c ? getComputedStyle(c).touchAction : null,
      htmlOverscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
      bodyOverscroll: getComputedStyle(document.body).overscrollBehaviorY,
      hasStyleTag: !!document.getElementById('wbTouchGuard'),
    };
  });

  // 探针挂在 document 捕获阶段 —— 记录所有 pointer 事件与其命中元素
  await page.evaluate(() => {
    window.__tp = { down: 0, up: 0, cancel: 0, move: 0, target: null };
    ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'].forEach((t) => {
      document.addEventListener(t, (e) => {
        window.__tp[t.replace('pointer', '')]++;
        if (t === 'pointerdown') {
          const el = e.target;
          window.__tp.target = el ? (el.id || el.tagName) : null;
        }
      }, { capture: true, passive: true });
    });
  });

  const cdp = await ctx.newCDPSession(page);
  const X = 195, Y0 = 640;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: X, y: Y0, id: 1 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: X, y: Y0 - i * 60, id: 1 }] });
    await sleep(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(400);

  const raw = await page.evaluate(() => ({ ...window.__tp, scrollY: Math.round(window.scrollY) }));
  const res = { ...raw, centerHit: hit.centerHit, posterCls: hit.posterCls, posterDisplay: hit.posterDisplay };

  console.log(`【${key}】${name}`);
  console.log(`  <style id="wbTouchGuard"> 存在     : ${css.hasStyleTag}`);
  console.log(`  canvas touch-action               : ${css.canvasTouchAction}   (由 index.css 的 *{} 提供)`);
  console.log(`  overscroll-behavior html/body     : ${css.htmlOverscroll} / ${css.bodyOverscroll}`);
  console.log(`  手指序列 down/move/up/cancel      : ${res.down}/${res.move}/${res.up}/${res.cancel}`);
  console.log(`  首个 pointerdown 命中             : ${res.target}`);
  console.log(`  滑动后 scrollY                    : ${res.scrollY}`);
  console.log(`  屏幕中心命中的元素             : ${res.centerHit}  (海报 class=${res.posterCls}, display=${res.posterDisplay})`);
  console.log('');

  await ctx.close();
  return { key, css, res };
}

async function main() {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();

  console.log('════ 移动端触摸手势：A/B 行为级取证 ════\n');

  const fixed = await runCase(browser, { key: '1', name: '修复组（默认）', query: '' });
  const nofix = await runCase(browser, { key: '0', name: '对照组（?wbtouch=0 停用 overscroll 修正）', query: '&wbtouch=0' });
  const noPoster = await runCase(browser, {
    key: '0p', name: '★ 阴性对照（?wbposter=0 停用 #poster 透明墙修正）', query: '&wbposter=0' });

  // ── 阴性对照 ────────────────────────────────────────────────────────────
  // 证明「手势守卫」不是在自说自话：人为把 canvas 的 touch-action 改坏，
  // 守卫必须识别出 lost 并告警。若这一步也报 ok ⇒ 守卫是假绿，整套防护作废。
  console.log('── 阴性对照：人为破坏 index.css 的手势守卫 ──');
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/viewer.html?content=/${MODEL}`, {
    waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!(window.__wbCheckTouchGuard), { timeout: 45000 }).catch(() => {});
  await sleep(3500);
  const before = await page.evaluate(() => window.__wbPerfQ && window.__wbPerfQ.touchGuard);

  await page.addStyleTag({ content: '#application-canvas { touch-action: auto !important; }' });
  await page.evaluate(() => window.__wbCheckTouchGuard && window.__wbCheckTouchGuard());
  const after = await page.evaluate(() => window.__wbPerfQ && window.__wbPerfQ.touchGuard);
  await ctx.close();

  console.log(`  破坏前 __wbPerfQ.touchGuard : ${before}`);
  console.log(`  破坏后 __wbPerfQ.touchGuard : ${after}`);
  console.log('');

  console.log('════ 结论 ════');
  let pass = true;
  const judge = (label, ok, detail) => { console.log(`  ${ok ? '✅' : '❌'} ${label}  ${detail}`); if (!ok) pass = false; };

  judge('屏幕中心可直接命中 canvas（无透明墙拦截）',
    fixed.res.centerHit === 'application-canvas', `centerHit=${fixed.res.centerHit}`);
  judge('首个 pointerdown 落在 canvas 上（相机控制器收得到）',
    fixed.res.target === 'application-canvas', `target=${fixed.res.target}`);
  judge('手指事件完整到达 canvas',
    fixed.res.down > 0 && fixed.res.move > 0 && fixed.res.up > 0,
    `down/move/up=${fixed.res.down}/${fixed.res.move}/${fixed.res.up}`);
  judge('滑动过程中零 pointercancel',
    fixed.res.cancel === 0, `cancel=${fixed.res.cancel}`);
  judge('★ 阴性对照：停用修正后 #poster 确实重新挡住（证明修复非巧合）',
    noPoster.res.centerHit === 'poster',
    `centerHit=${noPoster.res.centerHit}（修复组为 ${fixed.res.centerHit}）`);
  judge('canvas touch-action 守卫在位（源于 index.css 的 *{}）',
    fixed.css.canvasTouchAction === 'none', `${fixed.css.canvasTouchAction}`);
  judge('overscroll 修正在修复组生效、对照组确实回退（A/B 有差异）',
    (fixed.css.htmlOverscroll === 'none' || fixed.css.bodyOverscroll === 'none') &&
    nofix.css.htmlOverscroll !== 'none' && nofix.css.bodyOverscroll !== 'none',
    `修复=${fixed.css.htmlOverscroll}/${fixed.css.bodyOverscroll}  对照=${nofix.css.htmlOverscroll}/${nofix.css.bodyOverscroll}`);
  judge('★ 阴性对照：守卫能识别出被破坏的手势',
    before === 'ok' && typeof after === 'string' && after.indexOf('lost') === 0,
    `${before} → ${after}`);

  console.log('');
  console.log(pass ? '✅ 全部通过' : '❌ 有判据未通过');

  await browser.close();
  server.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
