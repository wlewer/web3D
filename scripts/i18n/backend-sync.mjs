#!/usr/bin/env node
/**
 * 后端固定文案多语言同步（本地优先）
 *
 * 真源：backend/app/locales/zh-CN.json（中文原文为 key）
 * 产出：backend/app/locales/{en-US,ja-JP,ko-KR}.json（entries: { 中文: 译文 }）
 * 命中顺序：已有译文 → 本地译文库(translation-cache, ns=backend) → 术语表 → 可选 provider（LLM/TMT）
 * 未命中的条目保留 null（后端运行时会回落中文），不阻塞任何请求。
 *
 * 用法：node scripts/i18n/backend-sync.mjs [--provider=auto|local|llm|tencent] [--langs=en-US,ja-JP] [--limit=N] [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  WEB_ROOT, loadGlossary, loadCache, saveCache, cacheGet, cacheSet, maskTerms, unmaskTerms, translateByGlossary,
} from './engine.mjs';
import { createTencentProvider } from './providers/tencent.mjs';
import { createLlmProvider } from './providers/llm.mjs';
import { createLocalMtProvider } from './providers/local-mt.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const DRY = argv.dry === 'true';

const DIR = path.join(WEB_ROOT, 'backend/app/locales');
const SRC = path.join(DIR, 'zh-CN.json');
const LANGS = (argv.langs ? String(argv.langs).split(',') : ['en-US', 'ja-JP', 'ko-KR']).map((s) => s.trim()).filter(Boolean);

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

const src = readJson(SRC, null);
if (!src?.entries) {
  console.error(`❌ 缺少真源 ${SRC}，请先跑 node scripts/i18n/backend-extract.mjs`);
  process.exit(1);
}
const keys = Object.keys(src.entries).filter((k) => hasCJK(k));

// --from=en-US：后端文案也走"英文源"（英→目标语质量更好）；英文译文取自 en-US.json
const FROM_EN = String(argv.from || '') === 'en-US';
let enEntries = {};
if (FROM_EN) {
  const enPath = path.join(DIR, 'en-US.json');
  if (fs.existsSync(enPath)) enEntries = JSON.parse(fs.readFileSync(enPath, 'utf8')).entries || {};
}
console.log(`后端固定文案真源 ${keys.length} 条`);

const glossary = loadGlossary();
const cache = loadCache();

// provider 选择（与前端同一套规则）
const name = String(argv.provider || 'auto');
const tencent = createTencentProvider();
const llm = createLlmProvider();
const localMt = createLocalMtProvider();
let provider = null;
if (name === 'tencent' && tencent.configured) provider = tencent;
else if (name === 'llm' && llm.configured) provider = llm;
else if (name === 'local-mt' && localMt.configured) provider = localMt;
else if (name === 'auto') provider = tencent.configured ? tencent : (llm.configured ? llm : (localMt.configured ? localMt : null));
console.log(provider ? `ℹ️ provider=${provider.name}` : 'ℹ️ 本地模式（缓存 + 术语表，零 API）');

const limit = Number(argv.limit || 0);

for (const lang of LANGS) {
  const outFile = path.join(DIR, `${lang}.json`);
  const prev = readJson(outFile, { version: 1, entries: {} });
  const entries = {};
  const stats = { total: keys.length, kept: 0, cache: 0, glossary: 0, api: 0, unresolved: 0 };
  const pending = [];

  for (const zh of keys) {
    const old = prev.entries?.[zh];
    // 骨架判定：值等于英文原文 ⇒ 是 seed 出来的占位，不是真译文，必须重翻
    const isSkeleton = Boolean(FROM_EN && old && enEntries[zh] && old === enEntries[zh]);
    if (typeof old === 'string' && old && old !== zh && !isSkeleton) { entries[zh] = old; stats.kept += 1; continue; }
    const cached = cacheGet(cache, 'backend', zh, lang);
    if (cached) { entries[zh] = cached; stats.cache += 1; continue; }
    const byGloss = translateByGlossary(zh, glossary, lang);
    if (byGloss) {
      entries[zh] = byGloss;
      cacheSet(cache, 'backend', zh, lang, byGloss, 'glossary');
      stats.glossary += 1;
      continue;
    }
    const srcText = FROM_EN ? (enEntries[zh] || zh) : zh;
    const skipMask = provider?.name === 'local-mt' || srcText !== zh;
    const { masked, map } = skipMask ? { masked: srcText, map: {} } : maskTerms(zh, glossary, lang);
    pending.push({ id: `b${pending.length}`, masked, map, zh });
  }

  const todo = limit > 0 ? pending.slice(0, limit) : pending;
  pending.slice(todo.length).forEach((p) => { entries[p.zh] = null; stats.unresolved += 1; });

  if (provider && todo.length) {
    try {
      process.env.I18N_SOURCE = (String(argv.from || 'zh-CN')).split('-')[0];
      const out = await provider.translate(todo.map((p) => ({ id: p.id, masked: p.masked })), lang, glossary);
      for (const item of todo) {
        const raw = out[item.id];
        const val = raw ? unmaskTerms(raw, item.map).replace(/\u2063/g, '').trim() : '';
        if (!val || val === item.zh) { entries[item.zh] = null; stats.unresolved += 1; continue; }
        entries[item.zh] = val;
        cacheSet(cache, 'backend', item.zh, lang, val, provider.name);
        stats.api += 1;
      }
    } catch (e) {
      console.warn(`  ⚠️ ${lang} 翻译失败：${e.message}`);
      todo.forEach((p) => { entries[p.zh] = null; stats.unresolved += 1; });
    }
  } else {
    todo.forEach((p) => { entries[p.zh] = null; stats.unresolved += 1; });
  }

  const payload = {
    version: 1,
    _comment: `后端固定文案 ${lang} 译文（key = 中文原文）。由 scripts/i18n/backend-sync.mjs 生成；缺失条目运行时会回落中文。`,
    entries,
  };
  if (!DRY) fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[${lang}] 共 ${stats.total} | 沿用 ${stats.kept} | 本地库 ${stats.cache} | 术语 ${stats.glossary} | API ${stats.api} | 未解决 ${stats.unresolved}`);
}

if (!DRY) {
  cache.usage ||= { chars: 0 };
  cache.usage.lastBackendRun = new Date().toISOString();
  saveCache(cache);
}
console.log(`\n本次 provider 用量：${provider ? provider.used : 0}${DRY ? '（dry-run 未写盘）' : ''}`);
