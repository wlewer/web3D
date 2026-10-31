#!/usr/bin/env node
/**
 * _check-mobile-undefined-fn.mjs —— 手机端 H5 内联脚本「调用了但没定义」扫描器
 *
 * 用法： node scripts/_check-mobile-undefined-fn.mjs
 *
 * ══ 为什么需要它（而不是靠语法闸）══════════════════════════════════════
 *   语法闸（_check-mobile-html-syntax.mjs）用的是 `new vm.Script(code)`，
 *   **只编译不执行**。而「函数只被调用、从未定义」在编译期是完全合法的 JS ——
 *   它只在**运行到那一行**时才炸 ReferenceError，而且是炸在事件回调里，
 *   页面表现仅仅是"点了没反应"，不报错、不红屏，是全项目最难自查的一类缺陷。
 *
 *   实例（2026-10-13）：create.html 的抓取面板调用 parseModelId()，但该函数
 *   从未定义 ⇒ 「解析」按钮点了完全没反应，抓取功能等于整个不可用。
 *   语法闸 31 段全绿，是**行为级验证**才把它抓出来的。
 *
 * ══ 降噪策略（否则误报会淹没真信号）══════════════════════════════════
 *   ① 先剥离块注释/行注释（"原 renderThemePanel 已删"这类注释不算调用）
 *   ② 再剥离字符串字面量（模板字符串里的 CSS `rgba(` / `translateX(` 不算）
 *   ③ 带 `.` 前缀的调用（CFG.getApiBase / window.alert）一律跳过
 *   ④ 关键字 + 宿主/内置对象 + 已知外链注入的全局 全部白名单
 *
 * ⚠ 输出是「疑似」清单，需要人工确认，不是硬性失败（启发式扫描必然有误报）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(ROOT, 'mobile-apps', 'capacitor-app', 'www');

/** JS 关键字：出现在 `if (` `for (` 这类位置，不是函数调用 */
const KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'new', 'else',
  'do', 'try', 'finally', 'case', 'delete', 'void', 'in', 'of', 'instanceof', 'await', 'async',
  'yield', 'super', 'this', 'var', 'let', 'const', 'throw', 'break', 'continue', 'with',
]);

/** 宿主环境 / 内置构造函数与全局函数 */
const HOST = new Set([
  'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Date', 'RegExp', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Promise', 'Symbol', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'console', 'document', 'window', 'localStorage', 'sessionStorage', 'navigator', 'location',
  'history', 'screen', 'fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'queueMicrotask', 'structuredClone',
  'URL', 'URLSearchParams', 'FormData', 'Blob', 'File', 'FileReader', 'XMLHttpRequest',
  'WebSocket', 'Image', 'Audio', 'alert', 'confirm', 'prompt', 'parseInt', 'parseFloat',
  'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'btoa', 'atob', 'performance', 'Intl', 'ArrayBuffer', 'Uint8Array', 'Uint16Array', 'Uint32Array',
  'Int8Array', 'Int32Array', 'Float32Array', 'Float64Array', 'DataView', 'TextEncoder',
  'TextDecoder', 'Reflect', 'Proxy', 'globalThis', 'eval', 'Event', 'CustomEvent',
  'MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'AbortController', 'MediaRecorder',
  'getComputedStyle', 'matchMedia', 'requestIdleCallback', 'Worker', 'Notification',
]);

/** 由外链 .js 注入到 window 上的本项目全局（跨文件定义，本文件看不到） */
const EXTERN = new Set([
  'CFG', 'AppConfig', 'LocalModels', 'EngineCore', 'DB', 'SQLite', 'showToast', 'humanErr',
  'esc', 'fmtSec', 'wait', 'api', 'openSubPage', 'renderGrid', 'migrateLegacyToken',
  'refreshConnBadge', 'ensureBackend', 'connBanner', 'openLocalViewer', 'closeLocalViewer',
  'cleanupLocalViewer', 'openSubPageById', 'pickViewer', 'buildViewerUrl', 'mergeModels', 'boot',
  'humanSize', 'getSavedPoster', 'getSavedCamera', 'getHardcodedCamera', 'markPoster',
  'isPosterBlack', 'fmtSize', 'viewerFor', 'fmtOf', 'openById', 'parseModelId', 'saveBlob',
  'doResolve', 'doDownload', 'pollFile', 'apiPost', 'renderInfo', 'estimateCount',
  'refreshGoDesc', 'readDuration', 'startUpload', 'poll', 'renderFrames', 'initFrameLogic',
  'initGrabLogic', 'initConvertLogic', 'renderGrabPanel', 'renderConvertPanel',
  'handleModuleClick', 'buildCard', 'renderStrip', 'appendCard', 'setupLazyObserver',
  'tryRestoreScroll', 'saveScrollState', 'detectModelFormat', 'resolveViewer', 'main',
  // 外链 coverage-engine.js 提供（video-guide.html 用）
  'CoverageEngine',
  // Promise 构造器回调的形参名（resolve/reject），扫描器按参数绑定时会漏掉部分写法
  'resolve', 'reject',
]);

/** 去掉注释与字符串字面量，剩下的才是"真代码" */
function strip(code) {
  let out = '', i = 0, n = code.length;
  let inBlock = false, inLine = false, inStr = null, inTpl = false, tplDepth = 0;
  while (i < n) {
    const c = code[i], c2 = code[i + 1];
    if (inBlock) { if (c === '*' && c2 === '/') { inBlock = false; i += 2; } else i++; continue; }
    if (inLine) { if (c === '\n') { inLine = false; out += '\n'; } i++; continue; }
    if (inStr) {
      if (c === '\\') { i += 2; continue; }
      if (c === inStr) inStr = null;
      i++; continue;
    }
    if (inTpl) {
      if (c === '\\') { i += 2; continue; }
      if (c === '`' && tplDepth === 0) { inTpl = false; i++; continue; }
      if (c === '$' && c2 === '{') { tplDepth++; i += 2; continue; }
      if (c === '}' && tplDepth > 0) { tplDepth--; i++; continue; }
      i++; continue;
    }
    if (c === '/' && c2 === '*') { inBlock = true; i += 2; continue; }
    if (c === '/' && c2 === '/') { inLine = true; i += 2; continue; }
    if (c === '"' || c === "'") { inStr = c; i++; continue; }
    if (c === '`') { inTpl = true; i++; continue; }
    out += c; i++;
  }
  return out;
}

const files = readdirSync(WWW).filter((f) => f.endsWith('.html')).sort();
let suspects = 0;

for (const f of files) {
  const src = readFileSync(join(WWW, f), 'utf8');
  const re = /<script(?![^>]*\bsrc=)(?![^>]*\btype=["'](?:module|application\/json|text\/template)[^"']*["'])[^>]*>([\s\S]*?)<\/script>/gi;
  let m, idx = 0;
  while ((m = re.exec(src))) {
    idx++;
    const code = strip(m[1]);
    if (!code.trim()) continue;

    // ── 已绑定的名字：函数声明 / 函数表达式 / 方法简写 / 参数 / var-let-const ──
    const bound = new Set();
    for (const d of code.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) bound.add(d[1]);
    for (const d of code.matchAll(/(?:var|let|const)\s+([A-Za-z_$][\w$]*)/g)) bound.add(d[1]);
    for (const d of code.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*function/g)) bound.add(d[1]);
    for (const d of code.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\(/g)) bound.add(d[1]);
    for (const d of code.matchAll(/function\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g)) {
      for (const p of d[1].split(',')) {
        const nm = p.trim().replace(/=[\s\S]*/, '').replace(/\.\.\./, '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) bound.add(nm);
      }
    }
    for (const d of code.matchAll(/\(([^)]*)\)\s*=>/g)) {
      for (const p of d[1].split(',')) {
        const nm = p.trim().replace(/=[\s\S]*/, '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) bound.add(nm);
      }
    }

    // ── 调用点：排除 `.foo(` 与 `new Foo(` 之外的裸调用 ──
    const calls = new Set();
    for (const c of code.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) calls.add(c[1]);

    const missing = [...calls].filter((n) => !bound.has(n) && !KEYWORDS.has(n) && !HOST.has(n) && !EXTERN.has(n));
    if (missing.length) {
      suspects += missing.length;
      console.log(`⚠ ${f} [内联#${idx}] 疑似调用但未定义: ${missing.join(', ')}`);
    }
  }
}

console.log('─'.repeat(60));
if (suspects === 0) {
  console.log(`✅ 未发现「调用但未定义」（${files.length} 个 HTML / 内联脚本已扫描）`);
} else {
  console.log(`⚠ ${suspects} 处疑似，需人工确认（启发式扫描有误报，请逐条看上下文）`);
}
process.exit(0);   // 疑似清单不做硬性失败，避免噪声卡住流水线
