#!/usr/bin/env node
/**
 * 页面硬编码文案批量改造（保守、可回滚）
 *
 * 把 JSX 里写死的中文换成 `tf('中文原文')`，key 就是原文本身：
 *   <span>模型总数</span>            →  <span>{tf('模型总数')}</span>
 *   <Input placeholder="请输入名称"/> →  <Input placeholder={tf('请输入名称')} />
 *
 * 只处理两类安全位置，绝不碰代码逻辑：
 *   1) JSX 文本节点（>中文< 之间，且不含 { } < > 等表达式字符）
 *   2) 白名单属性：title/placeholder/alt/aria-label/label/description/tooltip
 * 跳过：注释、console/logger/throw 等技术性文案、已含 tf( 的行。
 *
 * 用法：
 *   node scripts/i18n/apply-ui.mjs --dir=src/web-frontend/src/admin/modules/model --dry
 *   node scripts/i18n/apply-ui.mjs --dir=src/web-frontend/src/admin/modules
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT } from './engine.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const DRY = argv.dry === 'true';
const ROOT = path.resolve(WEB_ROOT, argv.dir || 'src/web-frontend/src/admin');

const ATTRS = ['title', 'placeholder', 'alt', 'aria-label', 'label', 'description', 'tooltip'];
const HAN = /[\u4e00-\u9fff]/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '__tests__', 'tests'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.tsx') && !/\.(test|spec)\./.test(e.name)) out.push(p);
  }
  return out;
}

const quote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** 一行内：JSX 文本节点 → {tf('...')} */
function convertJsxText(line) {
  // >中文< ；中文段内不允许出现表达式/属性特征字符
  return line.replace(/>(\s*)([\u4e00-\u9fff][^<>{}"'`()=;,\n]*?)(\s*)</g, (m, pre, text, post) => {
    const t = text.trim();
    if (!t || !HAN.test(t) || t.length < 1) return m;
    return `>${pre}{tf(${quote(t)})}${post}<`;
  });
}

/** 一行内：纯中文模板字符串（不含 ${}）→ tf('...')，如 `保存成功` */
function convertTemplate(line) {
  const re = new RegExp('(?<![\\w.])`([^`$\\n]*[\\u4e00-\\u9fff][^`$\\n]*)`', 'g');
  return line.replace(re, (m, text) => {
    const t = text.trim();
    if (!t || t.includes('{') || t.includes('}')) return m;
    return `tf(${quote(t)})`;
  });
}

/** 一行内：对象值位置 title: '中文' / message.success('中文') → tf('...') */
function convertObjectValues(line) {
  const objRe = new RegExp(
    `(\\b(?:title|label|placeholder|description|text|tip|tooltip|message|content|okText|cancelText)\\s*:\\s*)(["'])([^"'\\n]*[\\u4e00-\\u9fff][^"'\\n]*)\\2`,
    'g',
  );
  let out = line.replace(objRe, (m, pre, _q, text) => {
    const t = text.trim();
    if (!t || t.includes('{') || t.includes('}')) return m;
    return `${pre}tf(${quote(t)})`;
  });
  const msgRe = new RegExp(
    `(\\bmessage\\.(?:success|error|warning|info|loading)\\s*\\(\\s*)(["'])([^"'\\n]*[\\u4e00-\\u9fff][^"'\\n]*)\\2`,
    'g',
  );
  out = out.replace(msgRe, (m, pre, _q, text) => {
    const t = text.trim();
    if (!t || t.includes('{') || t.includes('}')) return m;
    return `${pre}tf(${quote(t)})`;
  });
  return out;
}

/** 一行内：白名单属性="中文" → 属性={tf('...')} */
function convertAttrs(line) {
  let out = line;
  for (const attr of ATTRS) {
    // 负向后顾 (?<![\w.])：只认 JSX 属性位置，避免把 target.alt = '...' 这类对象赋值改坏
    const re = new RegExp(`(?<![\\w.])(${attr}\\s*=\\s*)(["'])([^"'\\n]*[\\u4e00-\\u9fff][^"'\\n]*)\\2`, 'g');
    out = out.replace(re, (m, pre, _q, text, offset, whole) => {
      const t = text.trim();
      if (!t || t.includes('{') || t.includes('}')) return m;
      // 参数/解构默认值（前面是 , 或 ( 或 空白+标识符列表）不能用 {tf(...)}，直接 tf(...)
      const before = String(whole).slice(0, offset).trimEnd();
      const prev = before.slice(-1);
      // 参数/解构默认值（pre 形如 `title = `，等号前有空格）不能用 {tf(...)}；JSX 属性 `title=` 不算
      const isParamDefault = /\s=\s*$/.test(pre) || [',', '(', '[', ':'].includes(prev);
      return `${pre}${isParamDefault ? '' : '{'}tf(${quote(t)})${isParamDefault ? '' : '}'}`;
    });
  }
  return out;
}

const IMPORT_LINE = "import { tf } from '@/i18n/dict';";
let totalFiles = 0;
let totalHits = 0;
const changed = [];

for (const file of walk(ROOT)) {
  const raw = fs.readFileSync(file, 'utf8');
  if (!HAN.test(raw)) continue;
  const lines = raw.split('\n');
  let hits = 0;

  const next = lines.map((line, idx) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return line;

    // ★ 跨行 JSX 文本节点（格式化后常见）：
    //      <Button>
    //        设置列
    //      </Button>
    //   本行是纯中文文本，且上一行以 '>' 结尾、下一行以 '<' 开头 ⇒ 包成 {tf('…')}
    //   （逐行规则 `>中文<` 匹配不到，这里补一条）
    const pure = line.trim();
    if (idx > 0 && idx < lines.length - 1 && /^[\u4e00-\u9fff][^<>{}"'`()=;,|]*$/.test(pure)) {
      const prevEnd = lines[idx - 1].trimEnd();
      const nextStart = lines[idx + 1].trimStart();
      if (prevEnd.endsWith('>') && nextStart.startsWith('<')) {
        return line.replace(pure, `{tf(${quote(pure)})}`);
      }
    }
    if (/console\.(log|warn|error|debug|info)/.test(line)) return line;
    if (/logger\./.test(line)) return line;
    if (/throw new Error\(/.test(line)) return line;
    // 注意：不再"行内含 tf( 就整行跳过"——同一行常另有未改造文案（如 `{tf('x')} 立即巡检`），
    // 交给下面的精确正则处理即可（正则只匹配 JSX 文本/属性值，不会动 tf('…') 内的字符串）。
    if (!HAN.test(line)) return line;
    // 跳过「HTML/SVG 字符串」与「对象属性赋值」—— 这些不是 JSX，改了会坏
    if (/encodeURIComponent|innerHTML|<svg|data:image/.test(line)) return line;
    if (/['"]\s*</.test(line)) return line; // 字符串里拼 HTML/SVG（'<div>…'）不是 JSX

    let l = convertTemplate(line);
    l = convertAttrs(l);
    l = convertObjectValues(l);
    l = convertJsxText(l);
    if (l !== line) hits += 1;
    return l;
  });

  if (hits === 0) continue;

  let out = next.join('\n');
  // 补 import（放在最后一条 import 之后）
  if (!out.includes("from '@/i18n/dict'")) {
    const arr = out.split('\n');
    let last = -1;
    for (let i = 0; i < Math.min(arr.length, 120); i += 1) {
      const t = arr[i].trim();
      if (/^import .*;$/.test(t) || /^\} from '.+';$/.test(t)) last = i;
    }
    if (last >= 0) arr.splice(last + 1, 0, IMPORT_LINE);
    else arr.unshift(IMPORT_LINE);
    out = arr.join('\n');
  }


  totalFiles += 1;
  totalHits += hits;
  changed.push(`${String(hits).padStart(4)} 行  ${path.relative(WEB_ROOT, file)}`);
  if (!DRY) fs.writeFileSync(file, out, 'utf8');
}

console.log(`\n=== 页面文案改造${DRY ? '（dry-run，未写盘）' : ''} ===`);
console.log(`文件 ${totalFiles} 个 / 命中 ${totalHits} 行`);
changed.slice(0, Number(argv.top || 15)).forEach((c) => console.log(`  ${c}`));
if (changed.length > Number(argv.top || 15)) console.log(`  … 其余 ${changed.length - Number(argv.top || 15)} 个文件`);
if (DRY) console.log('\n确认无误后去掉 --dry 再跑一次。');
