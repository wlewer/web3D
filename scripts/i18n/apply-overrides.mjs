#!/usr/bin/env node
/**
 * 把人工定稿的高频文案写进翻译缓存（source=human，最高优先级）
 *
 * 数据：scripts/i18n/ui-overrides*.json（按"源码真实调用频次"取的高频标签 + 全部粘词/垃圾条目）
 * 目的：机器通道（本地 NLLB / TMT）负责长尾，**状态栏/表头/按钮**这类天天露脸的词由人工兜住。
 *
 * 用法：node scripts/i18n/apply-overrides.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadCache, saveCache } from './engine.mjs';

const APPLY = process.argv.includes('--apply');
const dir = path.resolve('scripts/i18n');
const files = fs.readdirSync(dir).filter((f) => /^ui-overrides.*\.json$/.test(f)).sort();
const merged = {};
for (const f of files) Object.assign(merged, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

const cache = loadCache();
const ui = (cache.namespaces['ui-data'] = cache.namespaces['ui-data'] || {});
const missingKeys = [];
const missingLangs = [];
let applied = 0;
let created = 0;

for (const [zh, langs] of Object.entries(merged)) {
  // 定稿表允许"新增字典条目"：像 actionTextMap 这种把中文当常量写死的地方，
  // 源码里没有 tf('…') 字面量、dict-extend 抓不到，但运行时仍会按中文原文查表。
  if (!ui[zh]) { ui[zh] = { source: 'human' }; created += 1; }
  for (const [lang, val] of Object.entries(langs)) {
    if (!val || !String(val).trim()) { missingLangs.push(`${zh}/${lang}`); continue; }
    if (APPLY) {
      ui[zh][lang] = String(val).trim();
      ui[zh].source = 'human';
    }
    applied += 1;
  }
}

console.log(`定稿条目 ${Object.keys(merged).length}，写入 ${applied} 条（${files.join(', ')}）${created ? `，新增字典键 ${created} 个` : ''}`);
if (missingKeys.length) {
  console.log(`⚠️ 字典里没有这些键（拼写不符或源码未使用）：\n  ${missingKeys.join('\n  ')}`);
}
if (missingLangs.length) console.log(`⚠️ 缺译文：${missingLangs.join(', ')}`);
if (APPLY) { saveCache(cache); console.log('✅ 已写盘'); } else console.log('（试运行：加 --apply 才写盘）');
