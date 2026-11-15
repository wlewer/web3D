#!/usr/bin/env node
/**
 * 既有译文清理（一次性/可重跑）
 *
 * 只做两件事，且都是"确定性修复"，不引入新译文：
 *   1) 归一化：HTML 实体泄漏（&nbsp; / &#160; / & #160; / U+00A0）、roa 前缀污染（>>por / porpor）
 *   2) 让位：修不好的（阿语重复词、非中日语种里的中文、照抄粘连英文、空值）**删掉该语种值**，
 *      运行时 dictLookup 会自动回落到 en-US —— 宁可显示英文，也不显示垃圾。
 *
 * 用法：node scripts/i18n/repair-cache.mjs [--apply]
 */
import fs from 'node:fs';
import { CACHE_FILE, loadCache, saveCache, stripBrand } from './engine.mjs';

const APPLY = process.argv.includes('--apply');
const cache = loadCache();
const ui = cache.namespaces?.['ui-data'] || {};
const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));
const LANGS = ['fr-FR', 'ru-RU', 'es-ES', 'ar-SA', 'ja-JP', 'de-DE', 'pt-BR', 'ko-KR'];

const jammedEn = (en) => {
  if (!en) return false;
  const stripped = String(en).replace(/[A-Z][a-z]+[0-9]*/g, '').replace(/[A-Z]{2,}/g, '');
  if (/[a-z][A-Z][a-z]/.test(stripped)) return true;
  return !/\s/.test(en) && /^[a-z]{10,}$/.test(en);
};

/** 确定性归一化：实体/前缀 → 干净文本 */
export function normalize(v) {
  let s = String(v);
  s = s.replace(/& ?#160;|&nbsp;/gi, ' ').replace(/\u00a0/g, ' ');
  s = s.replace(/^>>\s*(por|para)?\s*/i, '');              // 前缀污染
  s = s.replace(/^(?:por){2,}/i, '');
  s = s.replace(/\bporpor\b/gi, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\s+([:,.;!?])/g, '$1');                    // 空格 + 标点
  return s;
}

const stats = {};
const touch = (l, why) => {
  stats[l] = stats[l] || { fixed: 0, dropped: 0, why: {} };
  stats[l][why] = (stats[l][why] || 0) + 1;
};
const dropped = [];

for (const [zh, entry] of Object.entries(ui)) {
  if (!entry || typeof entry !== 'object') continue;
  const en = String(entry['en-US'] || '');
  for (const l of LANGS) {
    const raw = entry[l];
    if (!raw) continue;
    let v = String(raw);
    // 1) 归一化
    const nv = normalize(v);
    if (nv !== v) { entry[l] = nv; touch(l, 'fixed'); v = nv; }
    // 2) 判废
    let bad = '';
    if (!v) bad = 'empty';
    else if (l === 'ar-SA' && /(\S+)(\s+\1){2,}/.test(v)) bad = 'ar-repeat';
    else if (l !== 'ja-JP' && hasCJK(stripBrand(v))) bad = 'cjk';
    else if (jammedEn(en) && v === en) bad = 'echo-jam';
    else if (/^[^\p{L}\p{N}]+$/u.test(v)) bad = 'no-letter';
    if (bad) {
      delete entry[l];
      touch(l, 'dropped');
      dropped.push(`${l}\t${bad}\t${zh}\t${v.slice(0, 40)}`);
    }
  }
}

// 英文自身粘连：无法自动修，列出来交给 ui-overrides.json（人工定稿）
const enJam = Object.entries(ui).filter(([, e]) => jammedEn(String(e?.['en-US'] || ''))).map(([zh]) => zh);

console.log(APPLY ? '=== 已写入 translation-cache.json ===' : '=== 试运行（加 --apply 才写盘）===');
for (const [l, s] of Object.entries(stats)) {
  console.log(`${l}  归一化 ${String(s.fixed).padStart(4)}  置空(回落英文) ${String(s.dropped).padStart(4)}  ${JSON.stringify(s.why)}`);
}
console.log(`\n英文粘连待人工定稿 ${enJam.length} 条：`);
enJam.forEach((z) => console.log('  - ' + z));
fs.writeFileSync('shots/_repair_dropped.txt', dropped.join('\n'), 'utf8');
fs.writeFileSync('shots/_en_jam_keys.txt', enJam.join('\n'), 'utf8');

if (APPLY) { saveCache(cache); console.log('\n✅ 落盘完成'); }
