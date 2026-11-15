#!/usr/bin/env node
/**
 * i18n 质量闸门（审查闭环）—— 防止"语言包缺 key / 有中文残留 / 半成品语言被暴露"
 *
 * 检查项：
 *   1) 语言清单 ⟺ 语言包文件 一一对应（登记了没文件 / 有文件没登记 都算错）
 *   2) 每个语言包与真源 zh-CN 的 **key 结构完全一致**（多 key / 缺 key）
 *   3) 无空值（'' 视为未翻译）
 *   4) 中文残留率：非中文语言里，值仍等于中文原文的比例
 *   5) 已启用（enabled=true）的语言，完整度必须 ≥ 阈值（默认 95%）
 *      —— 未达标的语言必须 enabled=false，不允许半成品暴露给用户
 *   6) RTL 语言方向声明正确（ar-SA 必须 rtl）
 *
 * 用法：node scripts/i18n/gates.mjs [--min=95] [--json]
 * 退出码：0 全部通过；1 有阻断项
 */
import fs from 'node:fs';
import path from 'node:path';
import { NAMESPACES, loadLanguages, loadLangPack, flatten, pathKey, I18N_DIR, sameAsSourceIsValid, stripBrand } from './engine.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const MIN = Number(argv['min'] || 95);
const AS_JSON = argv.json === 'true';

const hasCJK = (s) => hasCJKImpl(s);
function hasCJKImpl(s) { return /[\u4e00-\u9fff]/.test(String(s || '')); }


// ==================== 0) 语言清单 ⟺ 文件 ====================
const langs = loadLanguages(); // [{code,name,nativeName,dir,enabled}]
const problems = [];
const rows = [];

const declared = new Set(langs.map((l) => l.code));
const disk = new Set(
  fs.readdirSync(I18N_DIR)
    .filter((f) => /^[a-z]{2}-[A-Z]{2}\.ts$/.test(f))
    .map((f) => f.replace(/\.ts$/, '')),
);
for (const c of declared) if (!disk.has(c)) problems.push(`语言包缺失：${c}.ts（languages.ts 已登记）`);
for (const c of disk) if (!declared.has(c)) problems.push(`未登记语言包：${c}.ts（languages.ts 未登记，脚本不会维护它）`);

// RTL 校验
for (const l of langs) {
  const expect = l.code === 'ar-SA' ? 'rtl' : 'ltr';
  if (l.dir !== expect) problems.push(`方向声明错误：${l.code} 应为 ${expect}，实为 ${l.dir || '(空)'}`);
}

// ==================== 1-4) 逐语言包比对 ====================
for (const ns of NAMESPACES) {
  const srcPath = path.join(ns.dir, ns.source[0]);
  const src = await loadLangPack(srcPath, ns.source[1]);
  if (!src) { problems.push(`[${ns.id}] 真源 ${ns.source[0]} 无法加载`); continue; }
  const srcLeaves = flatten(src);
  const srcKeys = new Set(srcLeaves.map((l) => pathKey(l.path)));
  const zhByKey = new Map(srcLeaves.map((l) => [pathKey(l.path), l.value]));

  // 英文基线：用来识别"其实是英文兜底"的语言（否则会假绿成 100%）
  let enByKey = null;
  if (ns.targets?.['en-US']) {
    const enPath = path.join(ns.dir, ns.targets['en-US'][0]);
    const enPack = fs.existsSync(enPath) ? await loadLangPack(enPath, ns.targets['en-US'][1]) : null;
    if (enPack) enByKey = new Map(flatten(enPack).map((l) => [pathKey(l.path), l.value]));
  }

  for (const l of langs) {
    if (l.code === 'zh-CN') continue;
    const t = ns.targets?.[l.code];
    if (!t) { problems.push(`[${ns.id}] languages.ts 有 ${l.code} 但命名空间未映射语言包`); continue; }
    const p = path.join(ns.dir, t[0]);
    if (!fs.existsSync(p)) { problems.push(`[${ns.id}] 缺语言包文件 ${t[0]}`); continue; }
    const pack = await loadLangPack(p, t[1]);
    if (!pack) { problems.push(`[${ns.id}] ${t[0]} 无法加载`); continue; }
    const leaves = flatten(pack);
    const keys = new Set(leaves.map((x) => pathKey(x.path)));

    const missing = [...srcKeys].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !srcKeys.has(k));
    let empty = 0;
    let cjkSame = 0;
    let sameAsEn = 0;
    for (const leaf of leaves) {
      const k = pathKey(leaf.path);
      const v = leaf.value;
      if (!String(v || '').trim()) { empty += 1; continue; }
      const zh = zhByKey.get(k);
      if (zh && hasCJK(zh) && v === zh && !sameAsSourceIsValid(zh, l.code)) { cjkSame += 1; continue; }
      // 与英文原文相同 ⇒ 视为"英文兜底"，不算真翻译（en-US 自身除外）
      if (l.code !== 'en-US' && enByKey && zh && hasCJK(zh) && v === enByKey.get(k)) sameAsEn += 1;
    }
    const total = srcKeys.size;
    // 只有"整包基本都是英文"才按骨架语言统计；零散外来语（WeChat ID 等）不冤枉
    const isSkeleton = sameAsEn / Math.max(1, total) > 0.3;
    const translated = total - missing.length - cjkSame - (isSkeleton ? sameAsEn : 0);
    const percent = total ? Number(((translated / total) * 100).toFixed(1)) : 0;

    if (missing.length) problems.push(`[${ns.id}/${l.code}] 缺 ${missing.length} 个 key（例：${missing.slice(0, 2).join(',')}）`);
    if (extra.length) problems.push(`[${ns.id}/${l.code}] 有 ${extra.length} 个多余 key（真源已删，语言包未删）`);
    if (empty) problems.push(`[${ns.id}/${l.code}] ${empty} 个空值`);
    // 已启用的语言必须达标
    if (l.enabled !== false && ns.id === 'frontend' && percent < MIN) {
      problems.push(`[${ns.id}/${l.code}] 已启用但真实完整度 ${percent}% < ${MIN}%（英文兜底 ${sameAsEn} 条不计入）—— 请先补译或置 enabled=false`);
    }
    rows.push({ ns: ns.id, lang: l.code, enabled: l.enabled !== false, total, missing: missing.length, cjkSame, sameAsEn, empty, percent });
  }
}

// ==================== 5) 页面文案字典（ui-data / translation-cache.json） ====================
// 语言包只管"结构文案"（nav/表单/表头），页面里 tf('中文') 走的是本地字典；
// 两者必须一起体检，否则会出现"语言包 100% 但页面仍是中文"的假绿。
const CACHE_FILE = path.join(I18N_DIR, 'translation-cache.json');
if (fs.existsSync(CACHE_FILE)) {
  const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  const ui = cache.namespaces?.['ui-data'] || {};
  const uiKeys = Object.keys(ui);
  for (const l of langs) {
    if (l.code === 'zh-CN') continue;
    let ok = 0;
    let untranslated = 0;
    let enFallback = 0;
    for (const k of uiKeys) {
      const e = ui[k] || {};
      const v = e[l.code];
      // source=same-form：人工确认"中日同形、原样即正确"（注意：/各 ≥5m/左前45° 等），直接算已翻译
      if (e.source === 'same-form') { ok += 1; continue; }
      // 中日同形词（保存/操作/方向…）是正确结果，不算未翻译
      if (!v || (v === k && !sameAsSourceIsValid(k, l.code))) { untranslated += 1; continue; }
      if (l.code !== 'en-US' && e['en-US'] && v === e['en-US']) { enFallback += 1; continue; }
      ok += 1;
    }
    const pct = Number(((ok / Math.max(1, uiKeys.length)) * 100).toFixed(1));
    rows.push({ ns: 'ui-dict', lang: l.code, enabled: l.enabled !== false, total: uiKeys.length, missing: untranslated, cjkSame: untranslated, sameAsEn: enFallback, empty: 0, percent: pct });
    if (l.enabled !== false && pct < MIN) {
      problems.push(`[ui-dict/${l.code}] 页面文案真实完整度 ${pct}% < ${MIN}%（缺 ${untranslated}、英文兜底 ${enFallback}）—— 请先补译或置 enabled=false`);
    }
  }
}

// ==================== 6) 语义质量（硬信号，阻断项） ====================
// 结构 100% ≠ 翻译对。这里专抓"机器通道翻坏了但结构指标看不出来"的形态：
//   粘词英文（savefailed / modelconvertFormat）、前缀污染（>>por、porpor）、
//   掩码残留（⁣N⁣）、HTML 实体泄漏（&nbsp;、& #160;）、非中日语种里出现中文、
//   阿语重复词（الل الل الل）、非英文语种照抄了"粘词英文"。
const QUALITY_FILE = path.join(I18N_DIR, 'translation-cache.json');
const qualityRows = [];
if (fs.existsSync(QUALITY_FILE)) {
  const ui = (JSON.parse(fs.readFileSync(QUALITY_FILE, 'utf8')).namespaces || {})['ui-data'] || {};
  const jammedEn = (en) => {
    if (!en) return false;
    const stripped = en.replace(/[A-Z][a-z]+[0-9]*/g, '').replace(/[A-Z]{2,}/g, '');
    if (/[a-z][A-Z][a-z]/.test(stripped)) return true;
    return !/\s/.test(en) && /^[a-z]{10,}$/.test(en);
  };
  for (const l of langs) {
    if (l.code === 'zh-CN') continue;
    const hits = { jamEn: 0, prefix: 0, mask: 0, entity: 0, cjk: 0, arRepeat: 0, echoJam: 0 };
    const samples = [];
    let echoEn = 0;
    for (const [zh, e] of Object.entries(ui)) {
      const v = String((e || {})[l.code] || '');
      if (!v) continue;
      const en = String((e || {})['en-US'] || '');
      let bad = '';
      if (l.code === 'en-US' && jammedEn(v)) { hits.jamEn += 1; bad = 'jam'; }
      if (l.code !== 'en-US') {
        if (/^>>/.test(v) || /porpor/i.test(v)) { hits.prefix += 1; bad = 'prefix'; }
        else if (v.includes('\u2063')) { hits.mask += 1; bad = 'mask'; }
        else if (/&nbsp;|&#160;|& #160;|\u00a0/.test(v)) { hits.entity += 1; bad = 'entity'; }
        else if (l.code !== 'ja-JP' && hasCJK(stripBrand(v))) { hits.cjk += 1; bad = 'cjk'; }
        else if (l.code === 'ar-SA' && /(\S+)(\s+\1){2,}/.test(v)) { hits.arRepeat += 1; bad = 'ar-repeat'; }
        else if (jammedEn(en) && v === en) { hits.echoJam += 1; bad = 'echo-jam'; }
        if (!bad && en && v === en && hasCJK(zh) && en.length > 3 && !/^[\d\s.:%×/+-]+$/.test(en)) echoEn += 1;
      }
      if (bad && samples.length < 3) samples.push(`${zh}→${v.slice(0, 24)}(${bad})`);
    }
    const total = Object.values(hits).reduce((a, b) => a + b, 0);
    qualityRows.push({ lang: l.code, enabled: l.enabled !== false, total, echoEn, samples, hits });
    if (l.enabled !== false && total > 0) {
      problems.push(`[语义/${l.code}] ${total} 条硬缺陷（${Object.entries(hits).filter(([, n]) => n).map(([k, n]) => `${k}=${n}`).join(' ')}）例：${samples.join('；')}`);
    }
  }
}

// ==================== 输出 ====================
if (AS_JSON) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, rows, qualityRows }, null, 2));
} else {
  console.log('\n=== i18n 质量闸门（min=' + MIN + '%）===');
  console.log('语言：' + langs.map((l) => `${l.code}${l.enabled === false ? '(未启用)' : ''}`).join('  '));
  console.log('\n命名空间           语言      启用   总key   缺   中文残留  完整度');
  for (const r of rows) {
    console.log(
      `${r.ns.padEnd(18)} ${r.lang.padEnd(8)} ${(r.enabled ? '是' : '否').padEnd(5)} ${String(r.total).padStart(6)} ${String(r.missing).padStart(4)} ${String(r.cjkSame).padStart(8)} ${String(r.sameAsEn).padStart(9)} ${String(r.percent).padStart(9)}%`,
    );
  }
  if (qualityRows.length) {
    console.log('\n语义质量（ui-dict 硬缺陷 / 英文回显）');
    for (const q of qualityRows) {
      console.log(`  ${q.lang.padEnd(8)} 硬缺陷 ${String(q.total).padStart(4)} ${q.total ? '← ' + JSON.stringify(q.hits) : ''}   英文回显 ${q.echoEn}`);
      if (q.samples.length) console.log(`     例：${q.samples.join('；')}`);
    }
  }
  if (problems.length) {
    console.log(`\n❌ 阻断项 ${problems.length} 条：`);
    problems.slice(0, 40).forEach((p) => console.log('  - ' + p));
    if (problems.length > 40) console.log(`  … 其余 ${problems.length - 40} 条`);
  } else {
    console.log('\n✅ 全部通过：结构一致、无空值、已启用语言均达标、RTL 声明正确。');
  }
  console.log('');
}
process.exit(problems.length ? 1 : 0);
