#!/usr/bin/env node
/**
 * _check-mobile-dom-refs.mjs —— 手机端 H5「引用了不存在的元素 id」扫描器
 *
 * 用法： node scripts/_check-mobile-dom-refs.mjs
 *
 * ══ 为什么要有它 ════════════════════════════════════════════════════
 *   手机端页面大量采用「面板 HTML 由 JS 字符串拼出来，再 querySelector 接线」的写法：
 *       subBody.innerHTML = '...<button id="frameGo">...';
 *       subBody.querySelector('#frameGo').addEventListener(...)
 *   这两段之间**没有任何编译期约束**。只要 id 拼错一个字母、或改 HTML 时漏改接线，
 *   querySelector 就返回 null ⇒ `null.addEventListener` 抛 TypeError ⇒
 *   整个模块的初始化在半路中断，**后面的按钮全部失效**。
 *
 *   这与 parseModelId「只调用未定义」是同一类病：不红屏、不报错（异常在回调里）、
 *   只是"这个按钮点了没反应"。语法闸同样抓不到（编译期完全合法）。
 *
 * ══ 做法 ════════════════════════════════════════════════════════════
 *   定义集 = HTML 里的 id="xxx"  ∪  JS 字符串里拼出来的 id="xxx" / id=\"xxx\"
 *   引用集 = getElementById('xxx') / querySelector('#xxx') / querySelectorAll('#xxx')
 *   差集   = 引用了但文件里没有任何地方产出这个 id ⇒ 必为 null
 *
 * ⚠ 启发式扫描：跨文件定义的 id（父页面 index.html 引用 iframe 内的元素）会误报，
 *   输出为「疑似」，需人工确认。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(ROOT, 'mobile-apps', 'capacitor-app', 'www');

const files = readdirSync(WWW).filter((f) => f.endsWith('.html')).sort();
let suspects = 0;

for (const f of files) {
  const src = readFileSync(join(WWW, f), 'utf8');

  // ── 定义集 ────────────────────────────────────────────────────────
  const defined = new Set();
  // ① 静态 HTML： id="xxx" / id='xxx' / id=xxx
  for (const m of src.matchAll(/\bid\s*=\s*(["'])([^"']+)\1/g)) defined.add(m[2]);
  for (const m of src.matchAll(/\bid\s*=\s*([A-Za-z_$][\w$-]*)\s*(?:>|\s)/g)) defined.add(m[1]);
  // ② JS 字符串里拼出来的： id=\"xxx\"  /  id='xxx'  /  'id="xxx"'
  for (const m of src.matchAll(/id\s*=\\?["']([A-Za-z_$][\w$-]*)\\?["']/g)) defined.add(m[1]);
  // ③ 动态赋值： el.id = 'xxx'
  for (const m of src.matchAll(/\.id\s*=\s*['"]([^'"]+)['"]/g)) defined.add(m[1]);

  // ── 引用集（只收字面量，动态拼接的 '#foo' + x 跳过）────────────────
  const refs = new Map();   // id -> [行号]
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const add = (id) => {
      if (!/^[A-Za-z_$][\w$-]*$/.test(id)) return;
      if (!refs.has(id)) refs.set(id, []);
      refs.get(id).push(i + 1);
    };
    for (const m of line.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1]);
    for (const m of line.matchAll(/querySelector(?:All)?\(\s*['"]#([A-Za-z_$][\w$-]*)['"]\s*\)/g)) add(m[1]);
  });

  // ── 差集 ──────────────────────────────────────────────────────────
  const missing = [...refs.entries()]
    .filter(([id]) => !defined.has(id))
    .sort((a, b) => a[1][0] - b[1][0]);
  if (missing.length) {
    console.log(`\n⚠ ${f}`);
    for (const [id, ls] of missing) {
      suspects++;
      console.log(`   #${id}  引用行: ${ls.slice(0, 4).join(', ')}${ls.length > 4 ? ' …' : ''}`);
    }
  }
}

console.log('\n' + '─'.repeat(60));
if (suspects === 0) {
  console.log(`✅ 未发现「引用了不存在的元素 id」（${files.length} 个 HTML 已扫描）`);
} else {
  console.log(`⚠ ${suspects} 处疑似，需人工确认（跨文件/iframe 场景可能误报）`);
}
process.exit(0);
