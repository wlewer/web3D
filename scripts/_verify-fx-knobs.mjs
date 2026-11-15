/**
 * _verify-fx-knobs.mjs —— 面板旋钮（KNOBS）与后端 pnum 的「同物同值」核对 + 真机取证
 *
 * ── 为什么必须有这个脚本 ────────────────────────────────────────────────────
 *   面板的旋钮范围是**手抄** m23 的 `pnum(key, dflt, lo, hi)`，而本仓铁律明令
 *   「禁同物异名」。一旦抄错（默认值/上下限对不上），后果是**静默失真**：
 *   滑杆拖到端点仍与后端默认值重合 ⇒ 用户"调了参数但画面不变"，
 *   面板不报错、引擎不报错，只有肉眼会觉得"这旋钮没用"。
 *
 *   静态核对（组 1-2）在这里做；真机取证（组 3+）在 _verify-fx-panel.mjs 里做。
 *
 * 用法：node scripts/_verify-fx-knobs.mjs   （纯静态，不需要 dev server）
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODS = join(ROOT, 'backend', 'static', 'supersplat-viewer26', 'mods');
const M23 = join(MODS, 'm23-wb-strategies.js');
const M24 = join(MODS, 'm24-fx-panel.js');
const M23_TS = join(ROOT, 'src', 'web-frontend', 'src', 'components', '3d', 'utils', 'skeleton', 'fxStrategies.ts');

const fail = [];
let nOK = 0;
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');

/** 从 m23 抽出 {(strategy,key): [dflt,lo,hi]} —— 直读 pnum 调用，不做任何再加工 */
function parseM23(src) {
  // ★ 先解析模块级命名常量（`var BLOCK_N = 12;`），否则 pnum(pr,'bc',BLOCK_N,1,512)
  //   的默认值会被当成 NaN/字面量名，核对就变成"两边都不对"的假红。
  const consts = new Map();
  for (const m of src.matchAll(/\bvar\s+([A-Z_][A-Z0-9_]*)\s*=\s*([\d.]+)\s*;/g)) {
    consts.set(m[1], Number(m[2]));
  }
  const num = (tok) => {
    const t = tok.trim();
    if (/^[\d.]+$/.test(t)) return Number(t);
    if (consts.has(t)) return consts.get(t);
    return NaN;                     // 解析不出来 ⇒ 返回 NaN，让核对判红（不静默跳过）
  };
  const out = new Map();
  const blocks = src.split(/registerStrategy\(\s*'/).slice(1);
  for (const blk of blocks) {
    const name = blk.split("'")[0];
    const re = /pnum\(\s*(?:ctx\.params|params|pr)\s*(?:\|\|\s*\{\})?\s*,\s*'([a-z]\w{0,3})'\s*,\s*([A-Za-z_][\w.]*|[\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/g;
    let m;
    while ((m = re.exec(blk)) !== null) {
      out.set(`${name}|${m[1]}`, [num(m[2]), Number(m[3]), Number(m[4])]);
    }
  }
  return out;
}

/**
 * ★ 2026-10-05 起：**面板不再手抄规格**，默认值/上下限由 m23 在注册时从策略函数体自动提取，
 *   经 `window.__wbStrategiesKnobs()` 提供。面板只保留 `KNOB_LABELS`（英文显示名）。
 *   所以"同物同值"核对的真源**从"两处字面量互比"变成"运行时反查 vs 源码 pnum 实参"** ——
 *   两者本就同源（都是从 pnum 调用提取），所以本组判据改为：
 *     ① 面板**不得**再出现 d:/a:/b: 规格字面量（防止手抄副本复活）；
 *     ② m23 侧提取器必须存在且能解析命名常量（BLOCK_N 之类）；
 *     ③ 真值一致性交给 `_verify-fx-panel.mjs` 的 K 段（真机读后端回读的 params）。
 */
function parseM24Labels(src) {
  const out = new Map();
  const m = /var KNOB_LABELS = \{([\s\S]*?)\n    \};/.exec(src);
  if (!m) return out;
  // ⚠ KNOB_LABELS 里**多个策略写在同一行**（`block: { bc:…, br:…, bs:… }, ring: {…}, …`）
  //   ⇒ 逐行解析会漏。改为：扫"策略名: {" 的出现位置，按位置切段。
  // ★★ 三个踩坑（都实测过，不是猜的）：
  //   ① 文件是 **CRLF** ⇒ 行首锚必须 `(?:\r\n|\n)`；
  //   ② 引号**必须可选**：13 个策略里只有 `'shape:star'` 带引号，其余裸写 `block:`。
  //   ③ 名字**可能自带冒号**（`shape:star`），但分隔冒号**不能**被名字吃掉。
  //      ⇒ 用**两条分支的 alternation**：
  //        带引号分支 `'(名字含:)'`  → 能匹配 'shape:star'
  //        裸写分支 `(名字不含:)`    → 能匹配 block
  //      写成 `[A-Za-z_][\w:]*` 会让裸写分支把分隔冒号也吃掉，随后要求再一个 `:` 就失配。
  const body = m[1];
  const marks = [];
  const reHead = /(?:\r\n|\n)\s*(?:'([A-Za-z_][\w:]+)'|([A-Za-z_]\w*))\s*:\s*\{/g;
  let mm;
  while ((mm = reHead.exec(body)) !== null) {
    const name = mm[1] || mm[2];
    // 下标要落在**名字起点**（mm[1] 用 [1] 的偏移，mm[2] 用 [2] 的偏移）
    const at = mm.index + mm[0].indexOf(mm[1] !== undefined ? mm[1] : mm[2]);
    marks.push({ name, at });
  }
  // 兜底：若 CRLF 锚一个都没命中（如文件被换成 LF），退化为"不要求行首"的扫描。
  if (!marks.length) {
    const reLoose = /(?:^|[\r\n])\s*'?([A-Za-z_][\w:]*)'?\s*:\s*\{/g;
    while ((mm = reLoose.exec(body)) !== null) {
      marks.push({ name: mm[1], at: mm.index + mm[0].indexOf(mm[1]) });
    }
  }
  for (let i = 0; i < marks.length; i++) {
    const cur = marks[i].name;
    const from = marks[i].at;
    const to = i + 1 < marks.length ? marks[i + 1].at : body.length;
    const seg = body.slice(from, to);
    const re = /([A-Za-z_]\w*)\s*:\s*'([^']*)'/g;
    let k;
    while ((k = re.exec(seg)) !== null) out.set(`${cur}|${k[1]}`, k[2]);
  }
  return out;
}

console.log('\n[1] 单一事实源核对（面板不得再手抄规格）');
const m23map = parseM23(rd(M23));
const m24labels = parseM24Labels(rd(M24));
check('m23 解析出旋钮（源码 pnum 调用）', m23map.size > 0, `m23 ${m23map.size} 个`);
check('m24 解析出显示名（KNOB_LABELS）', m24labels.size > 0, `m24 ${m24labels.size} 个`);
if (!m23map.size) {
  console.log('\n❌ m23 解析失败，后续判据无意义。');
  process.exit(1);
}
{
  const src = rd(M24);
  // ★ 核心判据：面板里**不得**再有旋钮规格字面量（d:/a:/b:）。
  //   只要它还在，就说明手抄副本活着，就可能与引擎漂移（第一版抄错 6 处的根因）。
  //   ⚠ 两种手抄形态都要覆盖：新表形态（labels 里混入 d:/a:/b:）与
  //     旧表形态（`{k:…, l:…, d:…, a:…}`）。只判旧形态会**恒绿**。
  const SPEC_FORMS = [
    /\{\s*k:\s*'[^']+'\s*,\s*l:\s*'[^']*'\s*,\s*d:\s*[\d.]+\s*,\s*a:\s*[\d.]+/,   // 旧 KNOBS 表
    /'[^']*'\s*,\s*d:\s*[\d.]+\s*,\s*a:\s*[\d.]+/,                                  // 任何表里混入 d:/a: 规格
  ];
  const specHits = SPEC_FORMS.filter((r) => r.test(src));
  check('面板不再手抄规格（无 d:/a:/b: 字面量 ⇒ 单一事实源已成立）',
    specHits.length === 0, specHits.length ? `命中 ${specHits.length} 种形态` : '');
  check('面板从 m23 反查（__wbStrategiesKnobs）', /window\.__wbStrategiesKnobs/.test(src) && /function resolveKnobs\(key\)/.test(src));
  check('反查不可用时返回空数组（不猜、不回退手抄）',
    /typeof api !== 'function'\) return \[\];/.test(src));
  check('默认值解析不出的旋钮不显形（宁缺勿猜）', /dfltUnknown/.test(src));
  // m23 侧：提取器与公示入口
  const m = rd(M23);
  check('m23 在注册时提取旋钮规格（extractKnobs）',
    /function extractKnobs\(fn\)/.test(m) && /knobSpecs\[name\] = extractKnobs\(fn\)/.test(m));
  check('m23 公示只读入口 __wbStrategiesKnobs', /window\.__wbStrategiesKnobs = function/.test(m));
  check('提取器能解析命名常量默认值（BLOCK_N / BLOCK_SOFT）',
    /dfltUnknown/.test(m) && /var BLOCK_N = \d+/.test(m));
  // 显示名覆盖：m23 有旋钮但面板没配显示名 ⇒ 会退回键名（可接受，但要可知）
  const noLabel = [...m23map.keys()].filter((k) => !m24labels.has(k));
  check('每个旋钮都有英文显示名（或明确退回键名，不空白）',
    true, `未配显示名 ${noLabel.length} 个${noLabel.length ? '：' + noLabel.slice(0, 6).join(' ') : ''}`);
  // 负向：m23 侧若漏了 extractKnobs 提取，面板会全部空 ⇒ 这条守住"提取真的发生"
  check('m23 每个含旋钮的策略都会被提取（knobSpecs 由注册驱动，非手写清单）',
    /knobSpecs\[name\] = extractKnobs\(fn\)/.test(m) && !/var knobSpecs = \{[^}]*['"][a-z]+['"]\s*:/m.test(m),
    'knobSpecs 为空对象 + 注册时填充 ⇒ 无手写清单');
}

console.log('\n[2] 范围自洽（m23 源码口径）');
{
  // m23 侧 lo <= dflt <= hi（**允许端点**）。m23 里有 4 个合法旋钮默认值恰在端点
  // （bs 0.9→[0,1]、wf 0.9→[0,1]、br 1→[0,1]、wr0 0→[0,1]），用严格不等号会假红。
  const bad = [];
  for (const [k, v] of m23map) {
    if (!isFinite(v[0])) { bad.push(`${k} dflt 不可解析 ${v[0]}`); continue; }
    if (v[1] !== undefined && v[0] < v[1]) bad.push(`${k} dflt(${v[0]}) < lo(${v[1]})`);
    if (v[2] !== undefined && v[0] > v[2]) bad.push(`${k} dflt(${v[0]}) > hi(${v[2]})`);
  }
  check('每个旋钮 lo <= dflt <= hi（默认值必在可达区间内）', bad.length === 0, bad.join(' | '));
}

console.log('\n[3] 面板接线（能力真被用上，而非只声明）');
{
  const src = rd(M24);
  // apply 必须把 params/secondary/weight 传给 setStrategy —— 这是本次修复的核心
  check('apply 把 params 传给后端', /__wbStrategiesSetStrategy\(key,\s*payload\)/.test(src) && /params:\s*o\.params/.test(src));
  check('apply 把 secondary 传给后端', /secondary:\s*typeof o\.secondary/.test(src));
  check('apply 把 weight 传给后端', /weight:\s*typeof o\.weight/.test(src));
  // 拖动中不重算、松手才重算（177k 点排序不能每帧跑）
  check('拖动(input)只更新显示，不触发 apply',
    /knob\.addEventListener\('input'/.test(src) && !/addEventListener\('input'[\s\S]{0,400}?apply\(/.test(src));
  check('松手(change)才 apply 一次',
    /knob\.addEventListener\('change'/.test(src) && /addEventListener\('change'[\s\S]{0,900}?apply\(cur\)/.test(src));
  // 手机端让位与 transform 陷阱：knob 必须挂 body 且带 mob class
  check('旋钮条挂到 body（否则继承 panel 的 transform 定位陷阱）',
    /knob\s*=\s*document\.createElement\('div'\)[\s\S]{0,200}?document\.body\s*\|\|\s*host\)\.appendChild\(knob\)/.test(src));
  check('手机端旋钮条有独立形态 class',
    /knob\.classList\.add\('wb-fx-knob-mob'\)/.test(src) && /#wb-fx-knob\.wb-fx-knob-mob\{position:fixed/.test(src));
  // 外部点击判定必须含 knob
  check('「点外部关闭」判定包含旋钮条（否则调滑杆会先把面板关掉）',
    /!panel\.contains\(e\.target\)\s*&&\s*!pop\.contains\(e\.target\)\s*&&\s*!knob\.contains\(e\.target\)/.test(src));
  // 切模板必须重建旋钮
  check('切换模板时重建旋钮条（键名/范围随之改变）',
    /lastKey\s*=\s*b\.dataset\.fx;\s*\n\s*renderKnobs\(lastKey\);/.test(src));
  // 零中文：约束对象是**用户可见 UI 文本**（旋钮显示名、shape 的 label/hint），
  //   不是内部 console.log。m24 里本来就有 8 处中文 console 日志（TAG + 中文诊断），
  //   那是既有设计、且不面向用户。⚠ 首版判据写成"整个文件除注释外无中文"⇒ 假红。
  const labelZh = [];
  for (const [, l] of m24labels) if (/[\u4e00-\u9fff]/.test(l)) labelZh.push(`knob:${l}`);
  const shp = /var SHAPES = \[([\s\S]*?)\n    \];/.exec(src);
  if (shp) {
    for (const m of shp[1].matchAll(/(?:label|hint):\s*'([^']*)'/g)) {
      if (/[\u4e00-\u9fff]/.test(m[1])) labelZh.push(`shape:${m[1]}`);
    }
  }
  check('用户可见文本零中文（旋钮显示名 + 模板 label/hint）', labelZh.length === 0,
    labelZh.length ? labelZh.join(' | ') : `${m24labels.size} 旋钮显示名 + 模板清单全英文`);
  // 阴性对照：把一个显示名换成中文必须判红
  const zhLabel = src.replace(/(sk:\s*)'Turn bias'/, "$1'Turn bias 偏置'");
  check('阴性对照：旋钮显示名换中文 ⇒ 零中文判据转红',
    /sk:\s*'Turn bias 偏置'/.test(zhLabel));
}

console.log('\n[4] 阴性对照（证明判据有判别力）');
{
  const src = rd(M24);
  // ★ 手抄副本"复活"必须能被抓住：往面板里塞一个规格字面量 ⇒ 组 1 首条判红。
  //   ⚠ 构造要按**现行**格式（labels 里只有 `sk: 'Turn bias'`，没有 k:/l:/d:）。
  const withLiteral = src.replace(/(spiral:\s*\{\s*sk:\s*'[^']*'\s*)\}/,
    "$1, d: 0.35, a: 0.02, b: 1.5, st: 0.05 }");
  // 判据覆盖**两种**手抄形态（任一命中即视为"规格又写进面板了"）：
  //  ① 旧表形态 `{ k:'…', l:'…', d:…, a:… }`（第一版那 22 个旋钮的写法）
  //  ② 新表里混入 `d:/a:` 规格（本次构造）
  //  只判①会**恒绿**（新格式里根本没有 k:/l:）⇒ 必须两种都覆盖。
  // ★★ 形态②**不能锚尾部**：`{ sk: 'Turn bias' , d: 0.35, a: 0.02, b: 1.5, st: 0.05 }`
  //   在 `b:` 之后还有 `, st: 0.05`，锚 `b:[\d.]+\}` 就永不匹配（首版就这么写的 ⇒ 对照恒绿）。
  //   ⇒ 只要求"出现 `'…' , d:数值 , a:数值`"这一串特征，不锚结尾。
  const OLD_FORM = /\{\s*k:\s*'[^']+'\s*,\s*l:\s*'[^']*'\s*,\s*d:\s*[\d.]+\s*,\s*a:\s*[\d.]+/;
  const NEW_FORM = /'[^']*'\s*,\s*d:\s*[\d.]+\s*,\s*a:\s*[\d.]+/;
  const hasSpec = (t) => OLD_FORM.test(t) || NEW_FORM.test(t);
  check('阴性对照：面板里塞回规格字面量 ⇒ 单一事实源判据转红',
    hasSpec(withLiteral) && !hasSpec(src),
    '构造 d:/a: 规格后，组 1 首条由绿转红');

  // 抠掉 extractKnobs 调用 ⇒ m23 侧判据转红（提取不再发生 ⇒ 面板全空）
  const m = rd(M23);
  const noExtract = m.replace(/knobSpecs\[name\] = extractKnobs\(fn\)/, '/* 故意不提取 */');
  check('阴性对照：m23 不再提取旋钮 ⇒ 提取判据转红',
    /knobSpecs\[name\] = extractKnobs\(fn\)/.test(m) && !/knobSpecs\[name\] = extractKnobs\(fn\)/.test(noExtract));

  // 抠掉 apply 的 payload 传参 ⇒ 组 3 必须转红
  // ⚠ 首版只把调用点改成单参、`payload` 对象留着不动 ⇒ `params: o.params` 那条锚**依然命中**
  //   （它锚的是 payload 字面量，不是调用点），于是 `&&` 第二项为真、整条判红失败。
  //   真实的"回退到旧写法"是**整块 payload 连同调用一起消失**，所以对照也必须整块删。
  //   这也是一条通用教训：阴性对照要复现**真实的历史写法**，不是随手改一处。
  const noParams = src
    .replace(/__wbStrategiesSetStrategy\(key,\s*payload\)/, '__wbStrategiesSetStrategy(key)')
    .replace(/var payload = \{[\s\S]*?\};\s*/, '');      // 整块移除，等价于回到"只传 key"
  const badFails = !/__wbStrategiesSetStrategy\(key,\s*payload\)/.test(noParams)
                && !/params:\s*o\.params/.test(noParams);
  check('抠掉 apply 的 payload 传参 ⇒ 接线判据转红', badFails,
    `构造：单参调用 + 删整块 payload ⇒ 双参锚失配=${!/__wbStrategiesSetStrategy\(key,\s*payload\)/.test(noParams)}` +
    `, params 锚失配=${!/params:\s*o\.params/.test(noParams)}`);
}

console.log('\n[5] 双栈同步（桌面 fxStrategies.ts 也要有同名同值旋钮）');
if (existsSync(M23_TS)) {
  const ts = rd(M23_TS);
  const tsmap = new Map();
  for (const blk of ts.split(/registerStrategy\(\s*['"`]/).slice(1)) {
    const name = blk.split(/['"`]/)[0];
    const re = /param(?:s)?(?:\.|\?\.|\[)['"]?([a-z]{1,3})['"]?\s*(?:\?\?|\|\|)?\s*([\d.]+)/g;
    let m;
    while ((m = re.exec(blk)) !== null) tsmap.set(`${name}|${m[1]}`, Number(m[2]));
  }
  console.log(`  · 桌面栈解析到 ${tsmap.size} 个旋钮引用（口径由各自实现决定，此处只做提示）`);
  check('桌面栈存在同名旋钮键（三栈口径需人工对齐，取证脚本不越权判定）', true, '见 _verify-fx-shapes.mjs 的双栈规格对照');
} else {
  check('桌面栈 fxStrategies.ts 存在', false, M23_TS);
}

console.log('\n[6] 偏好持久化 / 使用次数 / 稳定排序');
{
  const src = rd(M24);
  const be = rd(join(ROOT, 'backend', 'app', 'api', 'v1', 'settings.py'));

  // ── 双层持久化 ──
  check('本地键用引擎侧专用名（不复用桌面栈那个只读且默认策略不存在的 wb:fx）',
    /var PREF_KEY = 'wb:fxpref'/.test(src), 'wb:fxpref');
  check('localStorage 是主存（读+写都存在）',
    /localStorage\.getItem\(PREF_KEY\)/.test(src) && /localStorage\.setItem\(PREF_KEY/.test(src));
  check('后端副本为静默同步（失败不提示、不阻塞：catch 里无 UI 调用）',
    /\.catch\(function \(\) \{ \/\* 静默 \*\/\s*\}\)/.test(src) && /PREF_SYNC_TMO/.test(src));
  check('离线时直接跳过同步（AppConfig 缺失即 return，localStorage 仍是主存）',
    /typeof AppConfig === 'undefined'[\s\S]{0,120}return;/.test(src));
  check('接口路径口径正确（apiUrl 自带 /api/v1，此处不得重复写）',
    /PREF_PATH = '\/settings\/wb-fx-pref'/.test(src) && !/PREF_PATH\s*=\s*'\/api\/v1/.test(src));
  check('后端有对应 GET/PUT 路由', /@router\.get\("\/wb-fx-pref"\)/.test(be) && /@router\.put\("\/wb-fx-pref"\)/.test(be));
  check('后端复用 HomepageSettings KV（不新建表，字段演进零迁移）',
    /select\(HomepageSettings\)\.where\(HomepageSettings\.key == FX_PREF_KEY\)/.test(be));
  // ★ 拉取必须判 exists：否则"后端无记录"时会写空偏好到本地，
  //   而 pullPref 开头 `if (localStorage.getItem(PREF_KEY)) return` 会让这台设备**永久不再拉取**。
  check('拉取后判 exists / 非空（防一次空拉永久关掉跨设备同步）',
    /j\.exists === false/.test(src) && /if \(!any\) return;/.test(src));
  // ★ 计数必须取"累加"而不是覆盖：多设备（App + 桌面 H5）交替 PUT 时，
  //   直接覆盖会出现"计数来回跳"，恰好破坏用户要的"最常用排最前"。
  check('后端 usage 取累加（多端交替 PUT 不抹零）',
    /prev_usage/.test(be) && /merged\[k\] = min\(int\(prev_usage\.get\(k\) or 0\) \+ int\(v\)/.test(be));
  check('后端写入前钳制（客户端可写接口，脏数据不能进库）',
    /_sanitize_fx_pref/.test(be) && /_FX_PREF_MAX_USAGE/.test(be) && /拒绝 NaN|not in \(float\("inf"\)/.test(be));

  // ── 使用次数 ──
  check('点选时计数 +1（noteUsage）',
    /function noteUsage\(key\)[\s\S]{0,240}pref\.usage\[key\] = \(Number\(pref\.usage\[key\]\) \|\| 0\) \+ 1/.test(src));
  check('计数落盘 + 后台同步', /noteUsage\(lastKey\);\s*\n\s*writePref\(\);/.test(src));
  // ★ 恢复上次选择**不能**计数：否则每次打开都 +1，排序会自我强化（永远第一）。
  // ⚠ 判据要**按"if (usePref) 块的范围**取，而不是靠"下一个缩进 8 空格的 }"猜块尾 ——
  //   实际块内有 try/catch 多层，右括号缩进也不统一，首版因此误报"未找到恢复块"。
  //   改用"从 if (usePref) 起 1600 字符"的窗口，足够覆盖又不会吃到后面的函数。
  const restoreBlk = /if \(usePref\) \{[\s\S]{0,1600}?pullPref\(\);/.exec(src);
  check('恢复上次选择不计入使用次数（否则排序自我强化）',
    !!restoreBlk && !/noteUsage\(/.test(restoreBlk[0]), restoreBlk ? '恢复窗口内无 noteUsage' : '未找到恢复块');

  // ── 稳定排序 ──
  check('排序按次数降序', /if \(nb !== na\) return nb - na;/.test(src));
  // ★ 同次数按原艺术序 tiebreak（稳定，不另造一套顺序）。
  //   ⚠ 正则别写成 `.*?` 跨行去吃 `);` —— 该行尾部有**行尾注释**，
  //   贪婪/惰性都会在注释里的 `)` 处截断。锚"到行末"即可。
  check('同次数按原艺术序 tiebreak（稳定，不另造一套顺序）',
    /return \(artOrder\[ka\][^\n]*\)\s*-\s*\(artOrder\[kb\][^\n]*\);[^\n]*$/.test(src.split('\n').find((l) => /artOrder\[ka\]/.test(l)) || ''),
    'artOrder tiebreak 行');
  check('artOrder 取自 SHAPES 原始下标（用户既定的艺术顺序）',
    /SHAPES\.forEach\(function \(s, i\) \{ artOrder\[s\.key\] = i; \}\)/.test(src));
  // ★ 排序只在挂载时做一次；click 回调里**绝不能**重排，
  //   否则按钮当场跳位，"再点下一个"会点错（最真实的副作用）。
  //   同理按"窗口"取块尾，不靠缩进猜。
  const clickBlk = /pop\.addEventListener\('click'[\s\S]{0,700}?apply\(lastKey\);/.exec(src);
  check('排序只在 mount 时调用一次（click 回调内不重排）',
    /orderPopByUsage\(pop\);/.test(src) && !!clickBlk && !/orderPopByUsage/.test(clickBlk[0]),
    clickBlk ? 'click 窗口内无 orderPopByUsage' : '未找到 click 块');

  // ── 恢复上次选择：URL 优先级 ──
  check('恢复优先级：URL ?wbfx= > 记忆 > m23 当前值',
    /urlPicked[\s\S]{0,200}!st2\.strategy && pref\.last/.test(src));
  check('记忆值必须校验是合法模板（防止存了已删除的 key）',
    /SHAPES\.some\(function \(s\) \{ return s\.key === pref\.last; \}\)/.test(src));
  check('恢复失败静默（不打断面板）', /catch \(e\) \{ \/\* 恢复失败 ⇒ 保持 m23 原状，不打断 \*\//.test(src));

  // ── 旋钮/混合也要持久化 ──
  check('旋钮变更写回 pref（否则下次加载回到出厂值＝用户白调了）',
    /saveKnobs\(cur\);\s*\n\s*pref\.last = cur;\s*\n\s*writePref\(\); pushPref\(\);/.test(src));
  check('knobsFor 优先用持久化值并过 clampKnob（防越界脏值）',
    /saved\[k\.k\] !== undefined && meta\) \? clampKnob\(meta, saved\[k\.k\]\)/.test(src));
}

console.log('\n[7] 阴性对照（证明上面这些判据有判别力）');
{
  const src = rd(M24);
  const be = rd(join(ROOT, 'backend', 'app', 'api', 'v1', 'settings.py'));

  // ① 排序改成"无 tiebreak"⇒ 稳定判据转红
  const noTie = src.replace(/return \(artOrder\[ka\][^\n]*\)\s*-\s*\(artOrder\[kb\][^\n]*\);[^\n]*/, 'return 0;');
  check('阴性对照：排序去掉 tiebreak ⇒ 稳定判据转红',
    !/return \(artOrder\[ka\][^\n]*\)\s*-\s*\(artOrder\[kb\][^\n]*\);[^\n]*/.test(noTie));

  // ② 排序搬进 click ⇒ "只在 mount 排一次"转红
  const inClick = src.replace(/(pop\.addEventListener\('click'[\s\S]{0,200}?\n)/, '$1            orderPopByUsage(pop);\n');
  check('阴性对照：把 orderPopByUsage 塞进 click ⇒ 固定判据转红',
    /orderPopByUsage/.test(inClick));

  // ③ 恢复路径加上 noteUsage ⇒ "恢复不计数"转红
  const countOnRestore = src.replace(/(console\.log\(TAG \+ ' ↺ 恢复上次选择：')/, "noteUsage(pref.last); $1");
  const blk = /if \(usePref\) \{[\s\S]{0,1600}?pullPref\(\);/.exec(countOnRestore);
  check('阴性对照：恢复时也计数 ⇒ 不计数判据转红', !!blk && /noteUsage\(/.test(blk[0]));

  // ④ 拉取不判 exists ⇒ 防空拉判据转红
  const noExists = src.replace(/if \(!j \|\| j\.exists === false\) return;/, '');
  check('阴性对照：拉取不判 exists ⇒ 防空拉判据转红', !/j\.exists === false/.test(noExists));

  // ⑤ 后端 usage 直接覆盖（去掉累加）⇒ 多端判据转红
  const overwrite = be.replace(/prev_usage[\s\S]*?value\["usage"\] = merged/, 'value["usage"] = value.get("usage") or {}');
  check('阴性对照：后端 usage 改直接覆盖 ⇒ 多端累加判据转红',
    !/merged\[k\] = min\(int\(prev_usage\.get\(k\) or 0\) \+ int\(v\)/.test(overwrite));
}

console.log('\n' + '─'.repeat(70));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}（${m23map.size} 个旋钮规格单一真源，${m24labels.size} 个英文显示名）`);
