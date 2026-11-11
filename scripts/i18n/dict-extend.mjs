#!/usr/bin/env node
/**
 * 扩充本地字典（数据驱动文案：后台菜单名、后端固定文案）
 *
 * 为什么需要：菜单名/错误提示来自后端数据或硬编码，不走 t.xxx；
 * 但它们都是「固定文案」，可以按中文原文查本地字典（src/i18n/dict.ts）直接显示对应语言。
 *
 * 流程：拉菜单 → 收集中文 label + 后端 locales 真源 → 与本地译文库比对 →
 *       缺失的用 provider 翻一次 → 写入 translation-cache.json（ns=ui-data）
 * → 之后运行时零 API，前端按中文原文查表即得译文。
 *
 * 用法：node scripts/i18n/dict-extend.mjs [--provider=auto|local|llm]
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT, loadGlossary, loadCache, saveCache, cacheGet, cacheSet, maskTerms, unmaskTerms, translateByGlossary } from './engine.mjs';
import { createTencentProvider } from './providers/tencent.mjs';
import { createLlmProvider } from './providers/llm.mjs';
import { createLocalMtProvider } from './providers/local-mt.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));

const LANGS = (argv.langs ? String(argv.langs).split(',').map((x) => x.trim()) : ['en-US', 'ja-JP', 'ko-KR']);
const NS = 'ui-data';
const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));

// ==================== 收集待翻译的中文原文 ====================
const texts = new Set();

// 1) 后端固定文案（真源 keys）
const backendZh = path.join(WEB_ROOT, 'backend/app/locales/zh-CN.json');
if (fs.existsSync(backendZh)) {
  const j = JSON.parse(fs.readFileSync(backendZh, 'utf8'));
  Object.keys(j.entries || {}).forEach((k) => { if (hasCJK(k)) texts.add(k); });
}

// 2) 后台菜单 label（数据驱动）
async function collectMenuLabels() {  const api = process.env.I18N_API_BASE || 'http://localhost:8000/api/v1';
  try {
    const login = await fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@web3d.com', password: 'Admin123456' }),
    });
    if (!login.ok) throw new Error(`login ${login.status}`);
    const token = (await login.json())?.data?.access_token;
    const res = await fetch(`${api}/nav-menus?scope=admin&include_hidden=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`nav-menus ${res.status}`);
    const data = await res.json();
    const walk = (nodes) => (nodes || []).forEach((n) => {
      const zh = typeof n.label === 'string' ? n.label : n.label?.zh;
      if (zh && hasCJK(zh)) texts.add(String(zh).trim());
      walk(n.children);
    });
    walk(data.data || data);
    console.log(`菜单 label 收集完成，累计待查 ${texts.size} 条`);
  } catch (e) {
    console.warn(`⚠️ 菜单 label 拉取失败（后端未启动？）：${e.message}；仅处理后端固定文案`);
  }
}
await collectMenuLabels();

// 3) 源码里已改造为 tf('中文') 的文案（apply-ui 抽取后的新文案，必须补译，否则只显示中文）
function collectTfTexts() {
  const srcRoot = path.join(WEB_ROOT, 'src/web-frontend/src');
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '__tests__', 'tests'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  let n = 0;
  for (const f of walk(srcRoot)) {
    const code = fs.readFileSync(f, 'utf8');
    const re = /tf\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g;
    let m;
    while ((m = re.exec(code))) {
      const text = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\').trim();
      if (text && hasCJK(text)) { texts.add(text); n += 1; }
    }
  }
  console.log(`源码 tf('...') 收集到 ${n} 处（去重后并入待查集）`);
}
collectTfTexts();

// ==================== provider ====================
const glossary = loadGlossary();
const cache = loadCache();
const name = String(argv.provider || 'auto');
const tencent = createTencentProvider();
const llm = createLlmProvider();
const localMt = createLocalMtProvider();
let provider = null;
if (name === 'tencent' && tencent.configured) provider = tencent;
else if (name === 'llm' && llm.configured) provider = llm;
else if (name === 'local-mt' && localMt.configured) provider = localMt;
else if (name === 'auto') {
  // 有密钥 ≠ 有权限（TMT 未开通 / CAM 未授权都会 AuthFailure）⇒ 先探一次
  if (tencent.configured && (await tencent.verify())) provider = tencent;
  else if (tencent.configured) console.warn(`⚠️ TMT 已配置但不可用（${tencent.lastError || '未授权'}）→ 跳过；排查：node scripts/i18n/tmt-check.mjs`);
  if (!provider && llm.configured) provider = llm;
  if (!provider && localMt.configured) provider = localMt;
}
console.log(provider ? `ℹ️ provider=${provider.name}` : 'ℹ️ 本地模式（仅缓存/术语表，不调 API）');
// ★ 本地模型只有 en→X 权重：未显式指定 --from 时强制走英文源（否则中文被当英文翻出乱码）
if (provider?.name === 'local-mt' && !argv.from) {
  argv.from = 'en-US';
  console.log('ℹ️ local-mt 自动改用英文源（--from=en-US）');
}

// ==================== 逐语言补齐 ====================
for (const lang of LANGS) {
  const stats = { total: texts.size, have: 0, glossary: 0, api: 0, unresolved: 0 };
  const pending = [];
  for (const zh of texts) {
    {
      const hit = cacheGet(cache, NS, zh, lang);
      const src = cache.namespaces?.[NS]?.[zh]?.source || '';
      const higherQuality = provider && provider.name !== 'local-mt';
      const canOverride = Boolean(higherQuality) && src.startsWith('local-mt');
      if (hit && !canOverride) { stats.have += 1; continue; }
    }
    const byGloss = translateByGlossary(zh, glossary, lang);
    if (byGloss) { cacheSet(cache, NS, zh, lang, byGloss, 'glossary'); stats.glossary += 1; continue; }
    // 本地模型不认术语占位符（见 i18n-sync 同款说明），直接翻原文
    const fromLang = argv.from || '';
    const enVal = cache.namespaces?.[NS]?.[zh]?.['en-US'] || '';
    // ★ 安全闸：以英文为源时，若该条尚无英文译文，**必须跳过**。
    //   否则会把中文喂进 en→XX 模型，产出错译（实测 "该模型暂无可预览地址"→"This model is unprecedented"）。
    if (fromLang === 'en-US' && !enVal) { stats.unresolved += 1; continue; }
    const srcText = (fromLang && fromLang !== 'zh-CN' && enVal) ? enVal : zh;
    const skipMask = provider?.name === 'local-mt' || srcText !== zh;
    const { masked, map } = skipMask ? { masked: srcText, map: {} } : maskTerms(zh, glossary, lang);
    pending.push({ id: `u${pending.length}`, masked, map, zh });
  }
  if (provider && pending.length) {
    try {
      const byId = new Map(pending.map((p) => [p.id, p]));
      const persist = (partial) => {
        for (const [id, raw] of Object.entries(partial)) {
          const item = byId.get(id);
          if (!item) continue;
          if (cacheGet(cache, NS, item.zh, lang)) continue;
          const val = unmaskTerms(raw, item.map).replace(/\u2063/g, '').trim();
          if (!val) continue;
          cacheSet(cache, NS, item.zh, lang, val, provider.name);
          stats.api += 1;
        }
        saveCache(cache); // 每批落盘，中断不丢
      };
      process.env.I18N_SOURCE = (argv.from || 'zh-CN').split('-')[0];
      // 分块调用（每 400 条一块）并逐块落盘：长任务被中断也不会丢已翻成果
      const CHUNK = 400;
      for (let i = 0; i < pending.length; i += CHUNK) {
        const chunk = pending.slice(i, i + CHUNK);
        const out = await provider.translate(chunk.map((p) => ({ id: p.id, masked: p.masked })), lang, glossary, persist);
        persist(out);
        process.stdout.write('  ' + lang + ' ' + Math.min(i + CHUNK, pending.length) + '/' + pending.length + String.fromCharCode(13));
      }
      stats.unresolved += pending.filter((p) => !cacheGet(cache, NS, p.zh, lang)).length;
    } catch (e) {
      console.warn(`  ⚠️ ${lang} 翻译失败：${e.message}`);
      stats.unresolved += pending.length;
    }
  } else {
    stats.unresolved += pending.length;
  }
  console.log(`[${lang}] 共 ${stats.total} | 已有 ${stats.have} | 术语 ${stats.glossary} | API ${stats.api} | 未解决 ${stats.unresolved}`);
  saveCache(cache); // 逐语言落盘，中断不丢
}

saveCache(cache);
console.log(`\n✅ 本地字典已扩充；前端 src/i18n/dict.ts 会自动读取（ns=${NS}）。本次 provider 用量：${provider ? provider.used : 0}`);
