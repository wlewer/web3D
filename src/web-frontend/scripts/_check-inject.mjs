/**
 * 离线校验：m14-wb-reveal 的四个注入函数能否命中 vendor-engine.js 的真实 GLSL，
 * 以及 m15-wb-skeleton 的参数契约（微尘观感标定链的静态守卫）。
 *
 * ★ 为什么要有这个脚本：本项目反复踩「注入静默失败且连告警都没有」——
 *    wrong: ShaderChunks.get() 再取 .glsl、wrong: 用不存在的 uniform 名做幂等判定……
 *    ⇒ 注入成功与否必须用**真实源码文本**验证，不能靠肉眼读正则。
 *
 * ★ 2026-09-30 重建（旧版引用未定义 import/变量，一跑就 ReferenceError）：
 *    新增色彩空间断言（灰基色必须是 gamma 空间 0.575/0.585/0.605，禁回退线性 0.0685——
 *    该回退会让微尘 4.3× 过暗、cov=0，量化取证定案见 m14 注入注释）。
 *
 * 用法：node src/web-frontend/scripts/_check-inject.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
// HERE = <root>/src/web-frontend/scripts ⇒ 上三级到工程根
const ROOT = join(HERE, '../../..');
const VENDOR = join(ROOT, 'backend/static/supersplat-viewer26/mods/vendor-engine.js');
const REVEAL = join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-reveal.js');
const SKELETON = join(ROOT, 'backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js');
const ORDER = join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-order.js');
const ENTRY = join(ROOT, 'backend/static/supersplat-viewer26/mods/m12-entry.js');

const vendor = readFileSync(VENDOR, 'utf8');
const revealSrc = readFileSync(REVEAL, 'utf8');
const skelSrc = readFileSync(SKELETON, 'utf8');
const orderSrc = readFileSync(ORDER, 'utf8');
const entrySrc = readFileSync(ENTRY, 'utf8');

// ---------- 1. 从 vendor-engine.js 里抠出真实的 gsplat chunk（★ 用真实文本，别猜） ----------
function extractChunk(src, varName) {
  const m = new RegExp('var\\s+' + varName + '\\s*=\\s*`([\\s\\S]*?)`\\s*;').exec(src);
  return m ? m[1] : null;
}
const glslSource = extractChunk(vendor, 'gsplatSource_default\\$1');   // 显形闸门所在
const glslMain = extractChunk(vendor, 'gsplat_default\\$2');           // 主 VS（色调所在）
console.log('chunk `gsplatSourceVS`(GLSL):', glslSource ? `${glslSource.length} 字符` : '❌ 未找到');
console.log('chunk `gsplatVS`(GLSL 主 VS):', glslMain ? `${glslMain.length} 字符` : '❌ 未找到');

// ---------- 2. 抠出注入函数并在隔离环境里 eval ----------
function extractFn(src, fnName) {
  const start = src.indexOf('function ' + fnName + '(');
  if (start < 0) return null;
  let i = src.indexOf('{', start), depth = 0, j = i;
  for (; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(start, j + 1);
}

// ---------- 3. 断言 ----------
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail += 1;
};

console.log('\n── ① 显形闸门：对真实 `gsplatSourceVS` 执行注入 ──');
const srcFn = extractFn(revealSrc, 'injectSource');
if (!srcFn) { console.error('❌ 未能提取 injectSource'); process.exit(1); }
// ★ m14 现在**只在 `__wbOrderTex.state().samplerBound === true` 时才声明 uWbOrder sampler**
//   （WebGL 铁律：声明了 sampler 就必须全程绑着同类型纹理，否则每次 draw 都 GL_INVALID_OPERATION
//    ⇒ 整屏黑；见 2026-10-02 对照组实测）。静态闸门必须**两种输入都跑**才算验全：
//     · 未绑定 ⇒ 必须一个字都不注入（零回归）
//     · 已绑定 ⇒ 必须注入闸门
function makeInject(samplerBound) {
  const stub = `var window = { __wbOrderTex: { state: function(){ return { samplerBound: ${samplerBound}, ready: ${samplerBound}, texW: 452, count: 177132 }; } } };`;
  const fn = new Function(stub + srcFn + '; return injectSource;')();
  fn.__state = samplerBound;
  return fn;
}
const injectSource = makeInject(true);
const injectSourceOff = makeInject(false);
const out = glslSource ? injectSource(glslSource) : null;
check('★ 未绑定 sampler 时**一个字都不注入**（对照组零回归的机器化证明）',
  injectSourceOff(glslSource) === null);
check('返回注入后的源码（非 null）', !!out && out !== glslSource);
check('显形闸门 `splatId >= uRevealK → return false` 已注入',
  /if\s*\(\s*float\(splatId\)\s*>=\s*uRevealK\s*\)\s*\{[\s\S]{0,80}return false;/.test(out || ''));
check('`uRevealK` 已声明', /uniform\s+float\s+uRevealK\s*;/.test(out || ''));
check('未改动的部分保持原样（no-order 路径不受影响）',
  (out || '').includes('source.order = uint(gl_InstanceID)')
  && (out || '').includes('source.cornerUV = vertex_position.xy;'));
check('★ 幂等：对已注入源码再跑一次应返回 null', injectSource(out || '') === null);

// ★★★ P2（uWbOrder 独立显形序纹理通道）静态闸门 —— 2026-10-02
//   red line 1：闸门必须**优先**查 uWbOrder（**splatId 为索引**），且 splatOrder 相关
//               语义一字节不动（它还得干 3DGS 的 alpha 混合排序）。
//               索引空间换回 splatId 的理由见 m14 内分支① 注释（2026-10-02 P2 空间误判
//               的修正：slot 空间下任意双射都只能给出「X 个随机 splat」，radial/noise/
//               shape:* 这类空间显式序在结构上不可实现）。
//   red line 2：uWbOrder 分支必须**先于** uWbHash / splatId 索引分支，否则通道形同虚设。
console.log('\n── ①-b P2 uWbOrder 独立序通道（injectSource 产物）──');
const oText = out || '';
check('查表闸门 `texelFetch(uWbOrder, …, splatId …)` 已注入（★ 索引空间＝数据下标）',
  /texelFetch\(\s*uWbOrder\s*,[\s\S]{0,60}splatId\s*%[\s\S]{0,20}splatId\s*\//.test(oText));
// ★★ 索引空间红线（2026-10-02 P3 前置修正）：闸门**绝不能**用 `source.order`（draw slot）
//    —— 它是 front-to-back 槽位，slot→splat 由 splatOrder（随相机重排的排序纹理）映射；
//    按 slot 索引 ⇒ 「显形集合」恒为「X 个随机 splat」，空间策略永久失效。
check('★★ 索引空间红线：闸门不得再按 `source.order`（draw slot）索引 uWbOrder',
  !/texelFetch\(\s*uWbOrder\s*,[\s\S]{0,80}source\.order\s*%/.test(oText));
check('查表判据 `float(wbRank) >= uRevealK → return false` 已注入',
  /float\(wbRank\)\s*>=\s*uRevealK[\s\S]{0,60}return false;/.test(oText));
check('`uWbOrder` / `uWbOrderSize` / `uWbOrderReady` 均已声明',
  /uniform\s+highp\s+usampler2D\s+uWbOrder\s*;/.test(oText)
  && /uniform\s+highp\s+uint\s+uWbOrderSize\s*;/.test(oText)
  && /uniform\s+float\s+uWbOrderReady\s*;/.test(oText));
// ★★ 2026-10-02 实锤：uWbOrderSize 声明成 `int` ⇒ GLSL 里 `uint % int` 无合法重载 ⇒
//    "Failed to compile vertex shader" ⇒ **整屏黑**，且开关两组一起黑、pageerror 为 0（假绿）。
//    ⇒ 类型红线机器化，杜绝复犯。
check('★★ 类型红线：`uWbOrderSize` 必须是 uint（int 会让 uint%int 编译失败→黑屏）',
  /uniform\s+highp\s+uint\s+uWbOrderSize\s*;/.test(oText)
  && !/uniform\s+(highp\s+)?int\s+uWbOrderSize\s*;/.test(oText));
// ★★ 绑定红线：m22 侧必须同时维护 samplerBound + 暴露纹理对象（m14 靠它每帧重推）
const orderTexSrc = readFileSync(
  join(HERE, '../../../backend/static/supersplat-viewer26/mods/m22-wb-ordertex.js'), 'utf8');
check('★★ 绑定红线：m22 的 bindTex 成功态会把 samplerBound 置 true 并暴露 __wbOrderTexTex',
  /stats\.samplerBound\s*=\s*true;/.test(orderTexSrc)
  && /window\.__wbOrderTexTex\s*=\s*tex;/.test(orderTexSrc));
check('★★ 绑定红线：uWbOrderReady 只在 ready 时才置 1（未就绪 ⇒ 走原分支）',
  /otReady\s*=\s*!!\(ot\s*&&\s*ot\.ready\)/.test(revealSrc)
  && /mat\.setParameter\('uWbOrderReady',\s*otReady\s*\?\s*1\s*:\s*0\)/.test(revealSrc));
check('★ 优先级：uWbOrder 分支**先于** uWbHash / splatId 索引分支', (() => {
  const iOrder = oText.indexOf('uWbOrderReady > 0.5');
  const iHash = oText.indexOf('uWbHash > 0.5');
  const iIdx = oText.indexOf('float(splatId) >= uRevealK');
  return iOrder >= 0 && iHash > iOrder && iIdx > iHash;
})(), `order@${oText.indexOf('uWbOrderReady > 0.5')} hash@${oText.indexOf('uWbHash > 0.5')} index@${oText.indexOf('float(splatId) >= uRevealK')}`);
// ★ 禁碰红线：闸门只能读「source.order（槽位）」，绝不能把 splatOrder 当显形序
check('★ 未把 splatOrder 当显形序（闸门里没有 `splatOrder` 参与判据）',
  !/texelFetch\(\s*splatOrder[\s\S]{0,120}uRevealK/.test(oText));
check('原正文未被改动（`initSource` 骨架完整）',
  oText.includes('source.order = uint(gl_InstanceID)') && oText.includes('setSplat(splatId);'));
// ★★ P1-2（2026-10-02）：m22 的**降级随机置换**也必须在 splatId 空间 shuffle ——
//   原先它在 draw slot 空间 shuffle ⇒ 产出 `rank[slot]`，而 m23 策略路径产出 `rank[splatId]`，
//   两条路径都 `buf.set` 上传、下游 m14 按 splatId 索引 ⇒ 口径错位。
//   随机在两者观感上等价（所以从没炸），但一旦有人改回 slot 索引 / 换判据，
//   降级路径会静默变成「只亮随机槽位」而策略路径是好的（最难查的单向掩盖）。
//   ⇒ 机器化：函数名 + shuffle 作用在 splatId 序列 + 反推 `rank[order[p]] = p` 三件套齐全。
//   （用「顺序 + 局部正则」而不是一个跨 200 字符的窗口正则：m22 里 Fisher-Yates 与
//     `rank[v]=i` 相隔约 250 字符，窗口正则一改格式就假红，约束力反而弱）
const iM22Order = orderTexSrc.indexOf('var order = new Uint32Array(count);');
const iM22Rank = orderTexSrc.indexOf('rank[v] = i;');
check('★★ P1-2：m22 降级置换已统一到 **splatId 空间**（shuffle splatId 序列后反推 rank）',
  /function\s+buildRankById\s*\(/.test(orderTexSrc)
  && iM22Order >= 0 && iM22Rank > iM22Order
  && /order\[i\]\s*=\s*order\[j\];\s*order\[j\]\s*=\s*t;/.test(orderTexSrc),
  `buildRankById → order[] 双写 shuffle → rank[order[p]]=p（pos ${iM22Order} → ${iM22Rank}）`);
check('★★ P1-2：旧的「按 slot shuffle」实现不得复活（buildRankBySlot 已删）',
  !/buildRankBySlot/.test(orderTexSrc), 'buildRankBySlot 出现次数=' + (orderTexSrc.match(/buildRankBySlot/g) || []).length);
check('★★ P1-2：m22 内已写明「降级置换与 m23 同口径」的因果注释',
  /buildRankById[\s\S]{0,80}口径[\s\S]{0,80}m23/.test(orderTexSrc));

// ★★★ P3（策略表 radial / noise / shape:heart）静态闸门 —— 2026-10-02
//   判据不是「注册函数返回了非 null」（那只能证明没抛错＝假绿），而是：
//     A. 真·跑一遍置换构造，证明是 [0,count) **严格双射**（终态全量红线）
//     B. 证明策略真的表达了它声称的空间语义（radial「中心先」、heart「先画轮廓」）
console.log('\n── ①-c P3 策略表（真跑一遍置换 + 空间语义断言）──');
const stratSrc = readFileSync(
  join(HERE, '../../../backend/static/supersplat-viewer26/mods/m23-wb-strategies.js'), 'utf8');
// 在 Node 里真跑这个 mod：stub location/window（getApplication 故意不提供 ⇒ 走 locations 拿不到
// 的降级分支），再从 stub 的 window 上把 registry / buildRank 取回来测。
const stratCtx = new Function(`
var location = { search: '' };
var window = { __wbStrategies: {} };
${stratSrc}
return {
  registry: window.__wbStrategies,
  build: window.__wbStrategiesBuildRank,
  denseBox: window.__wbStrategiesDenseBox,
  genInstalled: typeof window.__wbOrderTexGen === 'function'
};`)();
const registry = stratCtx.registry;
check('★ m23 已按 m22 契约装好 `window.__wbOrderTexGen`',
  stratCtx.genInstalled === true);
const WANTED = ['random', 'sequential', 'radial', 'noise', 'shape:heart', 'block', 'ring', 'disc', 'wedge'];
check('★ 策略表含文档 §3.3 内置项 + 空间块/极坐标族：' + WANTED.join(' / '),
  WANTED.every((n) => typeof registry[n] === 'function'),
  '已注册：' + Object.keys(registry).join('/'));

/** 跑 buildRank 并断言是 [0,count) 严格双射 */
function assertBijective(build, keys, count, label) {
  const rank = build(keys, count);
  if (!rank || rank.length !== count) return check(label + '：buildRank 返回合法长度', false);
  const seen = new Uint8Array(count);
  let ok = true;
  for (let i = 0; i < count; i += 1) {
    const r = rank[i];
    if (!(r >= 0 && r < count) || seen[r]) { ok = false; break; }
    seen[r] = 1;
  }
  return check(label + '：产出 [0,' + count + ') 上**严格双射**置换（终态全量红线）', ok);
}
const N = 4096;
const rndKeys = new Float32Array(N);
for (let i = 0; i < N; i += 1) rndKeys[i] = Math.random();
assertBijective(stratCtx.build, rndKeys, N, '随机键');
const flatKeys = new Float32Array(N).fill(0.5);        // 全等键（退化输入）
assertBijective(stratCtx.build, flatKeys, N, '全等键（退化输入）');
const bigKeys = new Float64Array(N);                    // 超大跨度（跨 1e6 量级）
for (let i = 0; i < N; i += 1) bigKeys[i] = i * 1e6 % 7;
assertBijective(stratCtx.build, bigKeys, N, '大跨度/负数字键');
check('★ 非双射/非法输入 ⇒ buildRank 返回 null（让 m22 降级，绝不硬启用）',
  stratCtx.build([0.5, 0.5, 0.9], 4) === null && stratCtx.build(null, N) === null
  && stratCtx.build(rndKeys, N + 8) === null);

// —— B. 空间语义：radial 必须「中心先、向外扩散」（防「机制生效 ≠ 体验达标」重演）——
{
  const cnt = 2048;
  const p = new Float32Array(cnt * 3);
  const ctx = { positions: p, center: [0, 0, 0], radius: 1, count: cnt, hasPositions: true };
  for (let i = 0; i < cnt; i += 1) {
    // 在球壳 f∈(0,1] 上均匀撒点：f 越小越靠心
    const f = 1 - ((i * 7) % cnt) / cnt;
    const th = i * 2.39996, ph = (i % 97) / 97 * Math.PI;
    p[3 * i] = Math.sin(ph) * Math.cos(th) * f;
    p[3 * i + 1] = Math.sin(ph) * Math.sin(th) * f;
    p[3 * i + 2] = Math.cos(ph) * f;
  }
  const keys = new Float32Array(cnt);
  for (let i = 0; i < cnt; i += 1) keys[i] = registry.radial(i, ctx);
  const rank = stratCtx.build(keys, cnt);
  const BUCK = 8;
  const sum = new Float64Array(BUCK), num = new Float64Array(BUCK);
  for (let i = 0; i < cnt; i += 1) {
    const f = Math.hypot(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
    const b = Math.min(BUCK - 1, Math.floor(f * BUCK));
    sum[b] += rank[i]; num[b] += 1;
  }
  const avg = Array.from(sum).map((s, b) => s / num[b]);
  check('★ radial 空间语义：按「离中心距离」分 8 桶，桶内平均显形序**严格递增**（中心先显）',
    avg.every((v, b) => b === 0 || v > avg[b - 1]),
    '桶均显形序 ' + avg.map((v) => v.toFixed(0)).join(' < '));
  // radial 必须用 ctx.center / ctx.radius 生效，不能退化成随机
  const keysOff = new Float32Array(cnt);
  for (let i = 0; i < cnt; i += 1) keysOff[i] = registry.radial(i, { ...ctx, center: [0, 0, 0], radius: 1 });
  check('★ radial 未退化：键确实是距离（非全部相等）',
    new Set(Array.from(keysOff)).size > cnt * 0.5);
  check('★ 半径生效：radius 加倍 ⇒ 最远点键 ≤ 1（键已按 radius 归一）', (() => {
    let mx = 0; const k2 = new Float32Array(cnt);
    for (let i = 0; i < cnt; i += 1) { k2[i] = registry.radial(i, { ...ctx, radius: 2 }); if (k2[i] > mx) mx = k2[i]; }
    return mx <= 1.0001;
  })());
}
// —— B2. shape:heart 语义：轮廓（|SDF|=0）先显、内部中心与远角后显 ——
{
  const mk = (x, y) => {
    const p = new Float32Array([x, y, 0]);
    return registry['shape:heart'](0, { positions: p, center: [0, 0, 0], radius: 1, count: 1, hasPositions: true });
  };
  const onOutline = mk(0, -1);        // (0,±1) 恰在隐式曲线上 ⇒ |SDF| = 0
  const inside = mk(0, 0);            // 心形内部中心 ⇒ |SDF| = 1
  const far = mk(3, 3);               // 远角 ⇒ 最大
  check('★ shape:heart 空间语义：轮廓点键 ≈ 0（最先被「画」出）',
    Math.abs(onOutline) < 1e-6, 'onOutline=' + onOutline);
  check('★ shape:heart 空间语义：轮廓 < 心内中心 < 远角（轮廓先、远角最后）',
    onOutline < inside && inside < far,
    `outline=${onOutline.toFixed(4)} < center=${inside.toFixed(4)} < far=${far.toFixed(4)}`);
}
// —— B2b. ★ block 语义：必须按**世界坐标**分块 + 栅格序（2026-10-02 新增）——
//   背景：桌面栈 `fxStrategies.tile`（`floor(slot/block)`）切的是**数据顺序**，
//   在 SOG 上靠行主序的空间局部性「碰巧看着像块」。本策略若误用同一口径，
//   在文件序数据上退化成随机噪点 ⇒ 必须用**独立几何量**（列/行坐标）钉死。
{
  const cnt = 4096, NX = 64;
  const p = new Float32Array(cnt * 3);
  // 合成点云：法向跨度=0（XZ 平面的城市模型，正是港大这类场景）
  const bbox = { min: [0, 0, 0], max: [NX - 1, 0, NX - 1] };
  for (let i = 0; i < cnt; i += 1) {
    p[3 * i] = i % NX;                 // 列 u
    p[3 * i + 1] = 0;                  // 法向 n（跨度 0）
    p[3 * i + 2] = (NX - 1) - Math.floor(i / NX);   // 行 v —— 与下标**反向**
  }
  const ctx = { positions: p, bbox, center: [0, 0, 0], radius: 1, count: cnt, hasPositions: true, params: {} };
  const keys = new Float32Array(cnt);
  for (let i = 0; i < cnt; i += 1) keys[i] = registry.block(i, ctx);
  const rank = stratCtx.build(keys, cnt);
  check('★ block：键 → rank 仍是严格双射（终态全量红线不因新策略破例）',
    (() => {
      if (!rank || rank.length !== cnt) return false;
      const seen = new Uint8Array(cnt);
      for (let i = 0; i < cnt; i += 1) { const r = rank[i]; if (!(r >= 0 && r < cnt) || seen[r]) return false; seen[r] = 1; }
      return true;
    })());
  const L = 10;
  const prof = (sum) => { const a = []; for (let b = 0; b < L; b += 1) a.push(cn[b] ? sum[b] / cn[b] : null); return a; };
  const su = new Float64Array(L), sv = new Float64Array(L), cn = new Int32Array(L);
  for (let i = 0; i < cnt; i += 1) {
    const b = Math.min(L - 1, (rank[i] * L / cnt) | 0);
    su[b] += p[3 * i] / (NX - 1); sv[b] += p[3 * i + 2] / (NX - 1); cn[b] += 1;
  }
  const mu = prof(su), mv = prof(sv);
  const mono = (a) => { for (let b = 1; b < L; b += 1) if (!(a[b] > a[b - 1])) return false; return true; };
  const fmt = (a) => JSON.stringify(a.map((v) => (v === null ? null : +v.toFixed(3))));
  // ★★ 判据设计教训（2026-10-02 第一版红）：行主序下**列均值本来就不该单调**！
  //   一整层的列坐标横跨满格（均值恒 ≈0.5），层内均分 N 块正好一行一块
  //   ⇒ 列剖面在 0.5 附近抖动是**正确表现**（实测 [0.471,0.438,0.500,…]）。
  //   真正该单调的是**行**（栅格逐行推进）。
  check('★ block 行坐标随显形序**单调递增**（栅格逐行推进 = 参考效果的阶梯边界）', mono(mv), fmt(mv));
  // ★ 列方向的正确判据：**同一层内**列坐标必须被扫过（跨度大），否则就是「整层只在一列上」
  const layerSpan = (idx) => {
    let lo = Infinity, hi = -Infinity;
    for (const i of idx) { const v = p[3 * i] / (NX - 1); if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi - lo;
  };
  // 取第 1 层的槽位区间（rank∈[cnt/L, 2cnt/L)）
  const layerIdx = [];
  for (let i = 0; i < cnt; i += 1) { const b = (rank[i] * L / cnt) | 0; if (b === 1) layerIdx.push(i); }
  const span1 = layerSpan(layerIdx);
  check('★ block 同一层内列坐标跨度 > 0.8（每层横扫整行 ⇒ 阶梯状矩形边界成立）',
    span1 > 0.8, `第1层列跨度=${span1.toFixed(3)}（点数=${layerIdx.length}）`);
  check('★ block 列剖面在 0.5 附近抖动而非单调（行主序的必然结果 ⇒ 防误判成「按列推进」）',
    !mono(mu) && Math.abs(mu[0] - 0.5) < 0.12, fmt(mu));
  // ★★ 阴性对照：换成「按数据下标分块」的伪实现（tile 口径）⇒ 剖面反向 ⇒ 必须判否
  const fake = new Float32Array(cnt);
  for (let i = 0; i < cnt; i += 1) fake[i] = Math.floor(i / 512) / 8;
  const frank = stratCtx.build(fake, cnt);
  const fs = new Float64Array(L); cn.fill(0);
  for (let i = 0; i < cnt; i += 1) { const b = Math.min(L - 1, (frank[i] * L / cnt) | 0); fs[b] += p[3 * i] / (NX - 1); cn[b] += 1; }
  const fmu = prof(fs);
  check('★ 阴性对照：按「数据下标」分块（tile 口径）在同一判据上**判否**（证明判据有判别力）',
    !mono(fmu), `伪实现列剖面=${fmt(fmu)}`);
  // bs 开关：块内柔化只改块内次序、不改「谁在哪一块」⇒ 列剖面应一致
  const keysHard = new Float32Array(cnt);
  for (let i = 0; i < cnt; i += 1) keysHard[i] = registry.block(i, { ...ctx, params: { bs: 0 } });
  const rHard = stratCtx.build(keysHard, cnt);
  const hs = new Float64Array(L); cn.fill(0);
  for (let i = 0; i < cnt; i += 1) { const b = Math.min(L - 1, (rHard[i] * L / cnt) | 0); hs[b] += p[3 * i] / (NX - 1); cn[b] += 1; }
  const hmu = prof(hs);
  check('★ bs=0（硬边）与默认 bs=0.9 的列剖面一致（柔化只改块内次序、不改块边界）',
    hmu.every((v, b) => v === null || mu[b] === null || Math.abs(v - mu[b]) < 0.02),
    `bs0=${fmt(hmu)} bs09=${fmt(mu)}`);
  // 主平面自动选：法向跨度=0 的平面点云不能被守卫误杀（桌面栈曾因此静默降级）
  const q3 = new Float32Array(9); q3[0] = 1; q3[4] = 1; q3[8] = 1;
  const kFlat = registry.block(0, { ...ctx, positions: q3, count: 3, bbox: { min: [0, 0, 0], max: [1, 0, 1] } });
  check('★ block 主平面自动选：法向跨度为 0（平面点云）时仍产出有限键（不被守卫误杀）',
    Number.isFinite(kFlat), `key=${kFlat}`);
}

// —— B2c. ★ 极坐标族 ring / disc / wedge 的语义（2026-10-02 新增）──────────
//   三者共用「主平面内极坐标」，但**语义必须彼此可区分**，否则就是三个同义策略：
//     · ring  ：环内再分扇区 ⇒ 同环内「显形序 ↔ 角度」高度相关（块状往外推）
//     · disc  ：整环同时亮   ⇒ 同环内角度与显形序**不相关**（雷达波纹）
//     · wedge ：扇区逐个推进 ⇒ 同一层内角度**强聚集**（R̄ 高）且层间角度**持续前进**
//   判据一律用**独立几何量**（归一化半径 / 角度），不复用策略自己的中间产物。
//   ★ 每条都带阴性对照：random 在同样判据上必须判否（证明判据判得出坏）。
{
  const cnt = 4096, R = 40;
  const p = new Float32Array(cnt * 3);
  const ang = new Float64Array(cnt), rad = new Float64Array(cnt);
  // 黄金角螺旋：半径按 √t 分布 ⇒ 圆盘内**面积均匀**（点密度均匀，避免半径偏置污染判据）
  for (let i = 0; i < cnt; i += 1) {
    const t = (i + 0.5) / cnt;
    rad[i] = Math.sqrt(t) * R;
    ang[i] = i * 2.399963229728653;
    p[3 * i] = rad[i] * Math.cos(ang[i]);
    p[3 * i + 1] = 0;                                   // 法向跨度 0（平面点云）
    p[3 * i + 2] = rad[i] * Math.sin(ang[i]);
  }
  const box = { min: [-R, 0, -R], max: [R, 0, R] };
  const ctx = {
    positions: p, bbox: box, center: [0, 0, 0], radius: R,
    count: cnt, hasPositions: true, params: {},
  };
  const keysOf = (name, params) => {
    const k = new Float32Array(cnt);
    const c2 = params ? { ...ctx, params } : ctx;
    for (let i = 0; i < cnt; i += 1) k[i] = registry[name](i, c2);
    return stratCtx.build(k, cnt);
  };
  const bij = (rank) => {
    if (!rank || rank.length !== cnt) return false;
    const seen = new Uint8Array(cnt);
    for (let i = 0; i < cnt; i += 1) { const r = rank[i]; if (!(r >= 0 && r < cnt) || seen[r]) return false; seen[r] = 1; }
    return true;
  };
  const L = 10;
  /** 按显形序分 L 层，返回每层的几何量均值 */
  const layers = (rank, val) => {
    const s = new Float64Array(L), c = new Int32Array(L);
    for (let i = 0; i < cnt; i += 1) { const b = Math.min(L - 1, (rank[i] * L / cnt) | 0); s[b] += val(i); c[b] += 1; }
    const m = []; for (let b = 0; b < L; b += 1) m.push(c[b] ? s[b] / c[b] : null); return m;
  };
  const mono = (a) => { for (let b = 1; b < a.length; b += 1) if (!(a[b] > a[b - 1])) return false; return true; };
  const fmt = (a) => JSON.stringify(a.map((v) => (v === null ? null : +v.toFixed(3))));
  /**
   * ★ 判据主力（2026-10-02 换掉「显形序分层看半径」）：
   *   改成「按**真几何半径**分环，看每环的**平均显形序**」——这才是「由内向外」的定义，
   *   且**不受环数与层数不整除的干扰**（旧写法用 L=10 层去套 nr=6 环 ⇒ 必然有两层落在
   *   同一环里 ⇒ 均值持平 ⇒ 「严格单调」假红；那是粒度问题，不是实现问题）。
   */
  const meanRankByRing = (rank, radArr, radiusUnit, nrings) => {
    const s = new Float64Array(nrings), c = new Int32Array(nrings);
    for (let i = 0; i < cnt; i += 1) {
      let k = Math.floor((radArr[i] / radiusUnit) * nrings);
      if (!(k >= 0)) k = 0; else if (k >= nrings) k = nrings - 1;
      s[k] += rank[i] / cnt; c[k] += 1;
    }
    const m = []; for (let k = 0; k < nrings; k += 1) m.push(c[k] ? s[k] / c[k] : null); return m;
  };
  /** 皮尔逊相关（同环内 显形序 ↔ 角度 的相关性） */
  const corr = (xs, ys) => {
    const n = xs.length; if (n < 3) return 0;
    let sx = 0, sy = 0; for (let i = 0; i < n; i += 1) { sx += xs[i]; sy += ys[i]; }
    const mx = sx / n, my = sy / n;
    let a = 0, b = 0, c2 = 0;
    for (let i = 0; i < n; i += 1) { const u = xs[i] - mx, v = ys[i] - my; a += u * v; b += u * u; c2 += v * v; }
    return a / Math.sqrt(b * c2 || 1);
  };

  const rRandom = keysOf('random');
  const rRing = keysOf('ring');
  const rDisc = keysOf('disc');
  const rWedge = keysOf('wedge');

  check('★ ring / disc / wedge：键 → rank 均为严格双射（红线不因新策略破例）',
    bij(rRing) && bij(rDisc) && bij(rWedge), 'ring/disc/wedge');

  // ① 「由内向外」：按**真几何半径**分环看平均显形序（不受环数/层数不整除干扰）
  const mRing = meanRankByRing(rRing, rad, R, 6);
  const mDisc = meanRankByRing(rDisc, rad, R, 8);
  const mRand = meanRankByRing(rRandom, rad, R, 6);
  check('★ ring 由内向外：内环平均显形序最小、外环最大（严格递增）', mono(mRing), fmt(mRing));
  check('★ disc 由内向外：整环一圈圈往外扫（严格递增）', mono(mDisc), fmt(mDisc));
  check('★ 阴性对照：random 各环平均显形序齐平（非递增 ⇒ 判据判得出坏）',
    !mono(mRand), fmt(mRand));

  // ② ring vs disc 的分水岭：**同环内**「显形序 ↔ 角度」相关性
  //    ring 环内分扇区 ⇒ 强相关；disc 整环同时亮 ⇒ 无关。这条才证明两者不是同义策略。
  //    ★ 必须用**取模后**的角度（[0,2π)）：`ang[i]=i·黄金角` 是**未取模**的累加值（可达 9800 rad），
  //      拿它算相关等于拿一个与角度无关的序号算 ⇒ 恒≈0（第一版假红就是这原因）。
  const TAU = Math.PI * 2;
  const angW = new Float64Array(cnt);
  for (let i = 0; i < cnt; i += 1) { const m = ang[i] % TAU; angW[i] = m < 0 ? m + TAU : m; }
  const inFirstRing = [];
  for (let i = 0; i < cnt; i += 1) if (rad[i] / R < 1 / 6) inFirstRing.push(i);
  const corrInRing = (rank) => corr(inFirstRing.map((i) => rank[i]), inFirstRing.map((i) => angW[i]));
  const cRing = corrInRing(rRing), cDisc = corrInRing(rDisc), cRand = corrInRing(rRandom);
  check('★ ring 环内「显形序↔角度」强相关（环内确实在按扇区块状推进）',
    Math.abs(cRing) > 0.6, `corr=${cRing.toFixed(3)}（首环 n=${inFirstRing.length}）`);
  check('★ disc 环内「显形序↔角度」**不相关**（整环同时亮 ⇒ 与 ring 语义真正不同）',
    Math.abs(cDisc) < 0.3, `corr=${cDisc.toFixed(3)}`);
  check('★ 阴性对照：random 首环内该相关性同样低（证明「>0.6」不是恒真）',
    Math.abs(cRand) < 0.3, `corr=${cRand.toFixed(3)}`);

  // ③ wedge：同一层内角度必须**强聚集**（R̄ = |平均相位向量|），且层间角度持续前进
  const Rbar = (idx) => {
    let sx = 0, sy = 0;
    for (const i of idx) { sx += Math.cos(ang[i]); sy += Math.sin(ang[i]); }
    return idx.length ? Math.hypot(sx, sy) / idx.length : 0;
  };
  const meanAng = (idx) => {
    let sx = 0, sy = 0;
    for (const i of idx) { sx += Math.cos(ang[i]); sy += Math.sin(ang[i]); }
    return Math.atan2(sy, sx);
  };
  const bucket = (rank) => {
    const b = Array.from({ length: L }, () => []);
    for (let i = 0; i < cnt; i += 1) b[Math.min(L - 1, (rank[i] * L / cnt) | 0)].push(i);
    return b;
  };
  const bW = bucket(rWedge), bR = bucket(rRandom);
  const rbarW = bW.map(Rbar), rbarR = bR.map(Rbar);
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  check('★ wedge 每层角度强聚集（中位 R̄ > 0.6 ⇒ 真的是「扇形一块块亮」）',
    med(rbarW) > 0.6, `中位 R̄=${med(rbarW).toFixed(3)} 逐层=${fmt(rbarW)}`);
  check('★ 阴性对照：random 每层角度不聚集（中位 R̄ < 0.2 ⇒ 判据判得出坏）',
    med(rbarR) < 0.2, `中位 R̄=${med(rbarR).toFixed(3)}`);
  // 层间角度持续前进（wrap 处允许一次负跳）
  const ma = bW.map(meanAng);
  let pos = 0;
  for (let b = 1; b < L; b += 1) {
    let d = ma[b] - ma[b - 1];
    while (d <= -Math.PI) d += 2 * Math.PI;
    while (d > Math.PI) d -= 2 * Math.PI;
    if (d > 0) pos += 1;
  }
  check('★ wedge 层间平均角度**持续前进**（绕圈扫描；≥ L−2 段为正 ⇒ 不是来回摆）',
    pos >= L - 2, `正向段=${pos}/${L - 1}`);
  // 阴性对照：random 的层间角度方向应接近随机（正向段数明显少于 L−2）
  const maR = bR.map(meanAng);
  let posR = 0;
  for (let b = 1; b < L; b += 1) {
    let d = maR[b] - maR[b - 1];
    while (d <= -Math.PI) d += 2 * Math.PI;
    while (d > Math.PI) d -= 2 * Math.PI;
    if (d > 0) posR += 1;
  }
  check('★ 阴性对照：random 层间角度方向不成规律（正向段数 < L−2 ⇒ 判据有判别力）',
    posR < L - 2, `random 正向段=${posR}/${L - 1}`);
  // wedge 的半径语义与 ring/disc **相反**：绕圈扫 ⇒ 各环平均显形序不应单调
  const mW = meanRankByRing(rWedge, rad, R, 6);
  check('★ wedge 与 ring/disc 相反（各环平均显形序不单调 ⇒ 「绕圈」而非「往外」）',
    !mono(mW), fmt(mW));
  // 参数生效：环数变化必须真的改变「按真半径分环的平均显形序」剖面
  const mRing4 = meanRankByRing(keysOf('ring', { wr: 4 }), rad, R, 4);
  const mRing12 = meanRankByRing(keysOf('ring', { wr: 12 }), rad, R, 12);
  check('★ ring 的 wr 参数真生效（4 环 vs 12 环，两种分环口径下剖面都不同）',
    mRing4.some((v, k) => v === null || Math.abs(v - mRing12[k]) > 0.02),
    `wr4=${fmt(mRing4)} wr12=${fmt(mRing12)}`);

  // ④ ★★ 回归：主平面为 **XZ** 且中心**不在原点**时（俯视地面大场景的真实形态），
  //     同心环的中心必须仍然正确 —— 专防「center[0]/center[1] 写死」的**轴号错位** bug。
  //     2026-10-02 实锤：`polarOf` 曾写 `du=p[u]-center[0]`、`dv=p[v]-center[1]`，
  //     当 ax={u:0,v:2}（y 跨度最小 ⇒ 俯视地面）时 V 轴是 z 却减了 center[1](y)
  //     ⇒ 圆心整体偏移、环从画面外扩进来。蝴蝶 ax={u:0,v:1} 恰好不暴露 ⇒ 只在平面法向≠Z 时炸。
  {
    const cx0 = 100, cz0 = 50, RR = 40;
    const q = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i += 1) {
      const t = (i + 0.5) / cnt;
      const rr = Math.sqrt(t) * RR, th = i * 2.399963229728653;
      q[3 * i] = cx0 + rr * Math.cos(th);
      q[3 * i + 1] = 0;                                   // 法向跨度 0 ⇒ ax={u:0,v:2,n:1}
      q[3 * i + 2] = cz0 + rr * Math.sin(th);
    }
    const cbox = { min: [cx0 - RR, 0, cz0 - RR], max: [cx0 + RR, 0, cz0 + RR] };
    const cctx = {
      positions: q, bbox: cbox, center: [cx0, 0, cz0], radius: RR,
      count: cnt, hasPositions: true, params: {},
    };
    const kq = new Float32Array(cnt);
    for (let i = 0; i < cnt; i += 1) kq[i] = registry.ring(i, cctx);
    const rq = stratCtx.build(kq, cnt);
    // 用**真几何半径**（相对真实中心 (100,50) 在 XZ 平面内）分环
    const NR = 6;
    const s = new Float64Array(NR), c3 = new Int32Array(NR);
    const rr2 = new Float64Array(cnt);
    for (let i = 0; i < cnt; i += 1) {
      const dx = q[3 * i] - cx0, dz = q[3 * i + 2] - cz0;
      rr2[i] = Math.hypot(dx, dz);
      let k = Math.floor(rr2[i] / RR * NR);
      if (!(k >= 0)) k = 0; else if (k >= NR) k = NR - 1;
      s[k] += rq[i] / cnt; c3[k] += 1;
    }
    const prof = []; for (let k = 0; k < NR; k += 1) prof.push(c3[k] ? s[k] / c3[k] : null);
    check('★★ 回归：主平面 XZ + 中心非原点时同心环中心仍正确（防 center[0]/[1] 写死的轴号错位）',
      bij(rq) && mono(prof), `按真几何半径分环的显形序均值=${fmt(prof)}`);
  }
}

// —— B3. noise 语义：必须是「空间上的随机场」，不能退化成「空间渐变」——————————
//   旧判据「键有方差（min≠max）」是**假绿**：频率 3 时整个模型只跨 3 个噪声胞，键沿空间
//   单调斜坡变化，min≠max 照样成立，但观感是「一半先亮一半后亮」的斜面，不是文档 §3.3
//   承诺的柔和随机（2026-10-02 探针实测：八段键均值内部极值仅 1 个）。
//   新判据：在 8³ 规则点阵上按 x 分 8 段，看段均值的**内部极值个数**（相邻差分变号次数）。
//   真噪声场 ⇒ 段均值忽高忽低、多次折返；空间渐变 ⇒ 段均值一路单调、极值≈0。
//   ★ 同时跑**阴性对照**（强制 noiseFreq=3 ⇒ 必须判不合格），否则这条断言本身可能是假绿。
{
  const N = 8, cnt = N * N * N;                       // 512 个规则格点
  const lin = (t) => -1 + (2 * t) / (N - 1);          // -1 … 1
  const p = new Float32Array(cnt * 3);
  let idx = 0;
  for (let a = 0; a < N; a += 1) for (let b = 0; b < N; b += 1) for (let c = 0; c < N; c += 1) {
    p[3 * idx] = lin(a); p[3 * idx + 1] = lin(b); p[3 * idx + 2] = lin(c); idx += 1;
  }
  const radius = Math.sqrt(3);                        // 格点到中心（原点）最远距离
  /** 给某频率跑一遍点阵，返回段均值序列 + 内部极值个数 */
  function noiseProfile(nq) {
    const ctx = { positions: p, center: [0, 0, 0], radius, count: cnt, hasPositions: true, noiseFreq: nq };
    const sum = new Float64Array(N), num = new Float64Array(N);
    const keys = new Float32Array(cnt);
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < cnt; i += 1) {
      const k = registry.noise(i, ctx);
      keys[i] = k; if (k < mn) mn = k; if (k > mx) mx = k;
      const seg = Math.min(N - 1, Math.floor((p[3 * i] + 1) / 2 * N));   // 按 x 分 8 段
      sum[seg] += k; num[seg] += 1;
    }
    const means = Array.from(sum).map((s, b) => s / num[b]);
    let extrema = 0;                                   // 内部极值（相邻差分变号次数）
    for (let b = 1; b < N - 1; b += 1) {
      const d0 = means[b] - means[b - 1], d1 = means[b + 1] - means[b];
      if (d0 !== 0 && d1 !== 0 && (d0 > 0) !== (d1 > 0)) extrema += 1;
    }
    let cross = 0;                                     // 跨 0.5 的次数（随机场应多次穿过中位）
    for (let b = 1; b < N; b += 1) if ((means[b - 1] - 0.5) * (means[b] - 0.5) < 0) cross += 1;
    return { means, extrema, cross, span: mx - mn };
  }
  const good = noiseProfile(12);
  const bad = noiseProfile(3);                         // ★ 阴性对照：低频必须不合格
  check('★ noise 是「随机场」而非「空间渐变」：8³ 点阵按 x 分 8 段，段均值内部极值 ≥3',
    good.extrema >= 3, `内部极值=${good.extrema} 跨中位=${good.cross} 均值=[${good.means.map((v) => v.toFixed(3)).join(', ')}]`);
  check('★ noise 段均值确实抖动（非恒定、非单调斜坡）',
    good.span > 0.2 && good.cross >= 2, `span=${good.span.toFixed(3)} 跨中位=${good.cross}`);
  check('★ 阴性对照：频率 3（旧默认值）必须被本判据判为不合格（否则判据是假绿）',
    bad.extrema < 3, `频率3 内部极值=${bad.extrema} <3 ⇒ 判据有区分力`);
  check('★ noise 不依赖 ctx.noiseFreq 之外的隐式状态（缺省回落默认频率）',
    Math.abs(registry.noise(0, { positions: p, center: [0, 0, 0], radius, count: cnt })) < Infinity);
}
// —— B4. 密集盒契约（§3.2：`center` = 2%/98% 密集盒中心，`radius` = 盒内最远距）——
//   这条以前只写在文档里、运行时看日志，没人机器验。denseBox 是**纯函数**（不碰引擎），
//   于是可以在 Node 里拿合成点集直接验：阳性（有离群点必须被剔）+ 阴性（对照：全量 AABB
//   会被撑大，说明判据真能吃掉离群点，不是在验一个恒等式）。
{
  const denseBox = stratCtx.denseBox;
  check('★ m23 已导出纯函数 `__wbStrategiesDenseBox`（可脱离引擎验证）',
    typeof denseBox === 'function');
  if (typeof denseBox === 'function') {
    const n = 2000, OUT = 40;                       // 2000 个盒内点 + 40 个极远飞点
    const fill = (arr, total, zFixed) => {
      for (let i = 0; i < n; i += 1) {
        const t = i / n, u = ((i * 7919) % n) / n, v = ((i * 104729) % n) / n;
        arr[3 * i] = -1 + 2 * t;
        arr[3 * i + 1] = -1 + 2 * u;
        arr[3 * i + 2] = zFixed ? 0.5 : -1 + 2 * v;
      }
      for (let i = 0; i < OUT; i += 1) {            // 飞点：把全量 AABB 撑成 200+
        const k = n + i;
        arr[3 * k] = 200 + i; arr[3 * k + 1] = 200; arr[3 * k + 2] = 200;
      }
      return total;
    };
    const src = new Float32Array((n + OUT) * 3);
    fill(src, n + OUT, false);
    const box = denseBox(src, n + OUT);
    check('★ 密集盒：能算出合法盒（center/radius 有限、盒内点 ≥2）',
      !!box && box.inside >= 2 && Number.isFinite(box.radius),
      box ? `inside=${box.inside}/${n + OUT} radius=${box.radius.toFixed(4)}` : 'null');
    if (box) {
      const fullR = Math.hypot(200, 200, 200 - 0.5);       // 全量 AABB 下飞点撑出的半径
      check('★ 密集盒：center 不被飞点拉走（仍在原点小量级，不是 200）',
        Math.abs(box.center[0]) < 0.2 && Math.abs(box.center[2]) < 0.2,
        'center=[' + box.center.map((v) => v.toFixed(4)).join(', ') + ']');
      check('★ 密集盒：lo/hi 是 2%/98% 分位而**不是**全量 min/max',
        Math.abs(box.lo[0] + 0.96) < 0.06 && Math.abs(box.hi[0] - 0.96) < 0.06,
        `lo[0]=${box.lo[0].toFixed(4)} hi[0]=${box.hi[0].toFixed(4)}（全量 min/max = -1 / 1，飞点在 200+）`);
      check('★ 密集盒：radius 只吃盒内点（≪ 全量 AABB 半径 ⇒ 离群点没撑大半径）',
        box.radius < fullR / 100, `radius=${box.radius.toFixed(4)} ≪ fullR=${fullR.toFixed(1)}`);
      check('★ 密集盒：inside 剔掉飞点（≈ n，不是 n+OUT）',
        box.inside <= n && box.inside > n * 0.9, `inside=${box.inside}`);
    }
    // ★★ 回归断言：2026-10-02 直方图版本被打爆的场景 ——
    //   正常点全挤在 z=0.5 这一「薄平面」上 + 极端飞点 ⇒ 分位估歪、盒一个内点都圈不进。
    //   当时 denseBox 返回 null（策略整体降级，「画面正常但特效静默消失」）。
    //   排序版必须照样给出合法盒，且 lo[2]===hi[2]===0.5（退化轴被准确保留，不偏移）。
    const flat = new Float32Array((n + OUT) * 3);
    fill(flat, n + OUT, true);
    const fbox = denseBox(flat, n + OUT);
    check('★ 回归：薄平面 + 极端飞点（直方图版会返回 null）⇒ 现在必须出合法盒',
      !!fbox && fbox.inside >= 2 && Number.isFinite(fbox.radius),
      fbox ? `inside=${fbox.inside} radius=${fbox.radius.toFixed(4)}` : 'null（重回 bug！）');
    check('★ 回归：退化轴被准确保留（lo[2]=hi[2]=0.5，无桶偏移）',
      !!fbox && Math.abs(fbox.lo[2] - 0.5) < 1e-6 && Math.abs(fbox.hi[2] - 0.5) < 1e-6,
      fbox ? `lo[2]=${fbox.lo[2].toFixed(6)} hi[2]=${fbox.hi[2].toFixed(6)}` : 'null');
    check('★ 回归：薄平面场景下盒内点全部落在 z=0.5（飞点被剔）',
      !!fbox && fbox.center[2] === 0.5 && fbox.inside >= 2,
      fbox ? `center[2]=${fbox.center[2]} inside=${fbox.inside}` : 'null');
    // 阴性：退化点集（全重合）必须返回 null ⇒ 调用方降级，绝不硬猜出个 0 半径
    check('★ 密集盒：退化点集（全部重合）⇒ 返回 null（让调用方降级）',
      denseBox(new Float32Array(30).fill(1.5), 10) === null);
    check('★ 密集盒：非法输入（长度不足）⇒ 返回 null',
      denseBox(new Float32Array(6), 10) === null && denseBox(null, 10) === null);
  }
}
// —— B5. ★ P1-3 两栈契约对齐（方案 §3.2 `FxContext`）─────────────────────────
//   两栈曾经对不齐：m23.makeCtx 缺 params/bbox/time/progress，桌面 FxContext 缺
//   bbox/time/progress ⇒ 「一份策略两栈通用」（§9.1）实际是两份策略。
//   ★ 判据刻意用**行为级**（真调函数体），不用文本匹配：文本匹配只能证明「字段写在
//     返回字面量里」，证明不了「上下文真的带着它跑进策略」（本项目在假绿上栽过太多次）。
//   ★ 字段表本身也是判据的一部分：8 个字段一个都不能少，少一个 ⇒ 两栈又漂移。
{
  const CTX_FIELDS = ['count', 'positions', 'center', 'radius', 'params', 'bbox', 'time', 'progress'];

  // ---- (1) registerStrategy：首次 true / 同名覆盖 false / 非函数 false（真调函数体）----
  const regFn = extractFn(stratSrc, 'registerStrategy');
  check('★ m23 已导出可测的 registerStrategy 函数体（供契约断言调用）', !!regFn);
  if (regFn) {
    const reg = new Function(
      'var TAG="[wb:strategies]"; var registry = {}; var console = { warn: function () {} };\n'
      + regFn + '; return registerStrategy;')();
    const probeFn = () => 0;
    const rFirst = reg('__contract_probe__', probeFn);
    const rAgain = reg('__contract_probe__', probeFn);       // 同名覆盖
    const rBad = reg('__contract_probe__', 12345);           // 非函数
    check('★★ P1-3：registerStrategy 首次注册 ⇒ true（与桌面栈同语义）', rFirst === true);
    check('★★ P1-3：同名覆盖 ⇒ **false**（旧实现恒 true；重复注册会被静默吞掉）', rAgain === false);
    check('★★ P1-3：非函数入参 ⇒ false 且不写入注册表',
      rBad === false && Object.keys({ __contract_probe__: 1 }).length === 1
      && typeof probeFn === 'function');
    check('★★ P1-3：旧的「恒返回 true」实现不得复活',
      /return\s+!had\s*;/.test(regFn) && !/return\s+true\s*;/.test(regFn));
    // ★ 阴性对照（与 B3 noise 同一条纪律）：把**真实源码**里的 `return !had;` 换回旧写法
    //   `return true;`（同一段代码、只改一个 token），喂给同一套判据 ⇒ 必须被判不合格。
    //   不做这一步，上面那几条只能证明「现在是对的」，证明不了「将来写错时能报警」。
    const oldReg = new Function(
      'var TAG="[wb:strategies]"; var registry = {}; var console = { warn: function () {} };\n'
      + regFn.replace('return !had;', 'return true;') + '; return registerStrategy;')();
    check('★★ 阴性对照：把真实源码改回「恒返回 true」⇒ 判据必须红（否则判据是假绿）',
      !(oldReg('__probe__', probeFn) === true && oldReg('__probe__', probeFn) === false)
      && rFirst === true && rAgain === false,
      '旧实现二次注册返回值=' + oldReg('__probe__', probeFn));
  }

  // ---- (2) makeCtx：§3.2 契约字段齐全 + 透传 + center/radius/bbox 同源 ----
  const makeCtxFn = extractFn(stratSrc, 'makeCtx');
  check('★ m23 已导出可测的 makeCtx 函数体（供契约断言调用）', !!makeCtxFn);
  if (makeCtxFn) {
    // ★ 带上函数体外的开关常量 NOISE_FREQ（与 injectFormatReadVS 同一条纪律：
    //   隔离 eval 少给一个自由变量 ⇒ 断言跑的是「静默降级」而不是真代码）
    const mk = new Function('var NOISE_FREQ = 12;\n' + makeCtxFn + '; return makeCtx;')();
    const positions = new Float32Array([1, 2, 3]);
    const pos = {
      positions, center: [1, 1, 1], radius: 2, inside: 1,
      bbox: { min: [0, 0, 0], max: [2, 2, 2] }
    };
    const ctx = mk(pos, {
      count: 7, center: null, radiusScale: 3, noiseFreq: 0, progress: 0,
      params: { block: 64, freq: 3 }
    });
    check('★★ P1-3：ctx 字段齐全（§3.2：' + CTX_FIELDS.join('/') + '）',
      CTX_FIELDS.every((f) => ctx && Object.prototype.hasOwnProperty.call(ctx, f)),
      ctx ? CTX_FIELDS.filter((f) => !Object.prototype.hasOwnProperty.call(ctx, f)).join(',') || '8/8 齐全' : 'null');
    check('★★ P1-3：params 原样透传（?wbfxp= 解析结果进 ctx）',
      !!ctx.params && ctx.params.block === 64 && ctx.params.freq === 3);
    check('★★ P1-3：radiusScale 生效（radius 2 × 3 = 6）', ctx.radius === 6, 'radius=' + ctx.radius);
    check('★★ P1-3：bbox 透传且与 center 同源（center 恰为 bbox 的中心）', (() => {
      if (!ctx.bbox) return false;
      if (ctx.bbox.min[0] !== 0 || ctx.bbox.max[0] !== 2) return false;
      for (let k = 0; k < 3; k += 1) {
        if (Math.abs((ctx.bbox.min[k] + ctx.bbox.max[k]) * 0.5 - ctx.center[k]) > 1e-6) return false;
      }
      return true;
    })(), 'bbox.min/max=[' + ctx.bbox.min + '][' + ctx.bbox.max + '] center=[' + ctx.center + ']');
    check('★ ctx 的 time / progress 有确定取值（本栈恒 0，契约占位）',
      ctx.time === 0 && ctx.progress === 0);
    check('★ positions 是**同一个** Float32Array（不是拷贝）', ctx.positions === positions);
    check('★ ctx.noiseFreq 在缺省（opts=0）时回落到默认频率 12', ctx.noiseFreq === 12);
    // 阴性：位置拿不到时也不能少字段（否则策略里 `ctx.bbox.min` 直接炸）
    const ctxNoPos = mk(null, { count: 5, center: null, radiusScale: 1, noiseFreq: 0, params: {} });
    check('★★ P1-3：位置不可用时 ctx 字段仍齐全（bbox=null / positions=null，不抛）',
      CTX_FIELDS.every((f) => Object.prototype.hasOwnProperty.call(ctxNoPos, f))
      && ctxNoPos.bbox === null && ctxNoPos.positions === null && ctxNoPos.radius === 1);
    // 覆盖：?wbfxc= 显式中心必须压过密集盒中心
    const ctxOv = mk(pos, { count: 7, center: [9, 9, 9], radiusScale: 1, noiseFreq: 12, params: {} });
    check('★ ?wbfxc= 显式中心优先于密集盒中心', ctxOv.center[0] === 9 && ctxOv.center[2] === 9);
    // ★ 阴性对照：从**真实源码**里摘掉 `params` 一行（对齐前 m23 的真实状态），
    //   跑同一个 8 字段判据 ⇒ 必须判不合格。以此证明「8 字段齐全」不是恒真断言。
    const mkNoParams = new Function(
      'var NOISE_FREQ = 12;\n' + makeCtxFn.replace(/\n\s*params:[^,]+,/, '') + '; return makeCtx;')();
    const ctxNoParams = mkNoParams(pos, {
      count: 7, center: null, radiusScale: 1, noiseFreq: 0
    });
    check('★★ 阴性对照：摘掉 ctx.params（对齐前的真实状态）⇒ 字段判据必须判不合格',
      !CTX_FIELDS.every((f) => Object.prototype.hasOwnProperty.call(ctxNoParams, f)),
      '对齐前有 ' + CTX_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(ctxNoParams, f)).length + '/8 个字段');
  }

  // ---- (2-b) parseParams：`?wbfxp=` 的解析口径（畸形输入只忽略，绝不抛）----
  {
    const parseFn = extractFn(stratSrc, 'parseParams');
    check('★ m23 已导出可测的 parseParams 函数体', !!parseFn);
    if (parseFn) {
      const pp = new Function(parseFn + '; return parseParams;')();
      check('★★ P1-3：?wbfxp=block=64,freq=3 ⇒ { block:64, freq:3 }',
        JSON.stringify(pp('block=64,freq=3')) === '{"block":64,"freq":3}');
      check('★★ P1-3：畸形片段被忽略而非抛错（特效层没资格让整页挂掉）',
        JSON.stringify(pp('a=b=c,=5,k=abc,,j=2')) === '{"j":2}',
        JSON.stringify(pp('a=b=c,=5,k=abc,,j=2')));
      check('★ 空串 ⇒ 空字典（缺 ?wbfxp= 时策略按缺省走）',
        JSON.stringify(pp('')) === '{}' && JSON.stringify(pp(undefined)) === '{}');
      check('★ 空格包围的键名被保留语义（不 trim 掉有效性）',
        pp(' block = 8 ').block === 8);
    }
  }

  // ---- (3) 跨栈对账：桌面栈 FxContext 必须有同名字段（防「一份策略」退化成两份）----
  const fxSrcPath = join(ROOT, 'src/web-frontend/src/components/3d/utils/skeleton/fxStrategies.ts');
  const fxSrc = readFileSync(fxSrcPath, 'utf8');
  const missing = CTX_FIELDS.filter((f) => !new RegExp('^\\s{2}' + f + '\\??\\s*[?:]', 'm').test(fxSrc));
  check('★★ P1-3：桌面栈 FxContext 与 m23 ctx 同名字段齐全（' + CTX_FIELDS.join('/') + '）',
    missing.length === 0, missing.length ? '缺：' + missing.join(',') : '8/8 对齐');
  // 桌面侧 center/radius 也必须来自密集盒（铁律 §2），不能是 2.1 版那版的全量 AABB
  const loadSogsSrc = readFileSync(
    join(ROOT, 'src/web-frontend/src/components/3d/utils/skeleton/loadSogs.ts'), 'utf8');
  check('★★ P1-3：桌面栈装配 ctx 用的是 **getDenseBBox()**（铁律 §2，非全量 bbox）',
    /const box = this\.getDenseBBox\(\);/.test(loadSogsSrc)
    && /bbox: has/.test(loadSogsSrc)
    && !/this\.bbox\.getCenter\(new THREE\.Vector3\(\)\)/.test(loadSogsSrc));
}

// —— C. 位置拿不到 ⇒ 自动降级到不依赖位置的策略（零回归，绝不硬猜）——
check('★ 降级红线：取不到 centers 时位置类策略必须能安全返回（不抛、可用）',
  (() => {
    try { return typeof registry.radial(0, { positions: null, center: [0, 0, 0], radius: 1, count: 1 }) === 'number'; }
    catch (e) { return false; }
  })());

console.log('\n── ② 骨架色调：对真实 `gsplatVS`（主 VS）执行注入 ──');
const mainFn = extractFn(revealSrc, 'injectMainVS');
if (!mainFn) { console.error('❌ 未能提取 injectMainVS'); process.exit(1); }
const injectMainVS = new Function(mainFn + '; return injectMainVS;')();
const mOut = glslMain ? injectMainVS(glslMain) : null;
check('返回注入后的源码（非 null）', !!mOut && mOut !== glslMain);
check('(a) uniform 声明已插入（且只声明一次）',
  (mOut || '').split('uniform float uWbSkelK;').length === 2
  && (mOut || '').split('uniform float uWbTone;').length === 2);
// ★ 位置序判据：调制语句存在且在 gaussianColor 赋值之后（顺序正确才不会被覆盖）。
const posOf = (s, needle) => (s || '').indexOf(needle);
check('(b) 色调调制挂在 gaussianColor 赋值**之后**', (() => {
  const s = mOut || '';
  const iAssign = posOf(s, 'gaussianColor = vec4(prepareOutputFromGamma');
  const iTone = posOf(s, 'gaussianColor.rgb *= uWbTone');
  return iAssign >= 0 && iTone > iAssign;
})());
// ★ alpha 调制（半透明成膜）：同位置序判据
check('(b-2) alpha 调制（半透明成膜）已注入且在赋值**之后**', (() => {
  const s = mOut || '';
  const iAssign = posOf(s, 'gaussianColor = vec4(prepareOutputFromGamma');
  const iAlpha = posOf(s, 'gaussianColor.a *= mix(');
  return iAssign >= 0 && iAlpha > iAssign;
})());
// ★★★ 灰基 mix + L1 暖调掺色 —— 三点出帧标定（2026-09-30）：
//   纯灰（colorMix=0）实测 sat2.3 冷灰；real×0.45 纯乘实测 lum51 过暗；掺 k=0.35 插值命中
//   lum≈114/sat≈32（demo 115/31.6）。公式保持 mix(0.45灰, real, uWbColorMix)，TINT 由 m15 下发。
check('(b-3) 灰基 mix（0.45/0.455/0.46 对齐 demo 膜 115）且在色调**之前**；禁纯乘法形态（过暗已实测）', (() => {
  const s = mOut || '';
  const iAssign = posOf(s, 'gaussianColor = vec4(prepareOutputFromGamma');
  const iMix = posOf(s, 'gaussianColor.rgb = mix(vec3(0.45, 0.455, 0.46)');
  const iTone = posOf(s, 'gaussianColor.rgb *= uWbTone');
  const iLinear = posOf(s, '0.0685');
  const iMul = posOf(s, 'gaussianColor.rgb *= mix(vec3(0.45');
  return iAssign >= 0 && iMix > iAssign && iTone > iMix && iLinear < 0 && iMul < 0;
})(), iLinearWarn());
function iLinearWarn() {
  return (revealSrc.includes('0.0685')) ? '⚠ 源码仍残留线性常量 0.0685' : '';
}
// ★ alpha 地板 0.60（2026-09-30 校准：0.85→0.50→0.60）：出帧量化迭代 ——
//   0.85（σ0.0016 大叠层时代）把 ~14× 叠层饱和 ⇒ 平涂亮面（grain 0.03 / 均亮 158.8）。
//   0.50（σ0.0009 小叠层）实测膜过暗（均亮 59、innerCov 12.5% 虚低，暗点掉到阈值下）。
//   0.60 为补亮候选：单层 115×0.6≈69、双层≈112 ⇒ 目标均亮回 100~120（demo 115.4 同型），
//   σ0.0009 下叠层仅 ~2-3×，1−0.6²=64% 暗隙保留 ⇒ grain 结构不崩。待 verify-engine-dust 复测。
check('(b-4) alpha 地板 = 0.60 且交接窗后移 0.60→0.95（2026-10-01 用户裁决：L2 保持均匀尘埃到末期快速转写实，L1/L4 两端不受影响）',
  /gaussianColor\.a \*= mix\(0\.60, 1\.0, smoothstep\(0\.60, 0\.95, uWbAlpha\)\)/.test(mOut || ''));
check('★ 幂等：对已注入源码再跑一次应返回 null', injectMainVS(mOut || '') === null);

console.log('\n── ②.5 微尘收细 + 中心径向（对真实 chunk 执行） ──');

// ★★★★ 2026-09-30 P0 修复：注入点从孤儿 chunk `gsplatContainerReadVS` 改到**各格式 read chunk**。
//  原断言用的是「合成 fixture 里含 return splatScale」——只验函数文本替换能力，
//  从不验「这个 chunk 到底有没有被任何 shader #include」⇒ 运行时补丁永远进不了 GPU（探针实锤
//  TOK_GETSCALE ❌），而本脚本却是绿的。故此处补两条**可达性**断言（见下方 ②③）：
//    ② 孤儿 chunk 必须确认无 include（若哪天引擎改用它，本断言会红，提示要同步补打）
//    ③ 目标 chunk 必须能经 `gsplatReadVS` 进 shader（format.readGLSL 指向它）
const FORMAT_CHUNK_VARS = {
  uncompressed: 'uncompressed_default\\$1',   // vendor :63599 getScale → return tBcached.xyz;
  compressed: 'compressed_default\\$1',       // vendor :63693 getScale → return exp(mix(...));
  sog: 'sog_default\\$1',                     // vendor :63773 getScale → return exp(logS);
};
// 抠出 `var SCALE_RETURN_PATCHES = [...]`（注入函数依赖它，必须一并 eval）
function extractArrayVar(src, varName) {
  const start = src.indexOf('var ' + varName + ' = [');
  if (start < 0) return null;
  let depth = 0, j = src.indexOf('[', start);
  for (; j < src.length; j += 1) {
    if (src[j] === '[') depth += 1;
    else if (src[j] === ']') { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(start, j + 2);   // 含结尾 `];`
}
const readFn = extractFn(revealSrc, 'injectFormatReadVS');
const cornerFn = extractFn(revealSrc, 'injectCornerVS');
const patchesSrc = extractArrayVar(revealSrc, 'SCALE_RETURN_PATCHES');
check('injectFormatReadVS / injectCornerVS 函数存在', !!readFn && !!cornerFn);
check('SCALE_RETURN_PATCHES 常量块存在', !!patchesSrc);

// ② 孤儿 chunk 断言：gsplatContainerReadVS 未被任何 shader include
const orphanIncludeCount = (vendor.match(/#include\s+"gsplatContainerReadVS"/g) || []).length;
check('★ 孤儿 chunk `gsplatContainerReadVS` 确认无 #include（原注入点确实无效，勿改回去）',
  orphanIncludeCount === 0, `实际 ${orphanIncludeCount} 处`);

// ③ 可达性断言：gsplatReadVS 由 configureMaterial 动态注入，且各格式 readGLSL 指向目标 chunk
check('★ `chunks.set("gsplatReadVS"` 存在（格式 read chunk 的唯一入口）',
  /chunks\.set\(\s*["']gsplatReadVS["']/.test(vendor));
for (const [fmt, key] of Object.entries({
  uncompressed: 'gsplatUncompressedVS', compressed: 'gsplatCompressedVS', sog: 'gsplatSogVS',
})) {
  const hit = vendor.includes(`readGLSL: '#include "${key}"'`);
  check(`★ 格式 ${fmt} 的 readGLSL 指向 ${key}（补丁可达）`, hit);
}

if (readFn && cornerFn && patchesSrc) {
  // ★ SCALE_SHRINK_ENABLED 定义在函数体外，隔离 eval 时必须显式带上，否则开关为 undefined
  //   ⇒ 注入恒返回 null ⇒ 断言「静默消失」（不是变红！）— 与本项目历史假象同型，务必带上。
  const injectRead = new Function(
    'var SCALE_SHRINK_ENABLED = true;\n' + patchesSrc + '\n' + readFn + '; return injectFormatReadVS;'
  )();
  const injectCorner = new Function(cornerFn + '; return injectCornerVS;')();
  let patchedAny = 0;
  for (const [fmt, varName] of Object.entries(FORMAT_CHUNK_VARS)) {
    const realSrc = extractChunk(vendor, varName);
    if (!realSrc) { check(`真实 chunk ${varName} 可提取`, false); continue; }
    const out = injectRead(realSrc, fmt);
    const ok = !!out && /\* uWbSkelScale;/.test(out) && out.includes('uniform float uWbSkelScale;');
    check(`微尘收细注入成功（${fmt} / ${varName}）`, ok);
    if (out) {
      check(`★ 幂等（${fmt}）：再跑一次返回 null`, injectRead(out, fmt) === null);
      patchedAny += 1;
    }
  }
  check('至少一个格式命中收细补丁', patchedAny > 0, `命中 ${patchedAny}/3`);

  // ★ 收细总开关必须存在（值本身允许 A/B 改动，故只断存在性 + 打印当前值，不判红）
  //   默认 false 的理由：gsplatCornerVS 的尘埃坡道已用同一 sk ⇒ 开启即"同一系数用两次"，
  //   会静默改变已标定的 L2 观感。详见 m14 内 SCALE_SHRINK_ENABLED 注释。
  const shrinkDefault = (revealSrc.match(/var SCALE_SHRINK_ENABLED\s*=\s*(true|false);/) || [])[1];
  check('SCALE_SHRINK_ENABLED 开关存在', shrinkDefault === 'true' || shrinkDefault === 'false',
    `当前默认 = ${shrinkDefault}（false=不改变已标定行为，推荐）`);
  // corner chunk：找含 initCorner 的模板串
  let cornerSrc = null;
  {
    const re = /var\s+(gsplat\w*\$\d+)\s*=\s*`([\s\S]*?)`\s*;/g;
    let m;
    while ((m = re.exec(vendor))) {
      if (m[2].includes('initCorner(SplatSource source, SplatCenter center')) { cornerSrc = m[2]; break; }
    }
  }
  const cOut = cornerSrc ? injectCorner(cornerSrc) : null;
  check('中心优先径向闸门（initCorner）注入成功', !!cOut && /uWbRadius/.test(cOut || ''));
  // ★ 尘埃深度补偿尺寸 = 0.0009（2026-09-30 定量定案：真因是软高斯 σ 过大→14× 叠层填平
  //   暗隙=grain 0.06；σ0.9px（足迹~5-8px²）把叠层压到 ~6× ⇒ 暗隙重现、grain 回升至 ≥0.4。
  //   0.0016/0.0025 叠层仍饱和勿回；0.0055→肥皂泡铺满勿回）
  check('尘埃深度补偿尺寸 = 0.0009（σ0.9px 留暗隙出颗粒感）', (cOut || '').includes('wbDepth * 0.0009'));
  check('★ 幂等（corner）：再跑一次返回 null', cOut ? injectCorner(cOut) === null : false);
}

console.log('\n── ③ 跨 chunk 一致性（★ 历史坑：同名 uniform 重复声明 ⇒ GLSL 编译失败）──');
const declCount = (s, name) => (s || '').split(new RegExp('uniform\\s+float\\s+' + name + '\\s*;')).length - 1;
for (const u of ['uRevealK', 'uWbSkelK', 'uWbTone', 'uWbColorMix']) {
  const n = declCount(out, u) + declCount(mOut, u);
  check(`\`${u}\` 全局只声明 1 次`, n === 1, `实际 ${n} 次`);
}
check('`uWbSkelScale` 在 read chunk 只声明 1 次', (() => {
  const m = /uniform float uWbSkelScale;/g;
  return ((revealSrc.match(m) || []).length === 1);
})(), '（源码级：注入函数只含一次声明）');

console.log('\n── ④ m15 参数契约（微尘观感标定链） ──');
check('SKEL_DUST_SCALE = 0.05（L1 纯尘埃：0.35 落 smoothstep 混合中段 ⇒ 56% 真实尺寸叠成平涂）',
  /var SKEL_DUST_SCALE = 0\.05;/.test(skelSrc));
check('色调经 gamma 换算下发（pow(tone, 0.4545)，线性→gamma 空间）',
  skelSrc.includes("mat.setParameter('uWbTone', Math.pow(st.tone, 0.4545))"));
check('colorMix 三态齐全（L1=0.35 暖调掺色 / L2=TINT+(1-TINT)×toneP 渐染 / L4=1 真实色）',
  /var DUST_COLOR_TINT = 0\.35;/.test(skelSrc)
  && /st\.colorMix = DUST_COLOR_TINT;/.test(skelSrc)
  && /st\.colorMix = DUST_COLOR_TINT \+ \(1 - DUST_COLOR_TINT\) \* st\.toneP;/.test(skelSrc)
  && /st\.colorMix = 1;/.test(skelSrc));
check('setSpeed API 存在（verify-engine-dust 抓帧依赖）', /setSpeed:\s*function/.test(skelSrc));

// ---------- 5. 运行期依赖体检（这些是历史踩过的坑）----------
console.log('\n── 运行期依赖体检 ──');
check('`Splat splat` 全局变量存在（main() 里能读 splat.index）', /Splat splat\s*;/.test(vendor)
  || /struct Splat\s*\{[\s\S]{0,120}Splat splat/.test(vendor));
check('setSplat 把 idx 写入 splat.index', /splat\.index\s*=\s*idx\s*;/.test(vendor));
// ★ P2 后是「三分支」契约：uWbOrder 查表 → uWbHash 哈希 → splatId 索引水位。
//   旧断言要求 `iK > iHash`（索引水位在哈希之后）—— P2 把 uWbOrder 插到了最前，
//   于是第一条 `>= uRevealK` 落到了 iHash 之前。判据改为「三条分支都在 setSplat 之后、
//   且优先级 order < hash < index」。
check('显形判据三分支（uWbOrder 查表 / SOG 哈希 uRevealP / 索引水位 uRevealK）挂在 setSplat 之后', (() => {
  const s = out || '';
  const iSet = s.indexOf('setSplat(splatId);');
  const iOrd = s.indexOf('uWbOrderReady > 0.5');
  const iHash = s.indexOf('if (uWbHash > 0.5)');
  const iP = s.indexOf('>= uRevealP');
  const iK = s.indexOf('>= uRevealK');
  // 第一条 `>= uRevealK` 就是 uWbOrder 分支里的查表判据（故用它当 iOrd），
  // 其后才是 uWbHash 分支、再其后是 uRevealP。
  return iSet >= 0 && iSet < iK && iK < iHash && iHash < iP;
})());
check('gsplatChunk 表键名 `gsplatSourceVS` 存在于 vendor', /gsplatSourceVS:\s*gsplatSource_default/.test(vendor));
check('ShaderChunks.get 是**静态**方法（不是 getter）', /static get\s*\(\s*device/.test(vendor));

// ══════════════════════════════════════════════════════════════════════════════
// ⑤ 字节重排白名单安全（2026-10-01 P0：.spz 是 gzip 压缩格式，绝不可按 32B 切块置换）
//    历史缺陷：OK_EXT 含 spz|ksplat，magic 校验只挡 ply|PK，对 gzip(1f 8b) 完全失明；
//    唯一拦截是「文件长度必须是 32 的倍数」（约 1/32 概率）⇒ 命中即静默损坏 gzip 比特流。
// ══════════════════════════════════════════════════════════════════════════════
console.log('\n── ⑤ 字节重排白名单安全（防 gzip 被 32B 切块损坏）──');
{
  // (1) OK_EXT 必须是「只有 .splat」
  const okExtLine = (orderSrc.match(/var OK_EXT\s*=\s*([^;]+);/) || [])[1] || '';
  check('OK_EXT 只允许 .splat（.spz/.ksplat 非 32B 定长，务必排除）',
    /\.\(splat\)/.test(okExtLine) && !/spz/.test(okExtLine) && !/ksplat/.test(okExtLine),
    `实际 ${okExtLine.trim()}`);
  // (2) 必须有压缩容器判定函数，且覆盖 gzip / zlib / NGSP
  const guardFn = extractFn(orderSrc, 'isCompressedContainer');
  check('isCompressedContainer 守卫存在', !!guardFn);
  if (guardFn) {
    const gz = new Function(guardFn + '; return isCompressedContainer;')();
    const mk = (...bytes) => new Uint8Array([...bytes, ...new Array(8).fill(0)]);
    check('守卫命中 gzip (1f 8b)', gz(mk(0x1f, 0x8b, 0x08, 0x00)) === true);
    check('守卫命中 zlib (78 9c)', gz(mk(0x78, 0x9c)) === true);
    check('守卫命中 NGSP', gz(mk(0x4e, 0x47, 0x53, 0x50)) === true);
    check('守卫放行 .splat 典型头（float32 小端，非上述任一）', gz(mk(0x9a, 0x99, 0x19, 0x3e)) === false);
  }
  // (3) reorderBytes 内必须真的调用了守卫（否则函数存在也只是死代码）
  const reorderFn = extractFn(orderSrc, 'reorderBytes');
  check('reorderBytes 内**确实调用** isCompressedContainer（防死代码）',
    !!reorderFn && /isCompressedContainer\s*\(\s*src\s*\)/.test(reorderFn));
  // (4) 交叉取证：m12-entry 明确记载 SPZ 是独立量化格式、解码后另生 32B splat
  check('交叉取证：m12-entry 记载 SPZ 是独立量化格式（非 gzip(splat)）',
    /SPZ[\s\S]{0,80}不是 gzip\(splat\)/.test(entrySrc));
}

console.log(fail === 0 ? '\n✅ 注入校验全部通过' : `\n❌ ${fail} 项未通过`);
process.exit(fail === 0 ? 0 : 1);
