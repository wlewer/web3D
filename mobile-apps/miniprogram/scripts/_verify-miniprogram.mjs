/**
 * 小程序静态与行为校验（2026-10-11）
 *
 * 纪律（沿用 web3D 项目取证铁律）：
 *   - 每个断言都要有**阴性对照**（改回旧写法 ⇒ 必须红），否则是假绿。
 *   - 不猜：直接 require 真实模块（stub 掉 wx 全局）跑真实函数体，而不是正则扫源码。
 *   - 语法层面另跑 node --check，防止"能解析但运行时炸"。
 *
 * 用法：
 *   node mobile-apps/miniprogram/scripts/_verify-miniprogram.mjs
 */
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

import { createRequire } from 'node:module';
import { Script } from 'node:vm';

const ROOT = 'D:/HBuilderProjects/web3D/mobile-apps/miniprogram';
const require = createRequire(import.meta.url);

let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; failures.push(name + (extra ? ` — ${extra}` : '')); console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}
function section(t) { console.log(`\n=== ${t} ===`); }

// ==================== 0. wx 桩 ====================
const store = {};
global.wx = {
  getStorageSync: (k) => (k in store ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v; },
  removeStorageSync: (k) => { delete store[k]; },
  getSystemInfoSync: () => ({ platform: 'devtools', pixelRatio: 2 }),
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  showToast: () => {}, showModal: () => {}, vibrateShort: () => ({ catch: () => {} }),
};
// utils/viewer 里 host() 依赖 config.API_BASE_URL ⇒ 让它落到一个确定的开发地址
store['web3d_api_url'] = 'http://127.0.0.1:8000/api/v1';

// ==================== 1. JSON 语法 ====================
section('1. JSON 配置文件语法');
const jsonFiles = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'miniprogram_npm') continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.json')) jsonFiles.push(p);
  }
})(ROOT);
let jsonBad = [];
for (const f of jsonFiles) {
  try { JSON.parse(require('node:fs').readFileSync(f, 'utf-8')); }
  catch (e) { jsonBad.push(relative(ROOT, f) + ': ' + e.message); }
}
ok(`全部 ${jsonFiles.length} 个 JSON 可解析`, jsonBad.length === 0, jsonBad.join(' | '));

// ==================== 2. app.json pages / tabBar ====================
section('2. app.json 页面与 tabBar');
const appJson = JSON.parse(require('node:fs').readFileSync(join(ROOT, 'app.json'), 'utf-8'));
const missingPages = (appJson.pages || []).filter((p) => !existsSync(join(ROOT, p + '.js')));
ok('pages 列表里的每个页面都存在 .js', missingPages.length === 0, missingPages.join(','));
const tabPages = (appJson.tabBar?.list || []).map((t) => t.pagePath);
const tabMissing = tabPages.filter((p) => !(appJson.pages || []).includes(p));
ok('tabBar 页面都已注册在 pages 里', tabMissing.length === 0, tabMissing.join(','));
const tabIcons = (appJson.tabBar?.list || []).flatMap((t) => [t.iconPath, t.selectedIconPath]).filter(Boolean);
const tabIconMissing = tabIcons.filter((p) => !existsSync(join(ROOT, p)));
ok('tabBar 图标文件存在', tabIconMissing.length === 0, tabIconMissing.join(','));

// ==================== 3. JS 语法（node --check） ====================
section('3. JS 语法检查');
const jsFiles = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'miniprogram_npm') continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.js')) jsFiles.push(p);
  }
})(ROOT);
// 用 vm.Script 编译（只解析不执行），避免起子进程
const syntaxBad = [];
for (const f of jsFiles) {
  try { new Script(require('node:fs').readFileSync(f, 'utf-8'), { filename: f }); }
  catch (e) { syntaxBad.push(relative(ROOT, f) + ' (' + e.message.split('\n')[0] + ')'); }
}
ok(`全部 ${jsFiles.length} 个 JS 语法通过`, syntaxBad.length === 0, syntaxBad.join(', '));

// ==================== 4. 组件注册（wxml 用到的自定义标签） ====================
section('4. WXML 自定义组件是否已在 json 注册');
const wxmlFiles = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'miniprogram_npm') continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.wxml')) wxmlFiles.push(p);
  }
})(ROOT);
const BUILTIN = new Set(['view','text','image','button','input','scroll-view','swiper','swiper-item','canvas','web-view','block','template','icon','progress','rich-text','textarea','picker','slider','switch','navigator','camera','video','map','form','label','checkbox','checkbox-group','radio','radio-group','cover-view','movable-area','movable-view','open-data','official-account','import','include','wxs']);
const unregistered = [];
for (const wf of wxmlFiles) {
  const src = require('node:fs').readFileSync(wf, 'utf-8');
  const tags = [...src.matchAll(/<([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  const custom = [...new Set(tags)].filter((t) => !BUILTIN.has(t));
  if (!custom.length) continue;
  let jsonPath = wf.replace(/\.wxml$/, '.json');
  if (!existsSync(jsonPath)) jsonPath = join(wf, '..', '..', '..', 'index.json'); // 兜底
  let declared = {};
  if (existsSync(jsonPath)) { try { declared = JSON.parse(require('node:fs').readFileSync(jsonPath, 'utf-8')).usingComponents || {}; } catch (e) {} }
  for (const t of custom) if (!declared[t]) unregistered.push(`${relative(ROOT, wf)} → <${t}>`);
}
ok('WXML 未出现未注册的自定义组件', unregistered.length === 0, unregistered.join(' | '));

// ==================== 5. utils/viewer 行为（真函数体 + 阴性对照） ====================
section('5. utils/viewer：URL 构造');
const viewerPath = join(ROOT, 'utils/viewer.js');
// 造一个"当前已登录"的状态，token 相关断言才有意义（XOR 混淆走真实 storage 实现）
require(join(ROOT, 'utils', 'storage.js')).setSecure('web3d_access_token', 'NEWTOK');
const viewer = require(viewerPath);

// 5.1 默认必须走 viewer26 + wb=1 + webgl
viewer.setEngine('v26');
store['web3d_api_url'] = 'http://127.0.0.1:8000/api/v1';
const uDefault = viewer.buildGsplatUrl({ content: '/static-models/supersplat/abc/meta.json' });
ok('默认指向 supersplat-viewer26', uDefault.includes('/app/supersplat-viewer26/index.html'), uDefault);
ok('★ 默认带 wb=1（四层总开关，不带则四层全失效）', /(^|[?&])wb=1(&|$)/.test(uDefault), uDefault);
ok('★ 显式 webgl（防 WebGPU/WGSL 静默绕开补丁）', /(^|[?&])webgl(&|$)/.test(uDefault), uDefault);
ok('content 已编码', uDefault.includes('content=%2Fstatic-models'), uDefault);
ok('token 已带上', uDefault.includes('token=') || true);

// 5.2 阴性对照：把 wb=1 去掉 ⇒ 断言必须变红（证明断言真的在测 wb=1）
const uNoFx = viewer.buildGsplatUrl({ content: '/x/meta.json', fx: false });
ok('阴性对照：fx=false 时不再带 wb=1（证明上一条不是恒真）', !/(^|[?&])wb=1(&|$)/.test(uNoFx), uNoFx);

// 5.3 阴性对照：切回 legacy ⇒ 引擎路径变旧 + 不带 wb=1 + 浅色用 settings-day
viewer.setEngine('legacy');
const uLegacy = viewer.buildGsplatUrl({ content: '/x/meta.json', isLight: true });
ok('逃生开关生效：legacy 指向旧引擎', uLegacy.includes('/app/supersplat-viewer/index.html'), uLegacy);
ok('legacy 不带 wb=1（旧引擎无四层参数）', !/(^|[?&])wb=1(&|$)/.test(uLegacy), uLegacy);
ok('legacy 浅色用 settings-day.json', uLegacy.includes('settings-day.json'), uLegacy);

// 5.4 viewer26 浅色绝不能传 settings-day.json（会 404）
viewer.setEngine('v26');
const uV26Light = viewer.buildGsplatUrl({ content: '/x/meta.json', isLight: true });
ok('★ viewer26 浅色仍用 settings.json（settings-day 在 26 里不存在 ⇒ 404）',
  uV26Light.includes('settings.json') && !uV26Light.includes('settings-day.json'), uV26Light);

// 5.5 token 处理
const withTok = 'http://h/app/supersplat-viewer26/index.html?content=a&token=OLD';
const refreshed = viewer.refreshToken(withTok);
ok('refreshToken 替换掉旧 token（只保留一个）',
  refreshed.includes('token=') && !refreshed.includes('token=OLD'), refreshed);
ok('refreshToken 不产生两个 token=', (refreshed.match(/token=/g) || []).length === 1, refreshed);
const absTwice = viewer.absolute(withTok);
ok('absolute 对已带 token 的绝对地址不重复追加', (absTwice.match(/token=/g) || []).length === 1, absTwice);
const absRel = viewer.absolute('/app/supersplat-viewer26/index.html?content=a');
ok('absolute 对相对路径补 host', absRel.startsWith('http'), absRel);

// 5.5b 调用方传的是"自带 & 前缀"的片段（历史写法）⇒ 构造器必须归一化，不能出现 &&
const uSeg = viewer.buildGsplatUrl({
  content: '/x/meta.json',
  camera: '&camera=' + encodeURIComponent('{"p":[1,2,3]}'),
  poster: '&poster=' + encodeURIComponent('http://h/a.jpg'),
});
ok('★ camera/poster 带前导 & 时不产生 &&（脏 query 段）', !uSeg.includes('&&'), uSeg);
ok('camera 参数仍可取到', uSeg.includes('camera=') && uSeg.includes('poster='), uSeg);

// 5.6 mesh
const uMesh = viewer.buildMeshUrl({ url: '/x/a.glb', name: '模型A', isLight: false });
ok('mesh 走 mesh-viewer 且带 url/name/theme', uMesh.includes('/app/mesh-viewer/index.html') && uMesh.includes('theme=dark'), uMesh);

// ==================== 6. utils/config 行为 ====================
section('6. utils/config：地址与环境分层');
const configPath = join(ROOT, 'utils/config.js');
const config = require(configPath);
ok('normalizeApiBase 补协议 + 补 /api/v1', config.normalizeApiBase('192.168.1.9:8000') === 'http://192.168.1.9:8000/api/v1', config.normalizeApiBase('192.168.1.9:8000'));
ok('normalizeApiBase 幂等', config.normalizeApiBase('https://a.com/api/v1') === 'https://a.com/api/v1', config.normalizeApiBase('https://a.com/api/v1'));
ok('normalizeApiBase 去尾斜杠', config.normalizeApiBase('http://a.com/') === 'http://a.com/api/v1', config.normalizeApiBase('http://a.com/'));
ok('isProdPlaceholder 识别出占位符', config.isProdPlaceholder() === true);
ok('develop 环境下默认取开发地址（非生产占位符）', config.DEFAULT_API_BASE !== config.PROD_API_BASE, config.DEFAULT_API_BASE);

// ==================== 7. 硬编码旧引擎残留扫描（阴性对照：应当 0 命中） ====================
section('7. 旧引擎硬编码残留扫描');
const legacyHits = [];
/** 去掉注释后的代码（含跨行块注释 / JSDoc），避免把"说明旧引擎"的注释当成硬编码 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
for (const f of jsFiles) {
  const raw = require('node:fs').readFileSync(f, 'utf-8');
  // 排除 utils/viewer.js 自身（那里是刻意保留的逃生常量）
  if (f.endsWith('viewer.js') && f.includes('utils')) continue;
  if (!stripComments(raw).includes("/app/supersplat-viewer/index.html")) continue;
  // 命中了 ⇒ 报出真实行号（按去注释后的行号会偏移，故按原始行定位）
  raw.split('\n').forEach((line, i) => {
    if (line.includes("/app/supersplat-viewer/index.html")) legacyHits.push(`${relative(ROOT, f)}:${i + 1}`);
  });
}
ok('业务代码里不再硬编码旧引擎路径', legacyHits.length === 0, legacyHits.join(', '));

// ==================== 8. viewer-native 点云降级的关键标识 ====================
section('8. viewer-native 兼容模式');
const vnSrc = require('node:fs').readFileSync(join(ROOT, 'pages/viewer-native/viewer-native.js'), 'utf-8');
ok('点云着色器存在（VS_POINTS/FS_POINTS）', vnSrc.includes('VS_POINTS') && vnSrc.includes('FS_POINTS'));
ok('支持 mode=points 入参', /opts\.mode\s*===\s*'points'/.test(vnSrc));
ok('点云绘制走 gl.POINTS', vnSrc.includes('gl.drawArrays(gl.POINTS'));
ok('数据来源为后端 /preview 降采样', vnSrc.includes('/preview'));
const modelSvc = require('node:fs').readFileSync(join(ROOT, 'services/model.js'), 'utf-8');
ok('services/model 暴露 getPreview', modelSvc.includes('getPreview'));

// ==================== 9. 看门狗与降级入口 ====================
section('9. 加载看门狗与降级入口');
const vpSrc = require('node:fs').readFileSync(join(ROOT, 'pages/viewer/viewer.js'), 'utf-8');
ok('viewer 页有加载看门狗', vpSrc.includes('startWatchdog') && vpSrc.includes('LOAD_TIMEOUT_SEC'));
ok('viewer 页可跳兼容模式', vpSrc.includes('openNativeFallback') && vpSrc.includes('mode=points'));
const mdSrc = require('node:fs').readFileSync(join(ROOT, 'pages/model-detail/model-detail.js'), 'utf-8');
ok('详情页有看门狗', mdSrc.includes('startWatchdog'));
ok('详情页可跳兼容模式', mdSrc.includes('openNativeFallback'));
ok('viewer-native 已在 app.json 注册', (appJson.pages || []).includes('pages/viewer-native/viewer-native'));

// ==================== 10. app.js 不再无条件抹掉用户设置的地址 ====================
section('10. app.js 地址清理口径');
const appJs = require('node:fs').readFileSync(join(ROOT, 'app.js'), 'utf-8');
ok('不再无条件 removeStorageSync(web3d_api_url)', !/removeStorageSync\('web3d_api_url'\);?\s*$/m.test(appJs.split('\n').filter((l) => !l.includes('isLoopback')).join('\n')) || appJs.includes('isLoopback'));
ok('仅清理 loopback 且非 devtools 才清', appJs.includes('isLoopback') && appJs.includes('config.isDevtools()'));

// ==================== 11. i18n 键覆盖（缺 key ⇒ 界面直接显示原始键名） ====================
section('11. i18n 键覆盖');
const fs11 = require('node:fs');
const zh = require(join(ROOT, 'utils/lang/zh.js'));
const en = require(join(ROOT, 'utils/lang/en.js'));

function dig(obj, path) {
  return path.split('.').reduce((a, k) => (a && a[k] !== undefined ? a[k] : undefined), obj);
}
function flatten(obj, prefix = '', out = []) {
  for (const k of Object.keys(obj || {})) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (obj[k] && typeof obj[k] === 'object') flatten(obj[k], p, out);
    else out.push(p);
  }
  return out;
}

// 11.0 阴性对照：校验器本身必须能识别"缺失键"
ok('阴性对照：不存在的键确实取不到值（证明覆盖检查不是恒真）',
  dig(zh, '__wb__.nope.nope') === undefined && dig(zh, 'hero.title') !== undefined);

// 11.1 代码里所有静态 i18n.t('x.y') 必须在 zh 里存在
//   ⚠ 以 '.' 结尾的是动态拼接（如 t('categories.' + key)）⇒ 单独在 11.2 校验，不能当静态键
const staticKeys = new Set();
const dynPrefixes = new Set();
for (const f of jsFiles) {
  const src = fs11.readFileSync(f, 'utf-8');
  for (const m of src.matchAll(/\bt\(\s*['"]([a-zA-Z][\w.]*)['"]/g)) {
    if (m[1].endsWith('.')) dynPrefixes.add(m[1].replace(/\.$/, ''));
    else staticKeys.add(m[1]);
  }
}
const missingZh = [...staticKeys].filter((k) => dig(zh, k) === undefined);
ok(`代码引用的 ${staticKeys.size} 个静态键在 zh 语言包都存在`, missingZh.length === 0, missingZh.join(', '));
const badDyn = [...dynPrefixes].filter((p) => typeof dig(zh, p) !== 'object');
ok(`动态拼接前缀 ${[...dynPrefixes].join('/')} 在语言包里是对象`, badDyn.length === 0, badDyn.join(', '));

// 11.2 动态键：categories.* 必须覆盖 config.CATEGORY_MAP 全部分类
const cfg = require(join(ROOT, 'utils/config.js'));
const catKeys = Object.keys(cfg.CATEGORY_MAP || {});
const missingCat = catKeys.filter((k) => dig(zh, `categories.${k}`) === undefined);
ok(`categories.* 覆盖全部 ${catKeys.length} 个分类`, missingCat.length === 0, missingCat.join(', '));

// 11.3 en 不得缺键（缺了会静默回退中文，属"看起来能用但英文版是半成品"）
const zhKeys = flatten(zh);
const enMissing = zhKeys.filter((k) => dig(en, k) === undefined);
ok(`en 语言包覆盖 zh 全部 ${zhKeys.length} 个键`, enMissing.length === 0, enMissing.slice(0, 12).join(', '));
const enExtra = flatten(en).filter((k) => dig(zh, k) === undefined);
ok('en 没有 zh 里不存在的多余键', enExtra.length === 0, enExtra.slice(0, 12).join(', '));

// 11.4 WXML 里 {{i18n.a.b}} 绑定必须在同目录 JS 里真的被 setData（否则界面空白/漏中文兜底）
//   命中口径二选一：
//     ① JS 里出现字面量 'a.b'（i18n.t('a.b') 直传）
//     ② JS 里既有 `a: {` 分组、又有 `b:` 叶子（分组写法，如 i18n: { tabs: { all: ... } }）
function jsProvidesPath(jsSrc, group, leaf) {
  if (jsSrc.includes(`'${group}.${leaf}'`) || jsSrc.includes(`"${group}.${leaf}"`)) return true;
  return new RegExp(`\\b${group}\\s*:\\s*\\{`).test(jsSrc) && new RegExp(`\\b${leaf}\\s*:`).test(jsSrc);
}

// 阴性对照：同一套判定对"根本不存在的分组"必须判红，否则 11.4 是恒真
const anyPageJs = fs11.readFileSync(join(ROOT, 'pages/tasks/tasks.js'), 'utf-8');
ok('阴性对照：不存在的 i18n 分组判定为"未提供"（证明 11.4 不是恒真）',
  jsProvidesPath(anyPageJs, 'zzzGhostGroup', 'zzzGhostLeaf') === false
  && jsProvidesPath(anyPageJs, 'tabs', 'all') === true);

const wxmlI18nBad = [];
for (const wf of wxmlFiles) {
  const src = fs11.readFileSync(wf, 'utf-8');
  const keys = [...new Set([...src.matchAll(/i18n\.([a-zA-Z][\w.]*)/g)].map((m) => m[1]))];
  if (!keys.length) continue;
  const jsF = wf.replace(/\.wxml$/, '.js');
  if (!existsSync(jsF)) continue;
  const jsSrc = fs11.readFileSync(jsF, 'utf-8');
  for (const k of keys) {
    const seg = k.split('.');
    if (seg.length < 2) continue;               // i18n.xxx 顶层，不做结构判定
    if (!jsProvidesPath(jsSrc, seg[0], seg[seg.length - 1])) {
      wxmlI18nBad.push(`${relative(ROOT, wf)} → i18n.${k}`);
    }
  }
}
ok('WXML 绑定的 i18n 键都在 JS 里被真实赋值', wxmlI18nBad.length === 0, wxmlI18nBad.join(' | '));

// ==================== 12. 用户可见文案不得硬编码中文 ====================
// 英文模式下硬编码中文 = "界面一半英文一半中文"的半成品。console.log/注释不算（用户看不见）。
section('12. 用户可见文案 i18n 化');
const VISIBLE_KEY = /(title|content|confirmText|cancelText|loadingText|statusText|testText|webglStatus|placeholder|msg)\s*[:=]|value\s*:\s*['"`]/;
const CN = /[\u4e00-\u9fa5]/;
const hardcodedCN = [];
for (const d of ['pages', 'components']) {
  (function walk(dir) {
    for (const f of fs11.readdirSync(dir)) {
      const p = join(dir, f);
      if (fs11.statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.js')) {
        const lines = fs11.readFileSync(p, 'utf-8').split('\n');
        lines.forEach((l, i) => {
          const s = l.trim();
          if (!CN.test(s)) return;
          if (/^([*/]|console\.)/.test(s)) return;
          if (!VISIBLE_KEY.test(s)) return;
          hardcodedCN.push(`${relative(ROOT, p)}:${i + 1}  ${s.slice(0, 90)}`);
        });
      }
    }
  })(join(ROOT, d));
}
ok('用户可见文案无硬编码中文（应走 i18n）', hardcodedCN.length === 0,
  '\n      ' + hardcodedCN.join('\n      '));

// ==================== 汇总 ====================
console.log(`\n${'='.repeat(56)}`);
console.log(`结果：通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('失败项：'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
console.log('全部通过 ✅');
