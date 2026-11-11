/**
 * 后端固定文案抽取：扫描 backend/app 下所有中文 HTTPException detail / message 字面量
 * → 生成/更新 backend/app/locales/zh-CN.json（真源清单，按中文原文为 key）
 *
 * 用法：node scripts/i18n/backend-extract.mjs
 * 只增不删：已有的译文条目保留，新增文案自动追加（值为 null 表示待翻译）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT } from './engine.mjs';

const APP_DIR = path.join(WEB_ROOT, 'backend/app');
const OUT_DIR = path.join(WEB_ROOT, 'backend/app/locales');
const OUT_FILE = path.join(OUT_DIR, 'zh-CN.json');

const HAN = /[\u4e00-\u9fff]/;

// 命令行参数：--include-messages 才抽取 dict 形式 {"message": "中文"}（巡回诊断类默认不抽）
const argv = Object.fromEntries(
  process.argv.slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, v = 'true'] = a.replace(/^--/, '').split('=');
      return [k, v];
    }),
);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__pycache__' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.py')) out.push(p);
  }
  return out;
}

/** 从一行源码里提取 detail=/message= 的字符串字面量（支持 f"" / "" / ''） */
function extractStrings(line, includeMessages = false) {
  const found = [];
  // 1) 关键字参数/赋值：detail="..." / message=f"..."
  const re = /(?:detail|message)\s*=\s*(f?)("([^"\\]|\\.)*"|'([^'\\]|\\.)*')/g;
  let m;
  while ((m = re.exec(line))) {
    let raw = m[2].replace(/^[f]?["']/, '');
    raw = raw.slice(0, -1);
    found.push(raw);
  }
  // 2) 字典字面量：{"message": "中文"}（成功响应提示）—— 仅 --include-messages 时抽取：
  //    后端 dict 里还有大量巡检/诊断类文案，默认混进来会拉低"用户可见文案"的翻译覆盖率。
  if (includeMessages) {
    const dict = /["'](?:message|detail|msg)["']\s*:\s*["']([^"']*[\u4e00-\u9fff][^"']*)["']/g;
    while ((m = dict.exec(line))) {
      found.push(m[1]);
    }
  }
  return found;
}

const INCLUDE_MESSAGES = argv['include-messages'] === 'true';
const texts = new Map(); // 中文原文 → 出现次数

/**
 * 过滤 f-string 截断产生的代码残片（如 ".{src_ext.lstrip('.')} 不是支持的 3D 格式。"）。
 * 真正的文案里只会出现完整的 {name} 占位，不会出现半角括号/方括号。
 */
function isCleanText(s) {
  if (/[()[\]]/.test(s)) return false;
  const open = (s.match(/\{/g) || []).length;
  const close = (s.match(/\}/g) || []).length;
  if (open !== close) return false;
  if (/\{[^}]*[.\s(]/.test(s)) return false; // {xxx.yyy(...)} 这类表达式残片
  return true;
}

for (const file of walk(APP_DIR)) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line) => {
    if (!HAN.test(line)) return;
    if (line.trimStart().startsWith('#')) return; // 跳过注释
    for (const s of extractStrings(line, INCLUDE_MESSAGES)) {
      if (!HAN.test(s)) continue;
      const key = s.replace(/\s+/g, ' ').trim();
      if (!key || key.length > 200) continue;
      if (!isCleanText(key)) continue;
      texts.set(key, (texts.get(key) || 0) + 1);
    }
  });
}

fs.mkdirSync(OUT_DIR, { recursive: true });
let existing = { version: 1, _comment: '', entries: {} };
if (fs.existsSync(OUT_FILE)) {
  try { existing = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')); } catch { /* 重建 */ }
}
existing.entries ||= {};
existing.version = 1;
existing._comment = '后端固定文案真源（中文原文为 key）。由 scripts/i18n/backend-extract.mjs 抽取，backend-sync.mjs 补齐多语言。运行时若某条缺失，接口回落中文，不影响功能。';

let added = 0;
const REBUILD = argv.rebuild === 'true';
if (REBUILD) {
  // 按本次扫描结果**重建**：删掉已不存在的条目（旧实现只增不删，会把历史噪声永久留下）
  const next = {};
  for (const [text] of texts) {
    next[text] = existing.entries[text] || {};
    next[text]._hits = texts.get(text);
  }
  const removed = Object.keys(existing.entries).length - Object.keys(next).length;
  existing.entries = next;
  console.log(`[rebuild] 保留 ${Object.keys(next).length} 条，移除 ${removed} 条历史噪声`);
} else {
  for (const [text] of texts) {
    if (!existing.entries[text]) { existing.entries[text] = { _hits: texts.get(text) }; added += 1; }
    else existing.entries[text]._hits = texts.get(text);
  }
}

// 稳定排序，便于 diff
const sorted = Object.fromEntries(Object.entries(existing.entries).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
existing.entries = sorted;
fs.writeFileSync(OUT_FILE, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');

console.log(`扫描到 ${texts.size} 条中文固定文案（新增 ${added} 条）→ ${path.relative(WEB_ROOT, OUT_FILE)}`);
