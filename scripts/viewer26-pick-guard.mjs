#!/usr/bin/env node
/**
 * viewer26 拾取链回归闸门（防止「光圈悬空」类问题复发）
 *
 * 背景：2026-11-15 修过 3 个叠加 bug（fast 跳过 splat 拾取 / AABB 取入射面 / 法线数组 clone 崩溃）。
 * 这里把当时的判据固化成静态断言：任何人改 m12-entry.js 破坏下面任一条，本脚本直接失败。
 *
 * 用法：node scripts/viewer26-pick-guard.mjs
 * 退出码：0 通过；1 有回归
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const M12 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m12-entry.js');
const HTML = path.join(ROOT, 'backend/static/supersplat-viewer26/index.html');
const SHOWCASE = path.join(ROOT, 'src/web-frontend/src/showcase/pages/ShowcasePage.tsx');

const fails = [];
const warns = [];
const src = fs.readFileSync(M12, 'utf8');

// 1) 绝不能回到「导航(fast)跳过 splat 拾取」——这是光圈悬空的复发点
if (/if\s*\(\s*!fast\s*&&\s*picker/.test(src)) {
  fails.push('doPick 又出现 `if (!fast && picker…)`：导航单击会退回 AABB（光圈悬空复发点）');
}

// 2) splat 拾取必须先于 AABB 兜底（官方语义：表面优先，AABB 只是最后兜底）
const iPick = src.indexOf('pickSurface');
const iAabb = src.indexOf('tCenter');
if (iPick < 0) fails.push('找不到 pickSurface 调用');
if (iAabb < 0) fails.push('AABB 兜底不是「内容中心」口径（找不到 tCenter）');
if (iPick > 0 && iAabb > 0 && iPick > iAabb) fails.push('pickSurface 出现在 AABB 兜底之后：顺序应为首选表面、AABB 垫底');

// 3) 内部事件的法线必须是 Vec3（m09.setTarget 会 normal.clone()）
if (!/normalToVec3/.test(src)) fails.push('缺少 normalToVec3：法线仍是数组 ⇒ orbitTarget:set 会抛 clone 崩溃');
if (/return \{ position: pos, normal \}/.test(src)) fails.push('仍有直接返回数组法线的分支（normal 未转 Vec3）');

// 4) 冷建树保护（>2500ms 降级），避免超大点云每次点击都卡
if (!/__wbPickSlow/.test(src)) warns.push('未找到 __wbPickSlow：超大点云首点可能多次卡顿');

// 5) 版本戳一致性：改了 m12 必须同步 index.html 的 _cb 与父页 VIEWER_VERSION
const html = fs.readFileSync(HTML, 'utf8');
const m12Cb = (html.match(/m12-entry\.js\?_cb=([0-9a-z]+)/) || [])[1];
const showSrc = fs.readFileSync(SHOWCASE, 'utf8');
const viewerVer = (showSrc.match(/const VIEWER_VERSION = '([^']+)'/) || [])[1];
if (!m12Cb) fails.push('index.html 里找不到 m12-entry.js?_cb= 版本戳');
if (m12Cb && viewerVer && m12Cb !== viewerVer) {
  fails.push(`版本戳不一致：index.html m12 _cb=${m12Cb} ≠ 父页 VIEWER_VERSION=${viewerVer}（用户会吃旧缓存）`);
}

// 6) 官方语义提醒：碰撞体优先于 splat 拾取
if (!/hasCollision/.test(src)) warns.push('未找到 hasCollision：有碰撞体的模型可能不再优先走 queryRay（与官方顺序不一致）');


// 7) 交互语义（2026-11-19 产品口径）：
//    · 环绕模式单击/双击都只「以点位为环绕中心」，不得换工具（用户实锤：双击切 fly 会让人丢失镜头）
//    · 仅步行模式保留官方「切 fly 走过去」
//    · 单击对焦必须延迟并可被双击取消
const M08 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m08-navigation.js');
const m08 = fs.readFileSync(M08, 'utf8');
if (!/_orbitClickTimer/.test(m08)) fails.push('m08 缺少单击延迟/双击取消（_orbitClickTimer）：双击会先触发两次对焦');
// 只看双击处理体（键盘 1/2/WASD 里的 fly 切换属官方行为，不在此列）
const iDbl = m08.indexOf('_onInputEvent');
const iTap = m08.indexOf('_onMobileTap');
const dblBody = iDbl >= 0 ? m08.slice(iDbl, iTap > iDbl ? iTap : iDbl + 4000) : '';
if (!dblBody) fails.push('m08 找不到 _onInputEvent 双击处理体');
const flyInDbl = (dblBody.match(/state\.cameraMode = 'fly'/g) || []).length;
if (flyInDbl === 0) fails.push('m08 步行模式缺少「切 fly」：walk 双击应切飞行并走过去');
if (flyInDbl > 1) fails.push(`m08 双击体出现 ${flyInDbl} 处 cameraMode='fly'：环绕模式双击又被改成切飞行（应只留 walk 分支）`);
if (!/orbitTarget:set/.test(dblBody)) fails.push('m08 双击分支缺少 orbitTarget:set：环绕模式双击必须把枢轴设到点位');
const M06 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m06-camera-mgr.js');
const m06 = fs.readFileSync(M06, 'utf8');
// ★ 2026-11-19 回滚：单击只对准（官方语义）。出现推进常量/位置插值即视为回归——无碰撞必穿模。
if (/DIST_STEP/.test(m06)) fails.push('m06 又出现单击自动推进（DIST_STEP）：无碰撞会击穿模型');
if (/p2x/.test(m06)) fails.push('m06 pick 缓动又改了相机位置（p2x）：单击应只对准');

// 8) LOD 揭幕（2026-11-19）：跳过四层演出时 TL 必须停在终态，否则灰屏 + 彩色硬颗粒
const M27 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js');
const m27 = fs.readFileSync(M27, 'utf8');
if (!/_runningU/.test(m27)) {
  fails.push('m27 缺少未起播中性安全阀（_runningU）：跳过 replay() 后 TL.tone/colorMix 为 undefined ⇒ 灰屏 + 彩色硬颗粒');
}
if (/m\.setParameter\('wbTone',\s*clamp01\(TL\.tone\)\)/.test(m27)) {
  fails.push('m27 wbTone 又直接读 TL.tone（绕过安全阀）');
}
if (/m\.setParameter\('wbColorMix',\s*clamp01\(TL\.colorMix\)\)/.test(m27)) {
  fails.push('m27 wbColorMix 又直接读 TL.colorMix（绕过安全阀）');
}
if (!(/TL\.tone = 1;\s*TL\.skelScale = 1;\s*TL\.colorMix = 1/.test(m27) || /setPhaseFromProgress\(1\)/.test(m27))) {
  warns.push('m27 跳过 replay 的分支未见显式终态（TL 三项=1 或 setPhaseFromProgress(1)）');
}

// 9) 光圈口径（2026-11-19）：2s 收回；尺寸按 walkAllowed（不是按模式）；揭幕只认镜头中心
const M09 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m09-pick.js');
const m09 = fs.readFileSync(M09, 'utf8');
if (!/RING_HOLD_MS/.test(m09)) fails.push('m09 缺少 RING_HOLD_MS：点击后光圈不会约 2s 收回');
if (!/const RING_HOLD_MS[\s\S]{0,200}\? n : 2000;/.test(m09)) warns.push('m09 RING_HOLD_MS 默认值不是 2000ms');
if (!/return this\.state\.walkAllowed \? null : SCREEN_OUTER_PIXELS;/.test(m09)) {
  fails.push('m09 screenPixelsForRing 被改成按模式判断：官方口径是 walkAllowed 决定世界/屏幕尺寸');
}
if (!/var bw = 256, bh = 160;/.test(m27)) fails.push('m27 揭幕采样区不是中心 256×160（镜头中心辐射口径）');

// 10) 四层观感一致性：两条路线的「尘埃→写实」交接点必须同值（注释契约，2026-11-19 修过一次分叉）
const M15 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js');
const m15 = fs.readFileSync(M15, 'utf8');
const hand15 = (m15.match(/var SKEL_HANDOVER_P = \(function[\s\S]{0,400}?return\s+([0-9.]+);/) || [])[1];
const hand27 = (m27.match(/var SKEL_HANDOVER_P = ([0-9.]+);/) || [])[1];
if (!hand15 || !hand27) warns.push('未能解析两处 SKEL_HANDOVER_P（四层交接点一致性检查跳过）');
else if (Number(hand15) !== Number(hand27)) {
  fails.push(`SKEL_HANDOVER_P 分叉：m15=${hand15} ≠ m27=${hand27}（quad 与 LOD 的凝结节奏会不一致）`);
}

// 11) 两条路线的观感常量必须同值（改一处忘另一处 = 两条通道观感分叉）
const M14 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-core.js');
const m14 = fs.readFileSync(M14, 'utf8');
const num = (src, re) => { const m = src.match(re); return m ? Number(m[1]) : null; };
const tint15 = num(m15, /var DUST_COLOR_TINT = ([0-9.]+)/);
const tint27 = num(m27, /var DUST_COLOR_TINT = ([0-9.]+)/);
const tone14 = num(m14, /var FILL_TONE_MIN = ([0-9.]+)/);
const tone27 = num(m27, /var TONE_MIN = ([0-9.]+)/);
if (tint15 !== null && tint27 !== null && tint15 !== tint27) {
  fails.push(`DUST_COLOR_TINT 分叉：m15=${tint15} ≠ m27=${tint27}（L1 彩色程度会不一致）`);
}
if (tone14 !== null && tone27 !== null && tone14 !== tone27) {
  fails.push(`色调起点分叉：m14 FILL_TONE_MIN=${tone14} ≠ m27 TONE_MIN=${tone27}（L2 明暗节奏会不一致）`);
}

// 12) 四段语义：L3 起点/底色必须两通道同值（2026-11-19 定稿）
const l3a = num(m15, /var L3_START_P = ([0-9.]+)/);
const l3b = num(m27, /var L3_START_P = ([0-9.]+)/);
const l3ca = num(m15, /var L3_COLOR_TINT = ([0-9.]+)/);
const l3cb = num(m27, /var L3_COLOR_TINT = ([0-9.]+)/);
if (l3a === null || l3b === null) fails.push('缺少 L3_START_P（四段语义的「上色」起点）');
else if (l3a !== l3b) fails.push(`L3_START_P 分叉：m15=${l3a} ≠ m27=${l3b}`);
if (l3ca !== null && l3cb !== null && l3ca !== l3cb) fails.push(`L3_COLOR_TINT 分叉：m15=${l3ca} ≠ m27=${l3cb}`);

// 13) L3 最短停留（防止时长压缩把「上色」压成一闪而过）
const l3m15 = num(m15, /var L3_MIN_MS = ([0-9.]+)/);
const l3m27 = num(m27, /var L3_MIN_MS = ([0-9.]+)/);
if (l3m15 === null || l3m27 === null) fails.push('缺少 L3_MIN_MS：L3「上色」可能被时长压缩吃掉');
else if (l3m15 !== l3m27) fails.push(`L3_MIN_MS 分叉：m15=${l3m15} ≠ m27=${l3m27}`);

// 14) 2026-11-20 海报→模型无缝衔接（用户实锤：撤海报即黑 ~10-20s、L2 径向微尘球=「萎缩一团」）
const M14R = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-reveal.js');
const m14r = fs.readFileSync(M14R, 'utf8');
const mixDecl = (m14r.match(/WB_COLOR_MIX_DECL/g) || []).length;
if (mixDecl < 4) {
  fails.push('m14-wb-reveal 的 uWbColorMix 声明未加 #ifndef 宏闸（corner chunk 先于主 VS 使用 ⇒ SOG/quad 顶点着色器编译失败 = 整屏黑）');
}
if (!/if \(_entryFull\)/.test(m15)) {
  fails.push('m15 缺少首次进入满态直出（_entryFull）：海报撤掉后仍会先黑 10~20s');
}
if (!/_entryFull = false;/.test(m15)) {
  fails.push('m15 手动 replay() 未清除 _entryFull：手动重播不会从 L1 演出');
}
if (!/if \(_entryFull\) \{[\s\S]{0,400}setPhaseFromProgress\(1\);/.test(m27)) {
  fails.push('m27 首次揭幕未给满态（setPhaseFromProgress(1)）：L2 径向微尘球会被用户当成「萎缩一团」');
}

// 15) 2026-11-21 观赏时长单一真源（三处各抄一份 ⇒ 补父页同源时漏一处 =
//     面板显示 8s 实际演 20s）。m18/m24/m27 必须委托 core.wbResolveDurSec，
//     L1 平台 m15/m27 必须同用 core.wbL1CapMs。
const M18 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m18-wb-adaptive.js');
const M24 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m24-fx-panel.js');
const m18 = fs.readFileSync(M18, 'utf8');
const m24 = fs.readFileSync(M24, 'utf8');
for (const [tag, src] of [['m18', m18], ['m24', m24], ['m27', m27]]) {
  if (!/wbResolveDurSec\(\)/.test(src)) {
    fails.push(`${tag} 未委托 core.wbResolveDurSec（时长口径会三处漂移）`);
  }
}
if (!/wbL1CapMs\(_durTotalMs\)/.test(m15)) fails.push('m15 l1WatchCapMs 未用 core.wbL1CapMs（quad 与 LOD 的 L1 时长会分叉）');
if (!/wbL1CapMs\(DUR_TOTAL_MS\)/.test(m27)) fails.push('m27 l1WatchMs 未用 core.wbL1CapMs（quad 与 LOD 的 L1 时长会分叉）');
if (!/function wbResolveDurSec\(\)/.test(m14) || !/function wbL1CapMs\(/.test(m14)) {
  fails.push('m14-wb-core 缺少时长单一真源（wbResolveDurSec / wbL1CapMs）');
}

// 16) 2026-11-21 序纹理构建不得回退为「首帧同步构建」：7M 点实测会阻塞首帧 7.3s
const M22 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m22-wb-ordertex.js');
const M23 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m23-wb-strategies.js');
const m22 = fs.readFileSync(M22, 'utf8');
const m23 = fs.readFileSync(M23, 'utf8');
if (!/__wbOrderTexGenAsync/.test(m23)) fails.push('m23 缺少 __wbOrderTexGenAsync（冷启动会退回同步生成）');
if (!/__wbOrderTexGenAsync\(count,\s*nextTick\)/.test(m22)) fails.push('m22 attach 未使用异步生成入口');
if (!/async function attach\(/.test(m22)) fails.push('m22 attach 不是异步分帧实现（首帧会被大模型构建阻塞）');
if (!/pendingBuild = \{ renderer: this/.test(m22)) fails.push('m22 首次 update 又同步启动构建（应登记待建、等海报撤下）');
if (!/wb:poster-lifted/.test(m22)) fails.push('m22 缺少海报撤下触发（待建构建不会启动）');
// 17) 分帧切片必须同片长：m22/m23 各有一份 SLICE_POINTS（分叉会让两边让出节奏不一致）
const sp22 = num(m22, /var SLICE_POINTS = ([0-9]+)/);
const sp23 = num(m23, /var SLICE_POINTS = ([0-9]+)/);
if (!(sp22 > 0) || !(sp23 > 0)) fails.push('缺少 SLICE_POINTS（分帧切片被移除？首帧又会阻塞）');
else if (sp22 !== sp23) fails.push(`SLICE_POINTS 分叉：m22=${sp22} ≠ m23=${sp23}`);

// 18) 2026-11-21 ?wbentry=1 入场演出必须从 L1 起播（LOD 曾对齐到 L2、缺第一层）
if (/STATE\.progress = SKEL_RATIO \+ 0\.01/.test(m27)) {
  fails.push('m27 入场演出又对齐到 L2 起点（?wbentry=1 会缺 L1）');
}
if (/_forced/.test(m27) && !/wbentry=1[\s\S]{0,700}?replay\(\)/.test(m27)) {
  fails.push('m27 ?wbentry=1 分支未复用 replay()（入场演出缺 L1）');
}

// 19) 2026-11-21 时长圆钮不得再用 ox.active 闸住 setDuration（LOD 加载中切档会丢）
//     （M24/m24 已在第 15 条读取，这里复用）
if (/typeof ox\.setDuration === 'function' && ox\.active/.test(m24)) {
  fails.push('m24 仍用 ox.active 闸住 setDuration（LOD 加载中切档会被静默丢弃）');
}
if (!/ox\.setDuration\(next\)/.test(m24)) fails.push('m24 时长圆钮未同步 m27（LOD 路线不吃档位）');

// 20) 2026-11-21 保存镜头纵向 FOV 不得丢失：m10 完整格式还原分支必须传 vfov
const M10 = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m10-renderer.js');
const m10 = fs.readFileSync(M10, 'utf8');
if (!/vfov: \(typeof config\.camera\.vfov === 'number'\)/.test(m10)) {
  fails.push('m10 还原保存机位未传 vfov（纵向 FOV 会回退成水平值，构图比海报广）');
}

// 21) 2026-11-21 SOG meta v3 兼容：vendor 必须用 >=2 判定（否则 v3 走 v1 upgradeMeta → 黑屏）
const VENDOR = path.join(ROOT, 'backend/static/supersplat-viewer26/mods/vendor-engine.js');
const ven = fs.readFileSync(VENDOR, 'utf8');
if (!/meta\.version >= 2/.test(ven)) fails.push('vendor SOG 版本判定回退（meta v3 会进 v1 升级器 → 黑屏）');
if (/if \(meta\.version !== 2\) \{/.test(ven)) fails.push('vendor 仍有 meta.version !== 2（v3 会被误升级）');

// 22) 2026-11-21 用户裁决：LOD 首像素即揭（细节闸门不得回退，否则海报盖住已渲染画面）
if (/numParam\('wbrevealmin', 800000\)/.test(m27)) {
  fails.push('m27 细节闸门回退（应默认 0：有像素即揭）');
}

// 23) 2026-11-21 非 LOD 加载期重播排队：m15 replay 不得在 count=0/首帧前直接丢弃
if (!/_pendingReplayOpts/.test(m15)) {
  fails.push('m15 缺少加载期重播排队（_pendingReplayOpts）：非 LOD 加载中点档位会没反应');
}

// 24) 2026-11-22 L1-L4 特效档案系统（m38 消费 / 图案覆盖 / 时长 / L4 后处理）
const IDX_HTML = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/index.html'), 'utf8');
if (!/m38-wb-effects\.js/.test(IDX_HTML)) fails.push('index 未加载 m38 特效档案消费层');
const m38src = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m38-wb-effects.js'), 'utf8');
if (!/\/api\/v1\/system\/effects\/profile/.test(m38src)) fails.push('m38 未拉取特效档案接口');
if (!/setPatternManifest/.test(m24)) fails.push('m24 缺少图案覆盖应用（setPatternManifest）');
if (!/setDurationPresets/.test(m24)) fails.push('m24 缺少时长档位覆盖（setDurationPresets）');
const m34src = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m34-wb-postfx.js'), 'utf8');
if (!/setL4:/.test(m34src)) fails.push('m34 缺少 L4 后处理覆盖（setL4）');
const effSrv = fs.readFileSync(path.join(ROOT, 'backend/app/services/effects_profile.py'), 'utf8');
if (!/async def resolve/.test(effSrv) || !/report_patterns/.test(effSrv)) fails.push('effects_profile 解析/图案上报缺失');

// 25) 2026-11-22 分层观感锚点（tone/colorMix/skelScale）必须真由档案驱动，且默认=现值
if (!/setTierStyle/.test(m38src)) fails.push('m38 未下发分层观感锚点（setTierStyle）');
if (!/__wbSkeleton\.setTierStyle/.test(m38src) || !/__wbOctreeFx\.setTierStyle/.test(m38src)) {
  fails.push('m38 未同时下发给 quad(m15) 与 LOD(m27)');
}
if (!/function setTierStyle\(/.test(m15) || !/_sty\('L2', 'tone'/.test(m15)) {
  fails.push('m15 未消费档案锚点（tone/colorMix 仍写死）');
}
if (!/function setTierStyle\(/.test(m27) || !/_sty\('L2', 'tone'/.test(m27)) {
  fails.push('m27 未消费档案锚点（tone/colorMix 仍写死）');
}
if (/DUST_COLOR_TINT \+ \(1 - DUST_COLOR_TINT\) \* (?:st\.)?toneP/.test(m15) ||
    /DUST_COLOR_TINT \+ \(L3_COLOR_TINT - DUST_COLOR_TINT\) \* \(p \/ L3_START_P\)/.test(m15)) {
  fails.push('m15 仍有绕过档案的硬编码 colorMix 公式');
}
if (/DUST_COLOR_TINT \+ \(L3_COLOR_TINT - DUST_COLOR_TINT\) \* \(f \/ L3_START_P\)/.test(m27)) {
  fails.push('m27 仍有绕过档案的硬编码 colorMix 公式');
}
const coreSrc = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-core.js'), 'utf8');
if (!/FILL_TONE_MIN = 0\.55/.test(coreSrc)) {
  warns.push('m14 FILL_TONE_MIN 变了：请同步 effects_profile 内置档案 L2.tone（默认=现值）');
}
if (!/"tone": 0\.55/.test(effSrv) || !/"skelScale": 0\.93/.test(effSrv)) {
  fails.push('内置档案锚点与运行时常量不一致（L2.tone 应 0.55 / L4.skelScale 应 0.93）');
}

// 26) 2026-11-22 SOG 大模型冷启动 + 世界网格自适应（三项防回退）
if (!/Promise\.all\(files\.map\(async \(file\)/.test(ven)) {
  fails.push('SOG zip 解压回退串行（198MB 大包冷启动会白白多等数秒）');
}
if (/sortScratch|quantileSorted/.test(m23)) {
  fails.push('m23 分位仍用全量排序（15M 点会让主线程独占 ~10s，海报计时器被饿死）');
}
if (!/__wbStrategiesQuantile/.test(m23)) fails.push('m23 两级直方图分位缺失（大模型冷启动回归风险）');
const m12src = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m12-entry.js'), 'utf8');
if (!/_wbGridWorldBox/.test(m12src)) fails.push('m12 世界网格未按当前姿态重算世界 AABB（拖动/旋转后网格会留在原地）');
if (!/foot \/ 160/.test(m12src)) fails.push('m12 世界网格未按场景足印自适应（大场景只覆盖一小块）');

// 27) 2026-11-22 LOD 清晰度：Iris Xe 预算 8M + 持续拖动回落（用户实锤「LOD 噪点」）
const m10src = fs.readFileSync(path.join(ROOT, 'backend/static/supersplat-viewer26/mods/m10-renderer.js'), 'utf8');
if (!/iris\|arc\/i\.test\(n\) \? 8 : 4/.test(m10src)) {
  fails.push('Intel Iris/Arc 的 LOD 预算上限未设为 8M（4M 时可见区仅 ~3.7M，碎叶场景明显颗粒）');
}
if (!/_camMoveSince/.test(m27) || !/g\.splatBudget = factory/.test(m27)) {
  fails.push('m27 缺少“持续拖动回落预算”逻辑（8M 档拖动会掉帧）');
}

console.log('=== viewer26 拾取链回归闸门 ===');
console.log(`m12 _cb=${m12Cb || '?'}  父页 VIEWER_VERSION=${viewerVer || '?'}`);
if (warns.length) { console.log('\n⚠️ 提醒：'); warns.forEach((w) => console.log(' - ' + w)); }
if (fails.length) { console.log(`\n❌ 回归 ${fails.length} 条：`); fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
console.log('\n✅ 通过：表面优先 + 法线 Vec3 + AABB 内容中心 + 版本戳一致');
