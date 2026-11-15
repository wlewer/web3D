/**
 * ★ 骨架显示规格与调参单一真源（2026-09-26 从 pointCloudSkeleton.ts 拆出）。
 *
 * 内含：真实色写入配方（liftColor）、第二层「微尘」规格（DUST_*）、点径调参（sizeCoef/
 * holdScale/minPx/maxPx/gain）、屏幕空间钳制着色器补丁、逐点样式属性（aPtSize/aPtShade）。
 * 面板实时调参经注册表广播到所有在册骨架 —— 禁止在别处再写第二份点径逻辑。
 */
import * as THREE from 'three';

const SKELETON_LIFT_DARK = 0.2;
const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
/**
 * ★ 真实色写入骨架缓冲（第二层「彩色颗粒填充」用；2026-09-24 七轮定稿的配方，勿凭感觉改）：
 * 实测 4aa7e495 雕像 PLY 真实亮度中位仅 0.21（深色铜像），上屏却白成一片——
 * renderer.outputColorSpace=SRGB 时顶点色被当作【线性工作空间】、输出时再转 sRGB，
 * 直接写 sRGB 观感值会被二次提亮（0.21 → sRGB(0.21)≈0.49，中灰翻倍）。
 * 五/六轮在错误管线上调提亮系数（0.38 线性 screen→0.55 二次）都必然偏白。
 * 正解：先轻微暗部提升（黑底可辨），再 sRGB→linear 线性化写入——屏幕显示≈真实色。
 * ★ 改系数必须用 verify-dust-quality.mjs 的 `彩%`/`sat` 指标对照。
 */
export const liftColor = (c: number): number => {
  const lifted = c + (1 - c) * (1 - c) * SKELETON_LIFT_DARK;
  return srgbToLinear(lifted);
};

export function attachStructureAttrs(geom: THREE.BufferGeometry, n: number): void {
  geom.setAttribute('aPtSize', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  geom.setAttribute('aPtShade', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
}

/**
 * ★ 屏幕空间点径上限（device px，2026-09-25 大场景马赛克三轮修复）：
 * 世界空间定标的点径（baseSize=密集盒对角线×0.0058）在近景会被 sizeAttenuation
 * 放大成几十 px 的大颗圆盘——大场景密集区局部点距 ≪ 场景定标点径时尤其严重
 * （互相重叠的马赛克大圆盘，用户实测截图）。钳制后近景 = 细小泼溅点（写实点云
 * 观感），远景不受影响（衰减后本就小于上限）。gl_PointSize 为 device px，
 * HiDPI 下 CSS 尺寸自动减半，无需读 DPR。
 */
/**
 * ★ 骨架点径可调参数（2026-09-25 伊娃马赛克定案 + 面板动态调参）：
 * 点径**绝不按模型统一设定**——一律由密集盒对角线现算（尺度不变），下列系数只是
 * 「设计常数」，可被面板/上层按当前模型微调（setSkeletonDotTuning 实时生效）。
 * - sizeCoef：定标系数，点径 = 密集盒对角线 × sizeCoef（=对角线的 1/172 ≈ 1.34×剪影体素格）
 * - holdScale：hold 剪影期点径倍率（稀疏剪影要连续覆盖才有轮廓感）
 * - maxPx / minPx：屏幕空间点径钳制（device px，上限防近景马赛克大圆盘、下限兜亚像素）
 * - gain：整模型点径增益（1 = 设计值；面板粗调用，不重定标即刻生效）
 */
export interface SkeletonDotTuning {
  sizeCoef: number;
  holdScale: number;
  maxPx: number;
  minPx: number;
  gain: number;
}
/**
 * ★★ 第二层「微尘」显示规格（2026-09-26 以**用户基准图标定**，不是凭感觉调）
 *
 * 标定方法：`scripts/verify-dust-quality.mjs --img=<基准图>` 与产出帧做**同口径像素量化**
 * （自适应背景阈值 → 覆盖率/均匀度/无色度/颗粒纹理度 grain）。实测（蝴蝶，同模型）：
 *   用户基准图：grain 0.346 · 均亮 63 · 覆盖率 35.5%
 *   改前产出  ：grain 0.209 · 均亮 138 · 覆盖率 45.4%   ← 亮 2.2×、糊 1.65×
 *   改后产出  ：见 verify-dust-quality 输出（应向基准靠拢）
 * 结论：微尘必须「**更细更暗**」——点径倍率 2.0 → 1.1（让暗隙显形 = 颗粒感来源），
 *       点不透明度 0.92 → 0.5（基准是暗尘而非白霜）。
 * ★ 这正是可回归的观感规格：改任何点径/亮度参数后，重跑 verify-dust-quality.mjs，
 *   三项指标必须仍落在基准附近（grain ≥0.3、均亮 50~100、覆盖率 30~50%）。
 */
/**
 * ★ 微尘不透明度（2026-09-27 修正：0.85 → 0.5 回归定稿规格）
 *   上面 64~67 行的定稿结论写的是「点不透明度 0.92 → 0.5（基准是暗尘而非白霜）」，
 *   但值一直停在 0.85 —— 比定稿亮 70%，实测表现就是用户反馈的
 *   「大片白色 / 太白了，体现不出效果」（基准图均亮 63，我们 110+）。
 */
export const DUST_OPACITY = 0.5;
/**
 * ★ 薄膜基色（2026-09-27 三次压暗 0x696c76 → 0x4a4d53，sRGB ×0.70）：
 *   密度上限 + 点径回 1.3px 落地后，双模型实测均亮收敛到 ~129（西红柿 139.9 /
 *   小猫 129.3）——离规格 [50,100] 还差最后一步，且瓶颈不再是堆叠而是基色本身
 *   （sRGB 105 的单点在 α0.5 下即 ~60，叠 2 层即 ~100+）。×0.70 后单点 ~45、
 *   薄膜均亮预期 ~90 入窗；蝴蝶基准（均亮 63）本就贴近下限，方向一致。
 *   ★ 可见性对账：1.3px 尘点 @ ~74 sRGB 对 ~13-20 背景 = 高对比，清晰可辨
 *   （当年的「看不见」是相机没修好时的亚像素+暗色叠加，机位正确后不成立）。
 *   改后必须重跑 verify-dust-quality.mjs 双模型复测。
 */
export const DUST_COLOR = 0x4a4d53;
/**
 * 薄膜色（线性空间）——顶点色缓冲的底座值。
 * ★ 必须线性化：材质 `color` 走 sRGB→linear 转换，而顶点色缓冲被 three.js 当作
 *   **已是线性** 直接使用；两者不一致会出现"薄膜与填充色亮度断层"。
 */
export const DUST_COLOR_LINEAR: readonly [number, number, number] = [
  srgbToLinear(((DUST_COLOR >> 16) & 0xff) / 255),
  srgbToLinear(((DUST_COLOR >> 8) & 0xff) / 255),
  srgbToLinear((DUST_COLOR & 0xff) / 255),
];

export const DEFAULT_SKELETON_DOT_TUNING: Readonly<SkeletonDotTuning> = {
  sizeCoef: 0.0045,
  holdScale: 1.1,
  // ★★ 屏幕空间点径域（2026-09-26 基准图标定的**关键**参数，改前务必先读）：
  //   基准颗粒是 1~2px 的**离散暗点**（覆盖率 36% / grain 0.346）；
  //   改前 20px 上限 + 0.75 点/像素 → 近景每像素被几十个 20px 圆盘叠加，
  //   覆盖率 92%、grain 0.05（"亮墙"）。此时**调不透明度没用**——alpha 叠加早已饱和，
  //   观感只由基色决定；调点径倍率也没用——投影尺寸被 maxPx 钉住。
  //   ⇒ 唯一有效手段是把点径域压回 1~2.5px：让相邻点之间露出暗隙 = 颗粒感的来源。
  maxPx: 2.5,
  // ★ minPx 2.0 → 1.3（2026-09-27 双模型回归定案）：2.0 是「相机没修好」时代的
  //   过度矫正——当时机位落在默认近景/边视带，剪影点全被压到下限。起点取景
  //   （means 盒）修好后机位正确，1.3px 尘点清晰可辨。2.0 的实测代价：
  //   ① 小猫 film grain 0.366 → 0.227、均亮 87.7 → 121.5（近景点被撑大糊成亮面，
  //   用户基准口径失守）；② 闭环 targetDotPx 想缩到 1.3px 被下限挡死 → 薄膜
  //   饱和亮面无法收敛（西红柿 grain 卡 0.05~0.16）。回到 OUTLINE_STD.filmMinPx。
  minPx: 1.3,
  gain: 1,
};
/** 运行期真源（模块级单例，所有骨架共享同一份） */
export const dotTuning: SkeletonDotTuning = { ...DEFAULT_SKELETON_DOT_TUNING };
/** 共享 uniform 对象：所有骨架材质引用同一份，改值即全局生效 */
export const structSharedUniforms = {
  uMaxPtPx: { value: dotTuning.maxPx },
  uMinPtPx: { value: dotTuning.minPx },
};

/**
 * ★ 骨架点径定标单一真源（尺度不变，2026-09-25 伊娃马赛克定案）：
 * 点径 = 密集盒对角线 × dotTuning.sizeCoef，与模型坐标系尺度无关——
 * 「模型充满屏幕」取景下投影恒 ≈ 屏高×sizeCoef（×hold 系数），换模型自动换值，
 * 不再有「西红柿正常 / 伊娃马赛克」这种同参数不同观感的差异。
 * 此前三处定标带 Math.max(0.01, …) 世界单位地板：小坐标系模型被巨幅抬升
 * （伊娃 diag=0.264 → 设计 0.00153 被抬到 0.01 = 6.5×，hold ×1.6 投影 65px
 * 被 maxPx 全员钳到 20px → 均匀大圆盘 = 马赛克瓷砖，轮廓全灭）；
 * 大场景（西红柿 diag=37）地板不生效故正常——这就是「同管线天差地别」的根因。
 * 世界单位地板只影响 diag<1.72 的模型本身违反尺度不变，已废除；
 * 亚像素风险由 minPx 屏幕空间下限兜底。
 */
export function calibrateSkeletonPointSize(diag: number): number {
  return Math.max(diag * dotTuning.sizeCoef, 1e-6);
}

export function getSkeletonDotTuning(): Readonly<SkeletonDotTuning> {
  return { ...dotTuning };
}

/**
 * ★ 动态调参（面板滑块 / 上层按模型自适应）：改完立即广播到所有在册骨架。
 * ★ 各模型默认值一致、生效值各异——「不能统一设定」的落地方式就是这里逐模型
 *   定标 + 允许在定标结果上叠加人工增益。
 */
export function setSkeletonDotTuning(patch: Partial<SkeletonDotTuning>): void {
  Object.assign(dotTuning, patch);
  if (dotTuning.maxPx < 1) dotTuning.maxPx = 1;
  if (dotTuning.minPx < 0.25) dotTuning.minPx = 0.25;
  if (dotTuning.gain <= 0) dotTuning.gain = 0.01;
  structSharedUniforms.uMaxPtPx.value = dotTuning.maxPx;
  structSharedUniforms.uMinPtPx.value = dotTuning.minPx;
  // ★ 可选方法用可选调用：refreshDotSize 在接口里是可选的（历史实现），直接调用会
  //   触发 TS「possibly undefined」（strict 模式下 6.0.3 报错，TS7 不报）
  liveDotRefreshers.forEach((sk) => sk.refreshDotSize?.());
}

/** 在册骨架：调参要立刻反映到屏幕上屏的点云（dispose 时必须注销，否则丢几百 MB 引用） */
export interface DotSizeRefreshable {
  refreshDotSize?: () => void;
}
const liveDotRefreshers = new Set<DotSizeRefreshable>();
/** 注册：骨架建构造末尾调用；调参即广播 */
export function registerDotRefresher(sk: DotSizeRefreshable): void {
  liveDotRefreshers.add(sk);
}
/** 注销：disposeNow 调用，防内存泄漏 */
export function unregisterDotRefresher(sk: DotSizeRefreshable): void {
  liveDotRefreshers.delete(sk);
}

/**
 * three points 顶点着色器原文（three 0.180.0 src/renderers/shaders/ShaderLib/points.glsl.js）:
 *   gl_PointSize = size;
 *   #ifdef USE_SIZEATTENUATION
 *     bool isPerspective = isPerspectiveMatrix( projectionMatrix );
 *     if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );
 *   #endif
 * ★★ 注入位置铁律（2026-09-26 巨盘回归定案）：屏幕空间点径钳制必须放在
 * `gl_PointSize *= ( scale / - mvPosition.z );` **之后**。骨架材质一律
 * sizeAttenuation:true ⇒ 衰减因子 scale/-z 近景可达 ~150×；若像 v3 那样在
 * `gl_PointSize = size;` 处先 clamp 下限，1.25px 的下限会被再乘 150 ⇒ 投影出
 * ~190px 的巨型圆盘（= 用户报的「跟之前差距这么大 / 面板参数不管用」——因为面板
 * 改 minPx 时画面按 150 倍同步放大，读数 3.9px 对上屏幕 190px 的错配）。
 * 放在衰减之后：上限拦近景马赛克大圆盘、下限兜亚像素，两者都是**最终投影尺寸**。
 */
const SIZE_ATTEN_LINE = 'if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );';
const PT_CLAMP_GLSL = 'gl_PointSize = clamp( gl_PointSize, uMinPtPx, uMaxPtPx );';

/**
 * 顶点着色器补丁：逐点 aPtSize（尺寸）/ aPtShade（明暗）+ 最终屏幕空间点径钳制。
 * 纯函数便于单测直接断言「钳制在衰减之后」这一铁律（不依赖 WebGL 上下文）。
 */
export function patchPointSizeShader(vertexShader: string): string {
  let vs = vertexShader
    .replace('#include <common>', '#include <common>\nuniform float uMinPtPx;\nuniform float uMaxPtPx;\nattribute float aPtSize;\nattribute float aPtShade;\nvarying float vPtShade;')
    .replace('gl_PointSize = size;', 'gl_PointSize = size * aPtSize;\n\tvPtShade = aPtShade;');
  if (vs.indexOf(SIZE_ATTEN_LINE) >= 0) {
    // 正常路径：衰减之后立刻钳制（此时 gl_PointSize 已是设备像素的最终值）
    vs = vs.replace(SIZE_ATTEN_LINE, `${SIZE_ATTEN_LINE}\n\t\t${PT_CLAMP_GLSL}`);
  } else {
    // 兜底：未编译 USE_SIZEATTENUATION 分支时，`gl_PointSize = size * aPtSize;` 即最终值，
    // 在 logdepthbuf_vertex（必存、位于 main 尾部）之前补一次钳制，语义一致。
    vs = vs.replace(
      '#include <logdepthbuf_vertex>',
      `${PT_CLAMP_GLSL}\n\t#include <logdepthbuf_vertex>`,
    );
  }
  return vs;
}

/** 注入逐点 size/shade：锚点经 three 0.180.0 points 模板核对（gl_PointSize = size; / color_fragment） */
export function patchStructureMaterial(mat: THREE.PointsMaterial): void {
  // ★ v4：钳制移到 sizeAttenuation 之后（v3 在此处会被引擎再乘一次近景衰减 ⇒ 巨盘）
  mat.customProgramCacheKey = () => 'wb-struct-silhouette-v4';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uMaxPtPx = structSharedUniforms.uMaxPtPx;
    sh.uniforms.uMinPtPx = structSharedUniforms.uMinPtPx;
    sh.vertexShader = patchPointSizeShader(sh.vertexShader);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPtShade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= vPtShade;');
  };
}

export const structSizeTmp = new THREE.Vector3();

export function writeStructAttr(geom: THREE.BufferGeometry, i: number, size: number, shade: number): void {
  (geom.getAttribute('aPtSize') as THREE.BufferAttribute).array[i] = size;
  (geom.getAttribute('aPtShade') as THREE.BufferAttribute).array[i] = shade;
}
