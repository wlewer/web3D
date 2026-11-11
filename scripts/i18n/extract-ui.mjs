#!/usr/bin/env node
/**
 * 页面文案抽存量扫描（只读，不改代码）
 *
 * 目的：量化「组件里还硬编码着多少中文固定文案」，并给出按目录/文件的分布，
 *      为逐模块抽取 t.xxx 排优先级（不是一次性大爆炸重构）。
 *
 * 判定：.tsx/.ts 中出现的中文字符串字面量 / JSX 文本，排除注释、已走 t. 的、以及明显的日志/调试文案。
 *
 * 用法：node scripts/i18n/extract-ui.mjs [--dir=src/web-frontend/src] [--top=20]
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT } from './engine.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));

const ROOT = path.resolve(WEB_ROOT, argv.dir || 'src/web-frontend/src');
const TOP = Number(argv.top || 20);
const HAN = /[\u4e00-\u9fff]/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '__tests__', 'test', 'tests'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    // 语言包/字典自身不是"待翻译文案"，排除，避免统计虚高
    if (e.isDirectory()) { if (!/i18n$/.test(p.replace(/\\/g, '/'))) walk(p, out); }
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) out.push(p);
  }
  return out;
}

/** 去掉注释，保留结构 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (l.trimStart().startsWith('//') ? '' : l))
    .join('\n');
}

/** 判断是否"用户可见文案"（排除 console/logger/throw new Error 的技术性文案） */
function isUserFacing(line) {
  if (/console\.(log|warn|error|debug|info)/.test(line)) return false;
  if (/logger\.|logging\./.test(line)) return false;
  if (/throw new Error\(/.test(line)) return false;
  if (/^\s*\/\//.test(line)) return false;
  return true;
}

const files = walk(ROOT);
const rows = [];
let totalChars = 0;
let totalLines = 0;

for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  const code = stripComments(raw);
  if (!HAN.test(code)) continue;

  let chars = 0;
  let hits = 0;
  for (const line of code.split('\n')) {
    if (!HAN.test(line)) continue;
    if (!isUserFacing(line)) continue;
    // 已走 t.xxx / tf('…') / dictLookup 的行视为已接入
    if (/\bt\.[a-zA-Z0-9_.]+\s*[,)]/.test(line)) continue;
    if (/\btf\(/.test(line)) continue;
    if (/dictLookup\(/.test(line)) continue;

    const matches = line.match(/[\u4e00-\u9fff][^'"`<>{}\n]*/g) || [];
    const len = matches.reduce((a, s) => a + s.trim().length, 0);
    if (len > 0) { chars += len; hits += 1; }
  }
  if (hits > 0) {
    rows.push({ file: path.relative(WEB_ROOT, f), hits, chars });
    totalChars += chars;
    totalLines += hits;
  }
}

rows.sort((a, b) => b.chars - a.chars);

console.log(`\n=== 页面硬编码中文文案存量（只读扫描）===`);
console.log(`涉及文件：${rows.length} 个；待抽取行：${totalLines} 行；中文字符：${totalChars}\n`);
console.log(`Top ${Math.min(TOP, rows.length)} 文件（按字符数）：`);
for (const r of rows.slice(0, TOP)) {
  console.log(`  ${String(r.chars).padStart(6)} 字 / ${String(r.hits).padStart(4)} 行  ${r.file}`);
}

// 按一级目录汇总，便于排批次
const byDir = {};
for (const r of rows) {
  const rel = r.file.replace(/^src\/web-frontend\/src\//, '');
  const seg = rel.split('/').slice(0, 2).join('/');
  byDir[seg] ||= { chars: 0, files: 0 };
  byDir[seg].chars += r.chars;
  byDir[seg].files += 1;
}
console.log(`\n按目录：`);
Object.entries(byDir).sort((a, b) => b[1].chars - a[1].chars).slice(0, 12)
  .forEach(([d, v]) => console.log(`  ${String(v.chars).padStart(6)} 字 / ${v.files} 文件  ${d}`));
console.log('');
