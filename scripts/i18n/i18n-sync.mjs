#!/usr/bin/env node
/**
 * i18n 本地补全（local-first）——审计 / 导入 / 同步 / 统计
 *
 * 一句话：把「缺的译文」用「本地缓存 → 术语表 → (可选)机器翻译 API」补齐，
 * 结果写回本地语言包与 translation-cache.json，**运行时不依赖任何 API**。
 *
 * 用法（在 web3d 根目录）：
 *   node scripts/i18n/i18n-sync.mjs audit
 *   node scripts/i18n/i18n-sync.mjs seed-cache
 *   node scripts/i18n/i18n-sync.mjs sync [--langs=en-US,ja-JP] [--provider=auto|local|tencent] [--dry]
 *   node scripts/i18n/i18n-sync.mjs stats
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  NAMESPACES, loadLanguages, loadLangPack, flatten, pathKey, emitTs,
  loadGlossary, loadCache, saveCache, cacheGet, cacheSet, maskTerms, unmaskTerms, translateByGlossary,
  sameAsSourceIsValid,
} from './engine.mjs';
import { createTencentProvider } from './providers/tencent.mjs';
import { createLlmProvider } from './providers/llm.mjs';
import { createLocalMtProvider } from './providers/local-mt.mjs';

// ==================== 参数 ====================
const [, , cmd = 'audit', ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const DRY = argv.dry === 'true';

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));


function pickLanguages() {
  const all = loadLanguages().map((l) => l.code).filter((c) => c !== 'zh-CN');
  if (!argv.langs) return all;
  return String(argv.langs).split(',').map((s) => s.trim()).filter(Boolean);
}

function nsSourcePath(ns) { return path.join(ns.dir, ns.source[0]); }
function nsTargetPath(ns, lang) {
  const t = ns.targets?.[lang];
  return t ? path.join(ns.dir, t[0]) : null;
}

// ==================== audit ====================
async function audit() {
  const langs = pickLanguages();
  const cache = loadCache();
  console.log(`\n=== i18n 审计（真源：zh-CN）===`);
  let grand = { total: 0, missing: 0 };
  for (const ns of NAMESPACES) {
    const src = await loadLangPack(nsSourcePath(ns), ns.source[1]);
    if (!src) { console.log(`[${ns.id}] 缺少真源语言包`); continue; }
    const leaves = flatten(src);
    console.log(`\n[${ns.id}] ${ns.label} · 真源 ${leaves.length} 条`);
    for (const lang of langs) {
      const p = nsTargetPath(ns, lang);
      const tgt = p ? await loadLangPack(p, ns.targets[lang][1]) : null;
      if (!tgt) { console.log(`  ${lang}: 语言包不存在（待生成）`); continue; }
      const tgtMap = new Map(flatten(tgt).map((x) => [pathKey(x.path), x.value]));
      let missing = 0; const samples = [];
      let cached = 0;
      for (const leaf of leaves) {
        const k = pathKey(leaf.path);
        const v = tgtMap.get(k);
        const isMissing = v === undefined || (hasCJK(leaf.value) && v === leaf.value && !sameAsSourceIsValid(leaf.value, lang));
        if (isMissing) {
          missing += 1;
          if (samples.length < 3) samples.push(k);
          if (cacheGet(cache, ns.id, leaf.value, lang)) cached += 1;
        }
      }
      const extra = [...tgtMap.keys()].filter((k) => !leaves.some((l) => pathKey(l.path) === k));
      grand.total += leaves.length; grand.missing += missing;
      const pct = ((1 - missing / leaves.length) * 100).toFixed(1);
      console.log(`  ${lang}: 完整度 ${pct}%（缺 ${missing} 条${cached ? `，其中缓存可补 ${cached}` : ''}${extra.length ? `，多余 key ${extra.length}` : ''}）`);
      if (samples.length) console.log(`      例：${samples.join(', ')}`);
    }
  }
  console.log(`\n合计：${grand.total} 条词条，缺 ${grand.missing} 条`);
  const dup = Object.keys(cache.namespaces || {}).reduce((a, k) => a + Object.keys(cache.namespaces[k]).length, 0);
  console.log(`本地译文库：${dup} 条中文原文已缓存（含人工导入）\n`);
}

// ==================== seed-cache ====================
async function seedCache() {
  const cache = loadCache();
  const langs = pickLanguages();
  let n = 0;
  for (const ns of NAMESPACES) {
    const src = await loadLangPack(nsSourcePath(ns), ns.source[1]);
    if (!src) continue;
    const srcByPath = new Map(flatten(src).map((l) => [pathKey(l.path), l.value]));
    for (const lang of langs) {
      const p = nsTargetPath(ns, lang);
      const tgt = p ? await loadLangPack(p, ns.targets[lang][1]) : null;
      if (!tgt) continue;
      for (const leaf of flatten(tgt)) {
        const zh = srcByPath.get(pathKey(leaf.path));
        if (!zh || !hasCJK(zh)) continue;
        if (!leaf.value || leaf.value === zh) continue;
        cacheSet(cache, ns.id, zh, lang, leaf.value, 'imported');
        n += 1;
      }
    }
  }
  saveCache(cache);
  console.log(`已把 ${n} 条现有译文导入本地译文库：${path.relative(process.cwd(), 'src/web-frontend/src/i18n/translation-cache.json')}`);
}

// ==================== sync ====================
async function sync() {
  const langs = pickLanguages();
  const glossary = loadGlossary();
  const cache = loadCache();

  const providerName = String(argv.provider || 'auto');
  const tencent = createTencentProvider();
  const llm = createLlmProvider();
  const localMt = createLocalMtProvider();
  let provider = null;
  if (providerName === 'tencent') {
    if (!tencent.configured) console.warn('⚠️ 未配置 TENCENT_SECRET_ID / TENCENT_SECRET_KEY，降级为本地模式');
    else { provider = tencent; console.log(`ℹ️ 使用腾讯云 TMT（本次字符预算 ${tencent.budget}，免费额度 500 万/月）`); }
  } else if (providerName === 'llm') {
    if (!llm.configured) console.warn('⚠️ 未找到 AI_DEEPSEEK_BASE_URL / API_KEY，降级为本地模式');
    else { provider = llm; console.log('ℹ️ 使用项目已有 LLM 网关（DeepSeek 兼容接口）翻译'); }
  } else if (providerName === 'local-mt') {
    if (!localMt.configured) console.warn('⚠️ 本地模型缺失（.cache/mt/m2m100），降级为本地模式');
    else { provider = localMt; console.log('ℹ️ 使用本地离线模型 M2M100（零 API、零费用）'); }
  } else if (providerName === 'auto') {
    if (tencent.configured && (await tencent.verify())) { provider = tencent; console.log('ℹ️ auto → 腾讯云 TMT'); }
    else if (tencent.configured) console.log(`⚠️ TMT 已配置但探测不可用（${tencent.lastError || '未授权'}）→ 跳过；排查：node scripts/i18n/tmt-check.mjs`);
    if (!provider && llm.configured && (await llm.verify?.() ?? true)) { provider = llm; console.log('ℹ️ auto → 项目已有 LLM 网关（DeepSeek）'); }
    if (!provider && localMt.configured) { provider = localMt; console.log('ℹ️ auto → 本地离线模型'); }
    if (!provider) console.log('ℹ️ auto → 本地模式（无可用翻译 API，缓存 + 术语表 + 中文兜底）');
  } else {
    console.log('ℹ️ 本地模式（缓存 + 术语表 + 中文兜底，零 API 调用）');
  }
  // ★ 本地模型只有 en→X 权重：未显式指定 --from 时强制走英文源，避免中文被当成英文翻出乱码
  if (provider?.name === 'local-mt' && !argv.from) {
    argv.from = 'en-US';
    console.log('ℹ️ local-mt 自动改用英文源（--from=en-US）');
  }

  const report = [];
  for (const ns of NAMESPACES) {
    const src = await loadLangPack(nsSourcePath(ns), ns.source[1]);
    if (!src) { console.warn(`[${ns.id}] 缺少真源，跳过`); continue; }
    const srcLeaves = flatten(src);

    // 英文基线：识别"英文骨架"（seed=en-US 生成的占位包）—— 骨架不算已翻译，必须重翻
    let enMap = null;
    const enTarget = ns.targets?.['en-US'];
    if (enTarget) {
      const ep = path.join(ns.dir, enTarget[0]);
      const epPack = fs.existsSync(ep) ? await loadLangPack(ep, enTarget[1]) : null;
      if (epPack) enMap = new Map(flatten(epPack).map((x) => [pathKey(x.path), x.value]));
    }

    for (const lang of langs) {
      const targetPath = nsTargetPath(ns, lang);
      if (!targetPath) { console.warn(`[${ns.id}] languages.ts 未登记 ${lang}，跳过`); continue; }
      const existing = (await loadLangPack(targetPath, ns.targets[lang][1])) || {};

      // --seed=en-US：目标语言暂无能用的翻译通道时，用 seed 语言（通常是英文）兜底，
      // 保证"切到该语言看到的是可读的英文"而不是中文；等译文补齐后自动被覆盖。
      const seedLang = argv.seed ? String(argv.seed) : '';
      let seedMap = null;
      if (seedLang && seedLang !== lang && ns.targets[seedLang]) {
        const sp = nsTargetPath(ns, seedLang);
        const seedPack = sp ? await loadLangPack(sp, ns.targets[seedLang][1]) : null;
        if (seedPack) seedMap = new Map(flatten(seedPack).map((x) => [pathKey(x.path), x.value]));
      }
      const fallbackOf = (pathArr, zh) => (seedMap ? (seedMap.get(pathKey(pathArr)) ?? zh) : zh);

      const result = {};
      const stats = { total: srcLeaves.length, kept: 0, cache: 0, glossary: 0, api: 0, copied: 0, unresolved: 0 };
      const pending = []; // { id, masked, map, path, zh }

      for (const leaf of srcLeaves) {
        const zh = leaf.value;
        const old = getByPath(existing, leaf.path);

        // 1) 源文本本身不含中文（品牌名/缩写/已是英文）→ 直接复制
        if (!hasCJK(zh)) { setByPath(result, leaf.path, zh); stats.copied += 1; continue; }
        // 2) 已有译文且与源不同 → 保留（人工/历史成果）。
        //    例外：本地模型的译文（source=local-mt*）可被更高质量的通道（TMT/LLM）覆盖，
        //    否则一旦先用本地模型翻过一次，将来上了 TMT 也永远盖不回来。
        const cachedSrc = cache.namespaces?.[ns.id]?.[zh]?.source || '';
        const higherQuality = provider && provider.name !== 'local-mt';
        const canOverride = Boolean(higherQuality) && cachedSrc.startsWith('local-mt');
        // 与英文相同的值 = seed 骨架（不是真译文），必须重翻
        const isSkeleton = Boolean(enMap) && lang !== 'en-US' && old === enMap.get(pathKey(leaf.path));
        if (old && old !== zh && !canOverride && !isSkeleton) { setByPath(result, leaf.path, old); stats.kept += 1; continue; }
        // 3) 本地译文库命中（含人工导入）
        const cachedVal = cacheGet(cache, ns.id, zh, lang);
        if (cachedVal && cachedVal !== zh) { setByPath(result, leaf.path, cachedVal); stats.cache += 1; continue; }
        // 4) 术语表直译（零成本、零误差）
        const byGloss = translateByGlossary(zh, glossary, lang);
        if (byGloss) {
          setByPath(result, leaf.path, byGloss);
          cacheSet(cache, ns.id, zh, lang, byGloss, 'glossary');
          stats.glossary += 1;
          continue;
        }
        // 5) 交给 provider（批量）
        //    本地离线模型（M2M100）不认识 ⁣ 术语占位符，会被翻成畸形字符（实测 "AI生成"→"P0 a été créé"）
        //    ⇒ 对本地模型跳过掩码，直接翻原文；术语一致性由前面的 glossary/缓存保证。
        // --from=en-US：以英文译文作为翻译源（质量远好于中文源：M2M100 的英→欧语训练量最大），
        //   中文原文只作为 key/回退。本地模型同时跳过 ⁣ 术语占位符。
        const fromLang = argv.from || '';
        const srcText = (fromLang && fromLang !== 'zh-CN' && enMap)
          ? (enMap.get(pathKey(leaf.path)) || zh)
          : zh;
        const skipMask = provider?.name === 'local-mt' || srcText !== zh;
        const { masked, map } = skipMask ? { masked: srcText, map: {} } : maskTerms(zh, glossary, lang);
        pending.push({ id: `p${pending.length}`, masked, map, path: leaf.path, zh });
      }

      // 6) 批量翻译（--limit=N 可用于试点/分批推进，其余保持中文待下次补）
      const limit = Number(argv.limit || 0);
      const todo = limit > 0 ? pending.slice(0, limit) : pending;
      pending.slice(todo.length).forEach((p) => { setByPath(result, p.path, fallbackOf(p.path, p.zh)); stats.unresolved += 1; });
      if (provider && todo.length) {
        try {
          process.env.I18N_SOURCE = (argv.from || 'zh-CN').split('-')[0];
          const out = await provider.translate(todo.map((p) => ({ id: p.id, masked: p.masked })), lang, glossary);
          for (const item of todo) {
            const raw = out[item.id];
            if (!raw) { setByPath(result, item.path, fallbackOf(item.path, item.zh)); stats.unresolved += 1; continue; }
            const val = unmaskTerms(raw, item.map).replace(/\u2063/g, '').trim();
            if (!val || (val === item.zh && !sameAsSourceIsValid(item.zh, lang))) { setByPath(result, item.path, fallbackOf(item.path, item.zh)); stats.unresolved += 1; continue; }
            setByPath(result, item.path, val);
            cacheSet(cache, ns.id, item.zh, lang, val, provider.name);
            stats.api += 1;
          }
        } catch (e) {
          console.warn(`  ⚠️ ${lang} 机器翻译失败，剩余 ${todo.length} 条保持中文：${e.message}`);
          todo.forEach((p) => { setByPath(result, p.path, fallbackOf(p.path, p.zh)); stats.unresolved += 1; });
        }
      } else {
        todo.forEach((p) => { setByPath(result, p.path, fallbackOf(p.path, p.zh)); stats.unresolved += 1; });
      }

      // 7) 写语言包（按真源结构，key 顺序一致）
      const header = [
        '/**',
        ` * ${lang} 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）`,
        ' * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。',
        ' * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。',
        ' */',
      ];
      const full = emitFull(ns, lang, src, result, header);
      if (!DRY) fs.writeFileSync(targetPath, full, 'utf8');
      // 边跑边落盘：每个(命名空间,语言)完成即写缓存，进程被中断也不丢已翻译成果
      if (!DRY) saveCache(cache);
      report.push({ ns: ns.id, lang, ...stats, file: path.relative(process.cwd(), targetPath) });
    }
  }

  if (!DRY) {
    cache.usage ||= { chars: 0 };
    cache.usage.lastRun = new Date().toISOString();
    saveCache(cache);
  }

  // ==================== 报告 ====================
  console.log('\n=== 同步结果 ===');
  for (const r of report) {
    console.log(`[${r.ns}] ${r.lang}: 共 ${r.total} | 沿用 ${r.kept} | 本地库 ${r.cache} | 术语 ${r.glossary} | API ${r.api} | 直通 ${r.copied} | 未解决 ${r.unresolved}`);
  }
  const unresolvedTotal = report.reduce((a, r) => a + r.unresolved, 0);
  const apiChars = provider ? provider.used : 0;
  console.log(`\n本次 API 字符用量：${apiChars}（0 = 完全本地完成，未花任何额度）`);
  if (unresolvedTotal) {
    const pct = ((1 - unresolvedTotal / report.reduce((a, r) => a + r.total, 0)) * 100).toFixed(1);
    console.log(`仍有 ${unresolvedTotal} 条回落中文（整体完整度 ${pct}%）。配置翻译 API 后重跑即可补齐。`);
  } else {
    console.log('✅ 全部词条已有译文，无回落中文。');
  }
  console.log(`缓存文件：src/web-frontend/src/i18n/translation-cache.json${DRY ? '（dry-run，未写盘）' : ''}\n`);
}

// ==================== 渲染完整语言包 ====================
function emitFull(ns, lang, srcObj, result, header) {
  const isIdent = (k) => /^[A-Za-z_$][\w$]*$/.test(k);
  const qk = (k) => (isIdent(k) ? k : `'${k.replace(/'/g, "\\'")}'`);
  const qv = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

  // indent = 当前节点左括号所在列；支持对象 / 数组 / 字符串叶子（数组元素逐项回落）
  const render = (src, res, indent) => {
    const inner = ' '.repeat(indent + 2);
    const close = ' '.repeat(indent);
    if (Array.isArray(src)) {
      const items = src.map((v, i) => {
        const rv = res?.[i];
        return typeof v === 'string' ? `${inner}${qv(rv ?? v)}` : `${inner}${render(v, rv, indent + 2)}`;
      });
      return `[\n${items.join(',\n')}\n${close}]`;
    }
    const body = Object.entries(src).map(([k, v]) => {
      const rv = res?.[k];
      if (Array.isArray(v)) return `${inner}${qk(k)}: ${render(v, rv, indent + 2)}`;
      if (v && typeof v === 'object') return `${inner}${qk(k)}: ${render(v, rv, indent + 2)}`;
      return `${inner}${qk(k)}: ${qv(rv ?? v)}`;
    });
    return `{\n${body.join(',\n')}\n${close}}`;
  };

  const head = ns.defaultExport ? 'export default' : `export const ${ns.targets[lang][1]} =`;
  return `${[...header, `${head} ${render(srcObj, result, 0)};`, ''].join('\n')}`;
}

function getByPath(obj, p) {
  let cur = obj;
  for (const k of p) { if (!cur || typeof cur !== 'object') return undefined; cur = cur[k]; }
  return cur;
}
function setByPath(obj, p, val) {
  let cur = obj;
  for (let i = 0; i < p.length - 1; i += 1) {
    if (!cur[p[i]] || typeof cur[p[i]] !== 'object') cur[p[i]] = {};
    cur = cur[p[i]];
  }
  cur[p[p.length - 1]] = val;
}

// ==================== stats ====================
function stats() {
  const cache = loadCache();
  const nsList = Object.entries(cache.namespaces || {});
  let total = 0;
  console.log('\n=== 本地译文库统计 ===');
  for (const [ns, entries] of nsList) {
    const n = Object.keys(entries).length;
    total += n;
    const bySource = {};
    Object.values(entries).forEach((e) => { bySource[e.source || 'unknown'] = (bySource[e.source || 'unknown'] || 0) + 1; });
    console.log(`[${ns}] ${n} 条中文原文 → ${Object.entries(bySource).map(([k, v]) => `${k}:${v}`).join(' ')}`);
  }
  console.log(`合计 ${total} 条。用量记录：${JSON.stringify(cache.usage || {})}\n`);
}

// ==================== coverage：产出完整度报告（供巡检插件读） ====================
async function coverage() {
  const langs = pickLanguages();
  const meta = loadLanguages();
  const enabledMap = new Map(meta.map((l) => [l.code, l.enabled !== false]));
  const report = {
    generatedAt: new Date().toISOString(),
    sourceLanguage: 'zh-CN',
    // 语言清单快照：巡检/验收据此跳过"未启用（译文未达标）"的语言
    languages: meta.map((l) => ({ code: l.code, enabled: l.enabled !== false, dir: l.dir })),
    namespaces: {},
    backend: {},
  };
  for (const ns of NAMESPACES) {
    const src = await loadLangPack(nsSourcePath(ns), ns.source[1]);
    if (!src) continue;
    const leaves = flatten(src);
    report.namespaces[ns.id] = { label: ns.label, total: leaves.length, languages: {} };
    for (const lang of langs) {
      const p = nsTargetPath(ns, lang);
      const tgt = p ? await loadLangPack(p, ns.targets[lang][1]) : null;
      if (!tgt) {
        report.namespaces[ns.id].languages[lang] = { total: leaves.length, missing: leaves.length, percent: 0, enabled: enabledMap.get(lang) !== false, file: p ? path.basename(p) : null };
        continue;
      }
      const tgtMap = new Map(flatten(tgt).map((x) => [pathKey(x.path), x.value]));
      // 英文基线：识别"其实是英文兜底"的条目，避免骨架语言假绿成 100%
      let enMap = null;
      if (lang !== 'en-US' && ns.targets?.['en-US']) {
        const ep = nsTargetPath(ns, 'en-US');
        const epPack = ep ? await loadLangPack(ep, ns.targets['en-US'][1]) : null;
        if (epPack) enMap = new Map(flatten(epPack).map((x) => [pathKey(x.path), x.value]));
      }
      let missBasic = 0;
      let cjkSame = 0;
      let enSame = 0;
      for (const leaf of leaves) {
        const k = pathKey(leaf.path);
        const v = tgtMap.get(k);
        if (v === undefined) { missBasic += 1; continue; }
        // 中日同形词（正确结果）不算缺失
        if (hasCJK(leaf.value) && v === leaf.value && !sameAsSourceIsValid(leaf.value, lang)) { cjkSame += 1; continue; }
        // 与英文相同：只有"整包都是英文"才算骨架（避免 WeChat ID 这类正确外来语被误判）
        if (lang !== 'en-US' && enMap && hasCJK(leaf.value) && v === enMap.get(k)) enSame += 1;
      }
      const isSkeleton = enSame / Math.max(1, leaves.length) > 0.3;
      const missing = missBasic + cjkSame + (isSkeleton ? enSame : 0);
      report.namespaces[ns.id].languages[lang] = {
        total: leaves.length,
        missing,
        percent: Number(((1 - missing / leaves.length) * 100).toFixed(1)),
        file: path ? path.basename(p) : null,
      };
    }
  }
  // 后端固定文案
  const backendDir = path.resolve(process.cwd(), 'backend/app/locales');
  const zhPath = path.join(backendDir, 'zh-CN.json');
  if (fs.existsSync(zhPath)) {
    const zh = JSON.parse(fs.readFileSync(zhPath, 'utf8'));
    const keys = Object.keys(zh.entries || {});
    for (const lang of langs) {
      const p = path.join(backendDir, `${lang}.json`);
      if (!fs.existsSync(p)) {
        report.backend[lang] = { total: keys.length, missing: keys.length, percent: 0, enabled: enabledMap.get(lang) !== false };
        continue;
      }
      const t = JSON.parse(fs.readFileSync(p, 'utf8'));
      // 与前端同口径：值等于英文（且源是中文）⇒ 英文兜底，不算已翻译
      const enPath = path.join(backendDir, 'en-US.json');
      const enMap = fs.existsSync(enPath) ? (JSON.parse(fs.readFileSync(enPath, 'utf8')).entries || {}) : {};
      const missing = keys.filter((k) => !t.entries?.[k] || (lang !== 'en-US' && hasCJK(k) && t.entries[k] === enMap[k])).length;
      report.backend[lang] = {
        total: keys.length,
        missing,
        percent: Number(((1 - missing / Math.max(1, keys.length)) * 100).toFixed(1)),
        enabled: enabledMap.get(lang) !== false,
      };
    }
  }
  const out = path.resolve(process.cwd(), 'src/web-frontend/src/i18n/_coverage.json');
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log('\n=== i18n 覆盖度 ===');
  for (const [ns, info] of Object.entries(report.namespaces)) {
    console.log(`[${ns}] ` + Object.entries(info.languages).map(([l, v]) => `${l}:${v.percent}%`).join('  '));
  }
  for (const [lang, v] of Object.entries(report.backend)) console.log(`[backend] ${lang}:${v.percent}%`);
  console.log(`\n报告 → ${path.relative(process.cwd(), out)}\n`);
}

// ==================== 入口 ====================
(async () => {
  switch (cmd) {
    case 'audit': await audit(); break;
    case 'seed-cache': await seedCache(); break;
    case 'sync': await sync(); break;
    case 'stats': stats(); break;
    case 'coverage': await coverage(); break;
    default:
      console.log('用法: node scripts/i18n/i18n-sync.mjs <audit|seed-cache|sync|stats> [--langs=..] [--provider=auto|local|tencent] [--dry]');
  }
})().catch((e) => { console.error('❌', e); process.exit(1); });
