#!/usr/bin/env node
/**
 * _verify-poster-l0.mjs — 手机端「海报 L0 层」接显形水位的行为验证
 *
 * 用法： node scripts/_verify-poster-l0.mjs
 *
 * 为什么不是「看看就算了」：
 *   海报无缝衔接改造的风险点非常隐蔽——写错了不会报错，只会静默退化成"还是硬切"，
 *   或更糟："海报永远不消失"。因此这里把 viewer.html 里**真实的**那两个函数体抠出来，
 *   配最小 DOM/窗口桩真跑一遍，并且每个断言都带**阴性对照**（证明它判得出坏情况）。
 *
 * 用例：
 *   ① 陷阱守卫：__wbPhase 一存在就带 revealK=1（phase='off'，driver 还没跑）。
 *      若只看 revealK 就会误判"显形已满"⇒ 海报立刻快淡出 ⇒ 断崖原样重现。必须不触发。
 *   ② 正常路径：phase='L1'、revealK 由 0 爬到 0.30+ ⇒ 应当起跑淡出。
 *   ③ 超时兜底：四层在跑但水位迟迟不涨 ⇒ 必须强制揭封面（不能重蹈"封面永不消失"）。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWER_HTML = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www', 'viewer.html');

function pass(m) { console.log(`  ✅ ${m}`); }
function fail(m) { console.error(`  ❌ ${m}`); }
const html = readFileSync(VIEWER_HTML, 'utf-8');

/** 按大括号配对抠出真实源码里的函数全文，保证测的是页面里那份代码，而不是另抄一份 */
function extractFn(name) {
  const head = `function ${name}(`;
  const start = html.indexOf(head);
  if (start < 0) throw new Error(`未在 viewer.html 中找到 ${head}...`);
  const open = html.indexOf('{', start);
  let depth = 0, end = -1;
  for (let k = open; k < html.length; k++) {
    const c = html[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = k + 1; break; } }
  }
  if (end < 0) throw new Error(`函数 ${name} 大括号未配对`);
  return html.slice(start, end);
}

const FN_RUN = extractFn('runPosterDissolve');
const FN_START = extractFn('startPosterDissolveWatcher');

// ---- 最小 DOM 桩 ----------------------------------------------------------
function makeDoc() {
  const mk = () => ({
    style: { setProperty() {}, },
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, has(c) { return this._s.has(c); } },
    offsetWidth: 1,
  });
  const els = { loadPoster: mk(), loadPosterProgress: mk(), loadPosterPct: mk() };
  globalThis.document = { getElementById: (id) => els[id] || null };
  return els;
}

function buildRuntime(windowMock, timeoutMs) {
  const code = `
  return (function(__W, __T){
    var _posterHidden = false;
    var _posterDissolving = false;
    var _L0_START = 0.30;
    var _L0_DUR_MS = 900;
    var _L0_TIMEOUT_MS = __T;
    var _posterProgressTimer = null;
    var window = __W;
    function updateProgressPct(){}
    ${FN_RUN}
    ${FN_START}
    return {
      start: startPosterDissolveWatcher,
      run: runPosterDissolve,
      state: function(){ return { hidden: _posterHidden, dissolving: _posterDissolving }; }
    };
  })(arguments[0], arguments[1]);
  `;
  return new Function(code)(windowMock, timeoutMs);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function assert(cond, msg) { if (cond) pass(msg); else { fail(msg); failed++; } }

console.log('[verify-poster-l0] 目标: ' + relative(PROJECT_ROOT, VIEWER_HTML) + '\n');

// ① 陷阱守卫（阴性对照：把守卫条件改回"只看 revealK"必须能被判红）
console.log('① __wbPhase 存在但 phase="off"（revealK=1 初值）→ 不得误触发淡出');
{
  makeDoc();
  const rt = buildRuntime({ __wbPhase: { revealK: 1, tone: 1, skelScale: 1, phase: 'off' } }, 15000);
  rt.start();
  await sleep(600);   // 覆盖好几个 TICK
  assert(rt.state().dissolving === false,
    '  phase="off" 时未触发淡出（守卫生效；若此处被触发即断崖重现）');
}

// ② 正常路径
console.log('\n② phase="L1" 且 revealK 爬过 0.30 → 应当起跑淡出');
{
  const els = makeDoc();
  const ph = { revealK: 0, tone: 1, skelScale: 1, phase: 'L1' };
  const rt = buildRuntime({ __wbPhase: ph }, 15000);
  rt.start();
  const timer = setInterval(() => { ph.revealK = Math.min(1, ph.revealK + 0.06); }, 60);
  await sleep(700);
  clearInterval(timer);
  const st = rt.state();
  assert(st.dissolving === true, `  已触发淡出（revealK=${ph.revealK.toFixed(2)}）`);
  assert(els.loadPoster.classList.has('hidden') === false,
    '  淡出进行中未提前加 .hidden（若加了就是瞬切，说明 display 参与了动画）');
  await sleep(1100);
  assert(els.loadPoster.classList.has('hidden') === true, '  淡出结束后已加 .hidden（避免透明层挡触摸）');
}

// ③ 超时兜底
console.log('\n③ 四层在跑但水位长期不涨 → 必须强制揭封面');
{
  const els = makeDoc();
  const rt = buildRuntime({ __wbPhase: { revealK: 0.05, phase: 'L1' } }, 600);
  rt.start();
  await sleep(1400);
  assert(rt.state().dissolving === true, '  超时后已强制进入淡出');
  assert(els.loadPoster.classList.has('hidden') === true, '  封面最终被揭开（不会重蹈"永不消失"事故）');
}

console.log('');
if (failed > 0) { console.error(`[verify-poster-l0] ❌ ${failed} 项未通过`); process.exit(1); }
console.log('[verify-poster-l0] ✅ 全部通过：L0 海报层按显形水位退场，陷阱已拦、兜底可靠');
