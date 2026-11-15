/**
 * i18n 本地补全引擎（local-first）
 *
 * 设计目标（对应需求）：
 *   1. 译文一旦生成就落到本地文件（translation-cache.json + 语言包），运行时零 API 依赖；
 *   2. 没有 API Key 也能跑：缓存 → 术语表 → 兜底中文，链路不中断；
 *   3. 前后端「固定文案」统一走这套（前端语言包命名空间；后端固定文案复用同一术语表/缓存）；
 *   4. 动态内容（模型描述/CMS）后续调 API 时，把结果写回本文件的对应语言，长期沉淀；
 *   5. 新增语言只改 languages.ts + 跑一次同步，即可扩展。
 *
 * 命令行：
 *   node scripts/i18n/i18n-sync.mjs audit                     # 只审计，不写文件
 *   node scripts/i18n/i18n-sync.mjs seed-cache                # 把现有语言包的人工译文导入缓存（首次迁移）
 *   node scripts/i18n/i18n-sync.mjs sync [--langs=en-US,ja-JP,ko-KR] [--provider=auto|local|tencent] [--dry]
 *   node scripts/i18n/i18n-sync.mjs stats                     # 缓存与用量统计
 *
 * 环境变量（可选，仅 sync 且 provider=tencent 时需要）：
 *   TENCENT_SECRET_ID / TENCENT_SECRET_KEY     腾讯云机器翻译（每月 500 万字符免费）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = path.resolve(__dirname, '../..');
const FE_SRC = path.join(WEB_ROOT, 'src/web-frontend/src');

export const I18N_DIR = path.join(FE_SRC, 'i18n');
export const CACHE_FILE = path.join(I18N_DIR, 'translation-cache.json');
export const GLOSSARY_FILE = path.join(I18N_DIR, 'glossary.json');

// ==================== 命名空间（一个命名空间 = 一套语言包） ====================
export const NAMESPACES = [
  {
    id: 'frontend',
    label: '前台',
    dir: I18N_DIR,
    source: ['zh-CN.ts', 'zhCN'],
    targets: {
      'en-US': ['en-US.ts', 'enUS'], 'fr-FR': ['fr-FR.ts', 'frFR'], 'ru-RU': ['ru-RU.ts', 'ruRU'],
      'es-ES': ['es-ES.ts', 'esES'], 'ar-SA': ['ar-SA.ts', 'arSA'],
      'de-DE': ['de-DE.ts', 'deDE'], 'pt-BR': ['pt-BR.ts', 'ptBR'],
      'ja-JP': ['ja-JP.ts', 'jaJP'], 'ko-KR': ['ko-KR.ts', 'koKR'],
    },
  },
  {
    id: 'admin',
    label: '后台核心',
    dir: path.join(FE_SRC, 'admin/core/i18n'),
    source: ['admin-zh-CN.ts', 'adminZhCN'],
    targets: {
      'en-US': ['admin-en-US.ts', 'adminEnUS'], 'fr-FR': ['admin-fr-FR.ts', 'adminFrFR'],
      'ru-RU': ['admin-ru-RU.ts', 'adminRuRU'], 'es-ES': ['admin-es-ES.ts', 'adminEsES'],
      'ar-SA': ['admin-ar-SA.ts', 'adminArSA'],
      'de-DE': ['admin-de-DE.ts', 'adminDeDE'], 'pt-BR': ['admin-pt-BR.ts', 'adminPtBR'],
      'ja-JP': ['admin-ja-JP.ts', 'adminJaJP'], 'ko-KR': ['admin-ko-KR.ts', 'adminKoKR'],
    },
  },
  {
    id: 'admin-locales',
    label: '后台 Refine 语言包',
    dir: path.join(FE_SRC, 'admin/core/providers/locales'),
    defaultExport: true,
    source: ['zh-CN.ts', 'default'],
    targets: {
      'en-US': ['en-US.ts', 'default'], 'fr-FR': ['fr-FR.ts', 'default'], 'ru-RU': ['ru-RU.ts', 'default'],
      'es-ES': ['es-ES.ts', 'default'], 'ar-SA': ['ar-SA.ts', 'default'],
      'de-DE': ['de-DE.ts', 'default'], 'pt-BR': ['pt-BR.ts', 'default'],
      'ja-JP': ['ja-JP.ts', 'default'], 'ko-KR': ['ko-KR.ts', 'default'],
    },
  },
];

// ==================== 语言清单（读 languages.ts，单一真源） ====================
export function loadLanguages() {
  const p = path.join(I18N_DIR, 'languages.ts');
  const src = fs.readFileSync(p, 'utf8');
  const out = [];
  const re = /'([a-z]{2}-[A-Z]{2})':\s*\{([\s\S]*?)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const code = m[1];
    const body = m[2];
    // 从块内取字段值（不用 RegExp 拼接，避免转义踩坑）
    const pick = (k) => {
      const i = body.indexOf(`${k}:`);
      if (i < 0) return undefined;
      const rest = body.slice(i + k.length + 1);
      const q = rest.match(/['"]([^'"]*)['"]/);
      return q ? q[1] : undefined;
    };
    out.push({
      code,
      name: pick('name') || code,
      nativeName: pick('nativeName') || code,
      dir: pick('dir') || 'ltr',
      enabled: !/enabled:\s*false/.test(body),
    });
  }
  if (!out.length) throw new Error('无法从 languages.ts 解析语言清单');
  return out;
}

// ==================== 载入 / 展平 / 生成 ====================
/** 载入任意语言包（Node 24 直接 import .ts；失败回退 typescript 转译） */
export async function loadLangPack(file, exportName) {
  if (!fs.existsSync(file)) return null;
  const url = `${pathToFileURL(file).href}?t=${Date.now()}`;
  try {
    const mod = await import(url);
    return mod[exportName] ?? mod.default ?? null;
  } catch {
    const ts = (await import('typescript')).default;
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
    return mod[exportName] ?? mod.default ?? null;
  }
}

/** 展平成 [{path:['a','b'], value:'...'}]，只取字符串叶子（数组按索引展开） */
export function flatten(obj, prefix = [], out = []) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (typeof item === 'string') out.push({ path: [...prefix, k, String(i)], value: item });
        else if (item && typeof item === 'object') flatten(item, [...prefix, k, String(i)], out);
      });
    } else if (v && typeof v === 'object') {
      flatten(v, [...prefix, k], out);
    } else if (typeof v === 'string') {
      out.push({ path: [...prefix, k], value: v });
    }
  }
  return out;
}

export const pathKey = (p) => p.join('.');

/**
 * 译文与中文原文相同，是否属于"合法的中日同形词"（唯一判定口径，三处脚本共用）。
 * 例：最新 / 保存 / 通知 / 正面 / 💾 保存 / {{years}}年前 在日文里写法与中文相同，是正确结果。
 */
export function sameAsSourceIsValid(zh, lang) {
  if (lang !== 'ja-JP') return false;
  if (!zh || zh.length > 14) return false;
  const core = String(zh)
    .replace(/\{\{[^}]+\}\}|\{[^}]+\}/g, '') // 占位符
    .replace(/[.\s…・\u3000]/g, '')
    .replace(/[\u2190-\u21FF\u25A0-\u25FF\u2600-\u27BF\uFE0F\u{1F000}-\u{1FAFF}]/gu, ''); // 箭头/几何/emoji
  if (!core) return false;
  if (/[，。！？、；：,!?;:]/.test(core)) return false;
  return /^[\u4e00-\u9fffA-Za-z0-9]+$/.test(core);
}

// 品牌/产品名在各语种里保留中文是正确做法（知天下、混元…），质检时必须先剔除再判"中文残留"
export const BRAND_CJK = /知天下|混元|腾讯云|腾讯|阿里云|阿里|企业微信|微信|钉钉|飞书|鸿蒙|华为|小米|抖音|快手|百度|通义|豆包/g;
export function stripBrand(s) { return String(s || '').replace(BRAND_CJK, ''); }

function getByPath(obj, p) {
  let cur = obj;
  for (const k of p) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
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

const isIdent = (k) => /^[A-Za-z_$][\w$]*$/.test(k);
const quoteKey = (k) => (isIdent(k) ? k : `'${k.replace(/'/g, "\\'")}'`);
const quoteVal = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/** 按「真源结构」生成 TS 语言包源码（key 顺序 = 中文包顺序） */
export function emitTs(exportName, sourceObj, valueOf, headerLines = []) {
  const lines = [...headerLines, `export const ${exportName} = {`];
  const walk = (srcNode, node, indent) => {
    const pad = ' '.repeat(indent);
    for (const [k, v] of Object.entries(srcNode)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        lines.push(`${pad}${quoteKey(k)}: {`);
        walk(v, node?.[k], indent + 2);
        lines.push(`${pad}},`);
      } else {
        lines.push(`${pad}${quoteKey(k)}: ${quoteVal(valueOf(k, v, node?.[k]))},`);
      }
    }
  };
  walk(sourceObj, null, 2);
  lines.push('};', '');
  return lines.join('\n');
}

// ==================== 术语表 ====================
export function loadGlossary() {
  return JSON.parse(fs.readFileSync(GLOSSARY_FILE, 'utf8'));
}

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));

/**
 * 用占位符把术语保护起来再送翻译，翻完换回目标语言术语。
 * 这样不依赖任何一家 API 的"术语库"功能，换 provider 结果一致。
 */
export function maskTerms(text, glossary, lang) {
  const terms = Object.keys(glossary.terms || {}).sort((a, b) => b.length - a.length);
  let masked = text;
  const map = {};
  let i = 0;
  for (const term of terms) {
    if (!masked.includes(term)) continue;
    const translated = glossary.terms[term]?.[lang];
    if (!translated) continue;
    const token = `\u2063${i}\u2063`; // 不可见分隔符包住序号，翻译器不会改动
    masked = masked.split(term).join(token);
    map[token] = translated;
    i += 1;
  }
  for (const p of glossary.protected || []) {
    if (!masked.includes(p)) continue;
    const token = `\u2063p${i}\u2063`;
    masked = masked.split(p).join(token);
    map[token] = p;
    i += 1;
  }
  return { masked, map };
}

export function unmaskTerms(text, map) {
  let out = String(text || '');
  for (const [token, val] of Object.entries(map)) out = out.split(token).join(val);
  return out;
}

/** 纯术语直译：整句就是术语，或整句被术语完全覆盖（替换后不再含中文）才采用 */
export function translateByGlossary(text, glossary, lang) {
  const exact = glossary.terms?.[text]?.[lang];
  if (exact) return exact;
  const { masked, map } = maskTerms(text, glossary, lang);
  if (!Object.keys(map).length) return null;
  const replaced = unmaskTerms(masked, map);
  return hasCJK(replaced) ? null : replaced;
}

// ==================== 本地译文缓存 ====================
export function loadCache() {
  if (!fs.existsSync(CACHE_FILE)) {
    return { version: 1, note: '本地译文库：按中文原文索引。人工可直接改这里，脚本默认不覆盖已有译文（--force 例外）。', namespaces: {}, usage: { chars: 0 } };
  }
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    c.namespaces ||= {};
    c.usage ||= { chars: 0 };
    return c;
  } catch {
    return { version: 1, namespaces: {}, usage: { chars: 0 } };
  }
}

export function saveCache(cache) {
  const ordered = { version: cache.version, note: cache.note, updatedAt: new Date().toISOString(), namespaces: cache.namespaces, usage: cache.usage };
  // 原子写：先写临时文件再 rename，避免并发/中断时留下半截 JSON，或被别的进程读到残缺快照
  const tmp = `${CACHE_FILE}.tmp-${process.pid}`;
  const body = `${JSON.stringify(ordered, null, 2)}\n`;
  fs.writeFileSync(tmp, body, 'utf8');
  try {
    fs.renameSync(tmp, CACHE_FILE);
  } catch {
    // Windows 上目标文件被编辑器/dev server 占用时 rename 会 EPERM ⇒ 退回原地覆盖
    fs.writeFileSync(CACHE_FILE, body, 'utf8');
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

export function cacheGet(cache, ns, text, lang) {
  return cache.namespaces?.[ns]?.[text]?.[lang];
}

export function cacheSet(cache, ns, text, lang, value, source) {
  cache.namespaces[ns] ||= {};
  cache.namespaces[ns][text] ||= {};
  cache.namespaces[ns][text][lang] = value;
  cache.namespaces[ns][text].source = source;
  cache.namespaces[ns][text].updatedAt = new Date().toISOString().slice(0, 10);
}
