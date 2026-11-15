#!/usr/bin/env node
/**
 * 按语言重建 ui-dict（从 en-US 翻，校验不过就让位英文）
 *
 * 为什么单独一个脚本：dict-extend 只补"缺的"，而历史数据里有大量"结构上不缺、语义上是垃圾"的
 * 译文（porpor / الل الل / 汽车清新剂式错译）。这里对指定语言**强制覆盖**，并逐条校验：
 *   空 → 丢；含中文（品牌名除外）→ 丢；复读词 → 丢；与英文同形且源是中文短语 → 丢；
 * 丢掉的值运行时由 dictLookup 回落 en-US，宁可显示英文也不显示垃圾。
 *
 * 用法：
 *   node scripts/i18n/rebuild-langs.mjs --langs=pt-BR,ar-SA [--apply] [--chunk=500]
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT, loadCache, saveCache, stripBrand } from './engine.mjs';
import { createTencentProvider } from './providers/tencent.mjs';
import { createLlmProvider } from './providers/llm.mjs';
import { createLocalMtProvider } from './providers/local-mt.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const APPLY = argv.apply === 'true';
const LANGS = String(argv.langs || '').split(',').map((s) => s.trim()).filter(Boolean);
const CHUNK = Number(argv.chunk || 500);
if (!LANGS.length) { console.error('用法：--langs=pt-BR,ar-SA [--apply]'); process.exit(2); }

const cache = loadCache();

// 写锁：两个翻译进程同时写 translation-cache 会互相覆盖（实测丢过 2136 条日文译文）
const LOCK = path.join(WEB_ROOT, '.cache', 'i18n-write.lock');
fs.mkdirSync(path.dirname(LOCK), { recursive: true });
if (fs.existsSync(LOCK)) {
  const oldPid = Number(fs.readFileSync(LOCK, 'utf8').trim());
  let alive = false;
  try { process.kill(oldPid, 0); alive = true; } catch { alive = false; }
  if (alive) {
    console.error(`❌ 已有翻译进程在写缓存（pid=${oldPid}）。等它结束，或确认它已死再删 .cache/i18n-write.lock`);
    process.exit(3);
  }
  fs.unlinkSync(LOCK);
}
fs.writeFileSync(LOCK, String(process.pid), 'utf8');
process.on('exit', () => { try { if (fs.readFileSync(LOCK, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK); } catch { /* ignore */ } });
const ui = cache.namespaces?.['ui-data'] || {};
const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));
const jammedEn = (en) => {
  if (!en) return false;
  const stripped = String(en).replace(/[A-Z][a-z]+[0-9]*/g, '').replace(/[A-Z]{2,}/g, '');
  if (/[a-z][A-Z][a-z]/.test(stripped)) return true;
  return !/\s/.test(en) && /^[a-z]{10,}$/.test(en);
};

// provider：显式 --provider=tencent 才用 TMT（本地 NLLB 质量已够用，且不受 CAM 授权影响）
const tencent = createTencentProvider();
const llm = createLlmProvider();
const localMt = createLocalMtProvider();
const name = String(argv.provider || 'auto');
let provider = null;
if (name === 'tencent') provider = tencent.configured ? tencent : null;
else if (name === 'llm') provider = llm.configured ? llm : null;
else if (name === 'local-mt') provider = localMt.configured ? localMt : null;
else provider = localMt.configured ? localMt : (tencent.configured ? tencent : null);
if (!provider) { console.error('没有可用的 provider'); process.exit(2); }
console.log(`provider=${provider.name}`);

// TMT 预检：未开通/未授权时立刻停，别让每一块都静默失败
if (provider.name === 'tencent-tmt') {
  try {
    await provider.translate([{ id: 'probe', masked: '确定' }], 'en-US', {});
  } catch (e) {
    console.error(`\n❌ TMT 预检失败：${e.message}\n   请先跑 node scripts/i18n/tmt-check.mjs 按提示授权；本次改用 --provider=local-mt 也能继续。`);
    process.exit(2);
  }
}

function valid(zh, en, v, lang = '') {
  if (!v) return 'empty';
  const s = String(v).trim();
  if (!s) return 'empty';
  // 日文本身含汉字，不能按"出现中文"判废（中文残留判断只对非 ja 语种生效）
  if (lang !== 'ja-JP' && hasCJK(stripBrand(s))) return 'cjk';
  if (/(\S+)(\s+\1){2,}/.test(s)) return 'repeat';
  if (/^>>|porpor/i.test(s)) return 'prefix';
  // 单字同形（Menu/Type/Angle/Animation…）在法语里本来就是对的，别误拒；
  // 只有"多词短语原样照抄"或"粘连英文被照抄"才算没翻
  if (s === en && hasCJK(zh) && (/\s/.test(en) || jammedEn(en))) return 'same-as-en';
  if (s.length > Math.max(40, String(en).length * 4)) return 'too-long';
  return '';
}

const summary = {};
for (const lang of LANGS) {
  const all = Object.entries(ui)
    .filter(([, e]) => e && !jammedEn(e['en-US']) && e['en-US'])
    .map(([zh, e]) => ({ zh, en: String(e['en-US']), cur: String(e[lang] || '') }));
  // --defective：只重翻"当前译文不过校验"的条目（几十分钟 → 几十秒，风险最小）
  const todo = argv.defective === 'true' ? all.filter((x) => valid(x.zh, x.en, x.cur, lang)) : all;
  if (argv.limit) todo.length = Math.min(todo.length, Number(argv.limit));
  if (!todo.length) continue;
  process.env.I18N_SOURCE = 'en';
  if (provider.name === 'tencent-tmt') process.env.I18N_TMT_SOURCE = 'en';
  const st = { lang, total: todo.length, ok: 0, rejected: {} };
  for (let i = 0; i < todo.length; i += CHUNK) {
    const slice = todo.slice(i, i + CHUNK).map((x, j) => ({ id: 'r' + j, ...x }));
    let out = {};
    try {
      out = await provider.translate(slice.map((x) => ({ id: x.id, masked: x.en })), lang, {});
    } catch (e) {
      console.warn(`  ⚠️ ${lang} 第 ${i}-${i + slice.length} 块失败：${e.message}`);
      Object.keys(st.rejected).length || (st.rejected['batch-fail'] = 0);
      st.rejected['batch-fail'] = (st.rejected['batch-fail'] || 0) + slice.length;
      continue;
    }
    for (const x of slice) {
      const v = out[x.id];
      const why = valid(x.zh, x.en, v, lang);
      if (why) { st.rejected[why] = (st.rejected[why] || 0) + 1; if (APPLY) delete ui[x.zh][lang]; continue; }
      if (APPLY) { ui[x.zh][lang] = String(v).trim(); ui[x.zh].source = provider.name; }
      st.ok += 1;
    }
    process.stdout.write(`\r  ${lang} ${Math.min(i + CHUNK, todo.length)}/${todo.length}`);
  }
  process.stdout.write('\n');
  summary[lang] = st;
  if (APPLY) saveCache(cache);
}

for (const st of Object.values(summary)) {
  const rej = Object.values(st.rejected).reduce((a, b) => a + b, 0);
  console.log(`${st.lang}  通过 ${st.ok}/${st.total}  拒收 ${rej} ${JSON.stringify(st.rejected)}`);
}
if (!APPLY) console.log('\n（试运行：加 --apply 才写盘）');
