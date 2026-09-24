/**
 * 展厅数据面板「真 3D 融合」渲染层（设计原型 v1.2 → 生产移植）
 * ============================================================================
 * 目标：把面板从「DOM 卡片 + 每帧 project() 投影」升级为**世界坐标系里的真 3D 平面**，
 * 从而获得 DOM 路线物理上做不到的四项能力（原型已量化验收）：
 *   ① 被几何（立柱/墙体/商品）真实遮挡（depthTest）
 *   ② 真透视变形（世界坐标 mesh 进相机）
 *   ③ 背面剔除（FrontSide，等同真实海报）
 *   ④ 进画布截图 / 录屏 / 导出（在 WebGL 内渲染）
 *
 * 技术路线（融合方案 §11.2 选型结论：可靠 > 稳定 > 实用）：
 *   Canvas2D 自绘 → CanvasTexture → PlaneGeometry（three.js 原生，零新依赖）
 *   · 不引 ECharts：折线自绘（showroom 是公开页，控体积）
 *   · 不引 @pmndrs/uikit：本项目已有 6+ 处 CanvasTexture 同模式，零版本风险
 *
 * 关键渲染参数（与原型一致，勿擅改）：
 *   depthTest:true / depthWrite:false / renderOrder:998 / side:FrontSide
 *   —— 3DGS 点云不写深度 → 点云永不遮挡面板（物理边界，非缺陷）
 *
 * @date 2026-09-19
 */
import * as THREE from 'three';
import { ellipsis, roundRect, setLetterSpacing, wrapText } from './canvasTextKit';

export type PanelOrientation = 'surface' | 'billboard';
export type PanelComponent = 'kpi' | 'line' | 'table' | 'status' | 'image' | 'video' | 'sign';
export type PanelState = 'live' | 'demo' | 'stale';

export interface PanelSurfaceSpec {
  id: string;
  title?: string;
  component: PanelComponent;
  /** 世界宽度（米）；高度按设计分辨率比例推导。缺省 0.66m（≈24 寸屏） */
  worldW?: number;
  /** surface=法向固定（贴墙）；billboard=每帧面向相机（指标卡可读性优先） */
  orientation?: PanelOrientation;
  /** 世界锚点（墙面上的点） */
  anchor: THREE.Vector3;
  /** 墙面法向（surface 模式），缺省 +Z（锚点即墙面外法向一侧） */
  normal?: THREE.Vector3;
  /** ★ 展签正文（component='sign' 用；标题复用 title） */
  text?: string;
  /** 媒体地址（component='image'/'video' 时生效；站内相对路径或 https 直链，跨域需服务端允许 CORS） */
  mediaUrl?: string;
  /**
   * ★ 媒体预览（2026-09-22 改版）：true = 创建视频元素但**不自动播放**，只把首帧画上贴片
   *   （编辑器 WYSIWYG：看得见内容、不吃解码/播放性能）；不传/false（展厅）→ 真实加载并自动播放。
   *   历史：原「lazyMedia 不建元素只画占位」已废弃——用户实测编辑器永远看不到视频画面像 bug。
   */
  lazyMedia?: boolean;
  /**
   * ★ 视频声音模式（2026-09-22 用户定稿，随场景数据透传）：
   *   near（缺省）=默认静音、相机 ≤6m 小声出声（0.55）/>9m 关声（双阈值滞回）；
   *   muted=始终静音；always=播放期间始终出声（音量 0.8；浏览器要求观众先点过页面）。
   */
  audioMode?: 'muted' | 'near' | 'always';
  /** 关联商品实例 key（点击面板 → 定位关联商品） */
  instanceId?: string | null;
}

/** 渲染层消费的数据视图（由调用方从后端帧/断连状态折算，渲染层不碰网络） */
export interface PanelFrameView {
  state: PanelState;
  /** 右上角四态胶囊文案（实时 / 演示数据 / 数据已过期 mm:ss） */
  stateText: string;
  /** 指标行（首个为主指标，其余为副行）；value 已格式化（含单位） */
  values: Array<{ label: string; value: string }>;
  /** line 组件的历史序列（升序） */
  series?: number[];
  /** 参考带 [min, max]（line 组件绘制绿色区间） */
  band?: [number, number];
  /** 心跳：最近一次成功取数的时刻（ms，performance.now() 口径） */
  beatAt?: number;
  /** 该面板关联实例被选中时高亮描边（与展厅选中联动） */
  active?: boolean;
}

/** 各组件类型的设计分辨率（@2x 渲染保证 2m 距离可读） */
const DESIGN: Record<PanelComponent, { w: number; h: number }> = {
  kpi: { w: 528, h: 320 },
  line: { w: 512, h: 288 },
  status: { w: 288, h: 352 },
  table: { w: 480, h: 320 },
  image: { w: 480, h: 300 },
  video: { w: 512, h: 288 },   // 16:9（视频屏默认比例；高度仍可在检查器改）
  sign: { w: 480, h: 300 },    // 展签（与标注展签卡同比例的鎏金标牌）
};

/**
 * 组件设计宽高比（高 / 宽）——编辑器检查器据此显示「自动高度」并把 size.h 派生写回。
 * ★ 与 DESIGN 表同源：要改比例只改 DESIGN 一处。
 */
export function panelDesignAspect(component: PanelComponent): number {
  const d = DESIGN[component];
  return d.h / d.w;
}

/** LOD 档位（按相机距离选渲染分辨率；远处降档省纹理带宽与显存） */
const LOD_STEPS: Array<{ maxDist: number; scale: number }> = [
  { maxDist: 6, scale: 2 },
  { maxDist: 14, scale: 1.5 },
  { maxDist: Infinity, scale: 1 },
];

/** 离屏剔除距离缺省值（米）：可用 `setCullDistance` 按场景覆盖（0=不剔除） */
const MAX_VISIBLE_DISTANCE_M = 30;

const FS = (w: number | string, s: number) => `${w} ${s}px system-ui,"PingFang SC","Microsoft YaHei",sans-serif`;
const FM = (w: number | string, s: number) => `${w} ${s}px ui-monospace,Consolas,monospace`;

/**
 * ★ 外链媒体 → 同源代理（2026-09-22 用户定稿「百度外链播放也应该支持」）：
 *   3D 贴图管线（canvas→WebGL）要求媒体同源/CORS 干净，而绝大多数图床/视频 CDN 不回
 *   Access-Control-Allow-Origin → 图片 onerror、视频黑屏。外链一律经后端
 *   `/scenes/media-proxy` 同源流式转发（Range 透传支持视频拖进度），跨域从机制上消失。
 *   站内相对路径/同源地址原样返回（零开销）。
 */
export function proxiedMediaUrl(url: string): string {
  if (!url) return url;
  try {
    const u = new URL(url, window.location.href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    if (u.origin === window.location.origin) return url;
    return `/api/v1/scenes/media-proxy?url=${encodeURIComponent(u.href)}`;
  } catch { return url; }
}

interface PanelEntry {
  spec: Required<Pick<PanelSurfaceSpec, 'id' | 'component' | 'worldW' | 'orientation'>> & PanelSurfaceSpec;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  mat: THREE.MeshBasicMaterial;
  mesh: THREE.Mesh;
  view: PanelFrameView | null;
  scale: number;
  baseH: number;
  designW: number;
  designH: number;
  /** ★ 融合②：地面软影贴片（原型 §6.2「站不住是融合观感第一杀手」） */
  shadow?: THREE.Mesh;
  /** 图片组件的异步加载状态（component='image' 时存在） */
  media?: { url: string; img: HTMLImageElement | null; error: boolean };
  /** 视频组件（component='video'）：muted 循环播放，每帧把当前帧画上画布；near=近场开声滞回态 */
  video?: { url: string; el: HTMLVideoElement; ready: boolean; error: boolean; near?: boolean };
}

/** ★ 融合②：软影地面高度**按房间标定**（setFloorY）——3DGS 房间地板不一定在 y=0（实测茶馆≈-3m） */

/**
 * 软影纹理（径向渐变 2:1，全渲染器共享一张）。
 * ★ 2026-09-21 导出：标注展签（noteSignRenderer）的立柱落地影共用同一张——
 *   同一空间里的两种「站得住」贴片必须同配方，否则一眼看出两套软影。
 */
let shadowTexture: THREE.CanvasTexture | null = null;
export function getShadowTexture(): THREE.CanvasTexture {
  if (shadowTexture) return shadowTexture;
  const o = document.createElement('canvas');
  o.width = 256;
  o.height = 128;
  const c = o.getContext('2d')!;
  const g = c.createRadialGradient(128, 64, 8, 128, 64, 120);
  g.addColorStop(0, 'rgba(6,10,20,.55)');
  g.addColorStop(0.55, 'rgba(6,10,20,.28)');
  g.addColorStop(1, 'rgba(6,10,20,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 256, 128);
  shadowTexture = new THREE.CanvasTexture(o);
  return shadowTexture;
}

export class PanelSurfaceRenderer {
  private scene: THREE.Scene;
  private maxAniso: number;
  private entries = new Map<string, PanelEntry>();
  private disposed = false;
  /** ★ 软影地面标高：按房间内容包围盒最低点标定（宿主经 setFloorY 注入；缺省 0） */
  private floorY = 0;
  /** 看板距离剔除阈值（米）；setCullDistance 可按场景覆盖 */
  private cullM: number = MAX_VISIBLE_DISTANCE_M;
  /** ★ 全局音量（0~1）与全局静音（2026-09-23 用户定稿：前台右上角音量控制） */
  private masterVolume = 1;
  private masterMuted = false;

  constructor(opts: { scene: THREE.Scene; renderer?: THREE.WebGLRenderer | null }) {
    this.scene = opts.scene;
    this.maxAniso = opts.renderer?.capabilities.getMaxAnisotropy() ?? 8;
  }

  /** ★ 软影地面标定：3DGS 房间地板不一定在 y=0（实测茶馆≈-3m），宿主在场景构建后注入 */
  setFloorY(y: number): void {
    this.floorY = Number.isFinite(y) ? y : 0;
  }

  /**
   * ★ 看板距离剔除阈值（米，2026-09-22 用户定稿「可以设定参数，随意改动」）：
   *   相机距看板超过该值即隐藏（性能护栏）；0/负数 = 不剔除。域 [1, 500]，非法回退缺省 30。
   *   海报/视频不受剔除（物理内容）——该参数只管看板族。
   */
  setCullDistance(m: number): void {
    const v = Number(m);
    if (!Number.isFinite(v) || v <= 0) { this.cullM = Infinity; return; }
    this.cullM = Math.min(500, Math.max(1, v));
  }

  /**
   * ★ 全局音量/静音（2026-09-23 用户定稿「前台音量按键」）：
   *   乘在每块视频屏的基础音量上（近场 0.55 / 始终 0.8）；静音优先于一切模式。
   *   下一帧 update() 自动应用（逐帧读取，无需逐条遍历）。
   */
  setAudio(muted: boolean, volume: number): void {
    this.masterMuted = !!muted;
    const v = Number(volume);
    this.masterVolume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  }

  /** 面板数量（护栏读数用） */
  get count(): number {
    return this.entries.size;
  }

  /** 当前挂载的场景根：调用方（编辑器 hook）据此检测「场景已重建」并自愈 */
  get mountedScene(): THREE.Scene {
    return this.scene;
  }

  /** 纹理预算估算（MB）：各面板 canvas 面积 × 4B */
  get textureBudgetMB(): number {
    let bytes = 0;
    this.entries.forEach((e) => { bytes += e.canvas.width * e.canvas.height * 4; });
    return bytes / 1048576;
  }

  addPanel(spec: PanelSurfaceSpec): void {
    if (this.disposed || this.entries.has(spec.id)) return;
    const design = DESIGN[spec.component] ?? DESIGN.kpi;
    const canvas = document.createElement('canvas');
    const scale = 2;
    canvas.width = design.w * scale;
    canvas.height = design.h * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAniso;
    // ★ 媒体面板（image/video）不透明化（2026-09-22 用户实测「海报穿墙」）：
    //   高斯泼溅（SparkRenderer）depthWrite:false 不写深度 → 透明贴片永远盖在 splat 上面＝穿墙。
    //   海报/视频是全出血矩形物理内容 → 走不透明队列（最先渲染+写深度）：墙 splat 会正确遮住它、
    //   它身后的 splat 被深度裁剪 —— 双向遮挡物理正确，零新伪影。
    //   看板族保持透明（圆角/半透明边框需要 alpha，穿墙问题另案处理）。
    const opaque = spec.component === 'image' || spec.component === 'video';
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: !opaque,
      depthTest: true,
      depthWrite: opaque,     // 不透明面板写深度 = 参与遮挡
      side: THREE.FrontSide,  // 背面剔除：等同真实海报
    });
    // ★ 尺寸域 [0.05,1000]m（2026-09-22 放开：大外景需要大屏）；茶馆 ±0.5m 微缩仍由缺省尺寸适配
    const worldW = clampNum(spec.worldW ?? 0.66, 0.05, 1000);
    const baseH = worldW * design.h / design.w;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldW, baseH), mat);
    mesh.renderOrder = 998;
    mesh.position.copy(spec.anchor);
    // surface：法向固定（按墙面法向摆正）；billboard：每帧面向相机
    const entry: PanelEntry = {
      spec: { ...spec, worldW, orientation: spec.orientation ?? 'surface' },
      canvas, ctx, texture, mat, mesh, view: null, scale, baseH,
      designW: design.w, designH: design.h,
    };
    if (entry.spec.orientation === 'surface') {
      const n = (spec.normal ?? new THREE.Vector3(0, 0, 1)).clone().normalize();
      mesh.lookAt(mesh.position.clone().add(n));
    }
    this.scene.add(mesh);
    // ★ 融合②：地面软影——面板「站」在空间里而不是悬浮贴图（原型 §6.2，观感第一要素）
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(worldW * 1.35, worldW * 0.68),
      new THREE.MeshBasicMaterial({ map: getShadowTexture(), transparent: true, opacity: 0.26, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(spec.anchor.x, this.floorY + 0.005, spec.anchor.z);
    shadow.renderOrder = 997;   // 面板(998)之下、场景之上
    this.scene.add(shadow);
    entry.shadow = shadow;
    this.entries.set(spec.id, entry);
    // ★ 图片组件：异步加载（跨域自动带 CORS —— 否则 canvas 被污染，WebGL 上传直接失败报安全错误）
    if (spec.component === 'image' && spec.mediaUrl) {
      const media = { url: spec.mediaUrl, img: null as HTMLImageElement | null, error: false };
      entry.media = media;
      const img = new Image();
      try {
        const u = new URL(spec.mediaUrl, window.location.href);
        if (u.origin !== window.location.origin) img.crossOrigin = 'anonymous';
      } catch { /* 非法 URL 交给 onerror 兜底 */ }
      img.onload = () => {
        if (this.entries.get(spec.id) !== entry) return;   // 已移除/替换 → 丢弃在途结果（防重绘已释放贴片）
        media.img = img;
        // ★ 先上屏再适配（2026-09-22 加固）：此前适配逻辑抛任何异常都会跳过 redraw，
        //   贴片永远停在「图片加载中…」占位（用户实测卡死）。现在原图就绪立即上屏，
        //   比例/透明识别全部后置 try/catch——适配失败最多退化为设计比例，绝不吞画面。
        this.redraw(entry);
        try {
          // ★ 原图比例（2026-09-22 用户定稿「海报必须原图尺寸，别被裁减」）：
          //   按 naturalWidth/naturalHeight 重建贴片几何 —— 宽度保持作者设定值，高度自适应，
          //   cover 退化为精确贴合（不再裁切任何像素）。
          this.fitImageAspect(entry, img.naturalWidth, img.naturalHeight);
          this.redraw(entry);
          // ★ 透明图自动识别（2026-09-22「logo 透明背景黑屏」）：透明 PNG 在不透明材质下
          //   alpha 被忽略 → 透明区渲染成黑色。抽样 canvas alpha：有显著透明区 → 切透明材质；
          //   纯不透明图保持防穿墙。
          this.detectImageAlpha(entry);
        } catch (err) {
          console.warn('[PanelSurface] 图片适配失败（已按原图上屏）:', err);
          this.redraw(entry);
        }
      };
      img.onerror = () => {
        if (this.entries.get(spec.id) !== entry) return;
        media.error = true;
        this.redraw(entry);
      };
      img.src = proxiedMediaUrl(spec.mediaUrl);
    }
    // ★ 视频组件（2026-09-21）：muted 循环播放；编辑器传 lazyMedia → 建元素但只预览首帧（WYSIWYG）
    if (spec.component === 'video' && spec.mediaUrl) {
      this.attachVideo(entry, proxiedMediaUrl(spec.mediaUrl), !spec.lazyMedia);
    }
  }

  /**
   * ★ 原图比例适配（2026-09-22）：按图片 natural 尺寸重建贴片几何。
   *   宽度 = 作者设定的 worldW（不变），高度 = worldW / (w/h)；比例钳到 [0.25, 4]
   *   防极端长图/全景图把贴片炸成纸条或巨幕。地面软影随高度等比缩放。
   *   只对 image 组件调用（视频仍 cover——片源比例由播放器决定，不跟随）。
   */
  private fitImageAspect(e: PanelEntry, nw: number, nh: number): void {
    if (e.spec.component !== 'image' || !nw || !nh) return;
    const ratio = Math.min(4, Math.max(0.25, nw / nh));
    // 宽度从条目派生（addPanel 里的钳制值），不用 spec.worldW 原始值——它可能缺省/越域
    // ★ 先用旧 designH 反推宽度，再改 designH（顺序不能反，否则宽度算错）
    const worldW = (e.baseH * e.designW) / e.designH;
    // ★ 画布也要跟随原图比例（2026-09-22 补刀）：只改几何不改画布，cover 仍把竖图裁进横画布
    //   →「上面的字被切掉」。designW 为宽度预算不变、designH = designW / ratio；
    //   setScale 的 LOD 重建读的就是条目字段，档位切换后依旧保持原图比例。
    const newDesignH = Math.max(64, Math.round(e.designW / ratio));
    if (newDesignH !== e.designH) {
      e.designH = newDesignH;
      e.canvas.height = Math.round(newDesignH * e.scale);
      e.texture.needsUpdate = true;
    }
    const newH = worldW / ratio;
    if (Math.abs(newH - e.baseH) < 1e-4) return;   // 比例本就一致：零开销
    const oldH = e.baseH;
    e.baseH = newH;
    e.mesh.geometry.dispose();
    e.mesh.geometry = new THREE.PlaneGeometry(worldW, newH);
    if (e.shadow) e.shadow.scale.set(1, newH / oldH, 1);
  }

  /**
   * ★ 图片透明区检测（2026-09-22）：抽样 canvas alpha 通道（每 97 像素采 1 个，≈1% 开销），
   *   显著透明区（>2%）→ 切透明材质 + 关深度写（logo 抠图正确，但失去防穿墙——logo 类小贴片可接受）；
   *   纯不透明图 → 维持不透明材质（防穿墙有效）。
   */
  private detectImageAlpha(e: PanelEntry): void {
    if (e.spec.component !== 'image') return;
    try {
      const { width, height } = e.canvas;
      const data = e.ctx.getImageData(0, 0, width, height).data;
      let transparent = 0;
      let total = 0;
      for (let i = 3; i < data.length; i += 4 * 97) {
        total += 1;
        if (data[i] < 250) transparent += 1;
      }
      const hasAlpha = total > 0 && transparent / total > 0.02;
      if (e.mat.transparent !== hasAlpha) {
        e.mat.transparent = hasAlpha;
        e.mat.depthWrite = !hasAlpha;
        e.mat.needsUpdate = true;
        this.redraw(e);
      }
    } catch { /* getImageData 受污染等异常：维持当前材质 */ }
  }

  /**
   * 建视频元素并挂到条目：muted+loop+playsInline（匿名展厅免交互自动播放的唯一合法组合）。
   * ★ autoplay=false（编辑器预览）：加载到首帧后**微 seek**（0.05s，避开部分编码的纯黑首帧）
   *   画上贴片即止——不 play、不逐帧重绘，WYSIWYG 且零播放开销。
   */
  private attachVideo(e: PanelEntry, url: string, autoplay: boolean): void {
    const el = document.createElement('video');
    el.muted = true;
    el.loop = autoplay;   // 预览模式循环无意义
    el.playsInline = true;
    el.preload = 'auto';
    try {
      const u = new URL(url, window.location.href);
      if (u.origin !== window.location.origin) el.crossOrigin = 'anonymous';
    } catch { /* 非法 URL 交给 onerror 兜底 */ }
    e.video = { url, el, ready: false, error: false };
    el.addEventListener('loadeddata', () => {
      if (this.entries.get(e.spec.id) !== e) return;   // 已移除/替换 → 丢弃
      e.video!.ready = true;
      if (!autoplay) {
        // ★ 预览：微 seek 出真实首帧再上屏（loadeddata 的第 0 帧常为黑帧）
        try {
          el.addEventListener('seeked', () => {
            if (this.entries.get(e.spec.id) === e) this.redraw(e);
          }, { once: true });
          el.currentTime = 0.05;
        } catch { /* 某些流不支持 seek：直接画第 0 帧 */ }
        this.redraw(e);
        return;
      }
      this.redraw(e);
      void el.play().catch(() => { /* 自动播放被策略拦：首帧已就绪，相机靠近 update() 会再尝试 */ });
    });
    el.addEventListener('error', () => {
      if (this.entries.get(e.spec.id) !== e) return;
      e.video!.error = true;
      this.redraw(e);
    });
    el.src = url;
  }

  /** 释放视频元素（removePanel / dispose 共用） */
  private detachVideo(e: PanelEntry): void {
    if (!e.video) return;
    try {
      e.video.el.pause();
      e.video.el.removeAttribute('src');
      e.video.el.load();
    } catch { /* 已释放的元素再释放无害 */ }
    e.video = undefined;
  }

  /**
   * ★ 取面板的**真实网格对象**（S3.9）：编辑器把 TransformControls 直接挂到它上面，
   * 与「商品实例挂真实对象」完全同构 —— 拖拽时手柄与面板零延迟同步，
   * 不再依赖「代理对象 + React 回灌」这一层间接（用户实测：面板拖拽逻辑未体现/带动空间）。
   * 未挂载 → null（调用方回退代理，行为零回归）。
   */
  getPanelObject(id: string): THREE.Object3D | null {
    return this.entries.get(id)?.mesh ?? null;
  }

  /** 更新数据视图并重绘（成功取数 / 断连走字 / 演示态 均走这里） */
  updateFrame(id: string, view: PanelFrameView): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.view = view;
    this.redraw(e);
  }

  setOrientation(id: string, orientation: PanelOrientation): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.spec.orientation = orientation;
    if (orientation === 'surface') {
      const n = (e.spec.normal ?? new THREE.Vector3(0, 0, 1)).clone().normalize();
      e.mesh.lookAt(e.mesh.position.clone().add(n));
    }
  }

  /** 改世界宽度（米）：重建贴片几何（编辑器/发布端调尺寸时用） */
  setWorldWidth(id: string, worldW: number): void {
    const e = this.entries.get(id);
    if (!e) return;
    const w = clampNum(worldW, 0.05, 1000);
    const h = w * e.designH / e.designW;
    const grow = w / Math.max(0.05, e.spec.worldW);
    e.spec.worldW = w;
    e.mesh.geometry.dispose();
    e.mesh.geometry = new THREE.PlaneGeometry(w, h);
    e.baseH = h;
    if (e.shadow) e.shadow.scale.multiplyScalar(grow);   // ★ 软影随面板等比缩放
    this.redraw(e);
  }

  /** 每帧调用：billboard 朝向 + LOD 档位 + 离屏剔除 + 视频播停/上屏 */
  update(camera: THREE.Camera): void {
    if (this.disposed) return;
    this.entries.forEach((e) => {
      const dist = camera.position.distanceTo(e.mesh.position);
      // ★ 媒体面板（海报/视频）不受距离剔除（2026-09-22 用户反馈「拉远了海报会消失」）：
      //   它们是房间里的物理内容（墙上贴的海报/装的屏），镜头还没出模型就在 30m 处凭空消失
      //   像 bug。看板族保留 30m 剔除（纯数据卡片，远处隐藏是合理的性能护栏）。
      const alwaysVisible = e.spec.component === 'image' || e.spec.component === 'video';
      e.mesh.visible = alwaysVisible || dist <= this.cullM;
      if (e.shadow) e.shadow.visible = e.mesh.visible;   // ★ 软影随面板同隐同现
      // ★ 视频：离屏即暂停（不解码不耗电），回屏续播（muted 免交互）
      if (e.video?.el) {
        if (!e.mesh.visible) {
          if (!e.video.el.paused) e.video.el.pause();
        } else {
          if (e.video.ready && e.video.el.paused) void e.video.el.play().catch(() => { /* 策略拦截：下次可见再试 */ });
          if (e.video.ready && !e.video.el.paused) this.redraw(e);   // 当前帧上画布 → 贴片
        }
        // ★ 声音模式（2026-09-22 用户定稿，三档）+ 全局音量（09-23）：默认静音合规自动播放；
        //   near=近场自动（≤6m 小声 0.55 / >9m 关声，双阈值滞回防临界抖动）；
        //   muted=始终静音；always=播放期间始终出声（0.8）。全局静音优先于一切模式；
        //   全局音量乘在基础音量上。浏览器策略：页面有过任意点击后解除静音才生效。
        if (e.video.ready) {
          const el = e.video.el;
          const mode = e.spec.audioMode ?? 'near';
          let wantSound = false;
          if (mode === 'always') {
            wantSound = true;
          } else if (mode === 'near') {
            const near = e.video.near ?? false;
            const wantNear = near ? dist <= 9 : dist <= 6;   // 滞回：进 6 开 / 退 9 关
            if (wantNear !== near) e.video.near = wantNear;
            wantSound = wantNear;
          }
          // ★ 合规兜底（2026-09-23）：浏览器禁止无用户交互时解除静音——若直接 unmute，
          //   Chrome 会把视频**暂停**（不是静音），画面定格像卡死。故无交互时保持静音播放，
          //   观众点过页面（hasBeenActive）后下一帧自动出声。不支持该 API 的环境按允许处理。
          const canUnmute = (navigator as { userActivation?: { hasBeenActive?: boolean } })
            .userActivation?.hasBeenActive !== false;
          const shouldSound = wantSound && !this.masterMuted && canUnmute;
          if (el.muted === shouldSound) {   // muted=true 表示不出声，故与 shouldSound 相反才需写
            try { el.muted = !shouldSound; } catch { /* 部分浏览器拒解除静音：维持静音播放 */ }
          }
          if (!el.muted) {
            const base = mode === 'always' ? 0.8 : 0.55;
            const targetVol = Number((base * this.masterVolume).toFixed(3));
            if (Math.abs(el.volume - targetVol) > 1e-3) {
              try { el.volume = targetVol; } catch { /* ignore */ }
            }
          }
        }
      }
      if (!e.mesh.visible) return;
      if (e.spec.orientation === 'billboard') e.mesh.quaternion.copy(camera.quaternion);
      const target = pickScale(dist, e.scale);
      if (target !== e.scale) this.setScale(e, target);
    });
  }

  /** 仅改锚点位置（零纹理开销）：编辑器拖动实例时高频调用；尺寸/组件/标题等结构变化请走 remove+add */
  setAnchor(id: string, anchor: THREE.Vector3): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.mesh.position.copy(anchor);
    // ★ 融合②：软影跟随锚点水平位置；离地越高影越淡（原型同语义）
    if (e.shadow) {
      e.shadow.position.set(anchor.x, this.floorY + 0.005, anchor.z);
      const h = Math.max(0, anchor.y - this.floorY);
      (e.shadow.material as THREE.MeshBasicMaterial).opacity = 0.26 * Math.max(0.35, 1 - h / 2.5);
    }
  }

  /** raycast 拾取面板（点击「定位关联商品」用；返回最近命中的面板 id 与其关联实例） */
  pick(raycaster: THREE.Raycaster): { id: string; instanceId?: string | null } | null {
    let best: { id: string; instanceId?: string | null; dist: number } | null = null;
    this.entries.forEach((e) => {
      if (!e.mesh.visible) return;
      const hits = raycaster.intersectObject(e.mesh, false);
      if (!hits.length) return;
      const dist = hits[0].distance;
      if (!best || dist < best.dist) best = { id: e.spec.id, instanceId: e.spec.instanceId, dist };
    });
    return best ? { id: (best as { id: string }).id, instanceId: (best as { instanceId?: string | null }).instanceId } : null;
  }

  dispose(): void {
    this.disposed = true;
    this.entries.forEach((e) => {
      this.detachVideo(e);
      this.scene.remove(e.mesh);
      e.mesh.geometry.dispose();
      e.texture.dispose();
      e.mat.dispose();
      if (e.shadow) {
        this.scene.remove(e.shadow);
        e.shadow.geometry.dispose();
        (e.shadow.material as THREE.MeshBasicMaterial).dispose();
      }
    });
    this.entries.clear();
  }

  /** 移除单个面板（面板被删除/取消绑定时） */
  removePanel(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.detachVideo(e);
    this.scene.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.texture.dispose();
    e.mat.dispose();
    if (e.shadow) {
      this.scene.remove(e.shadow);
      e.shadow.geometry.dispose();
      (e.shadow.material as THREE.MeshBasicMaterial).dispose();
    }
    this.entries.delete(id);
  }

  // ── 内部：档位切换（重建 canvas/texture，绘制坐标不变）────────────────────
  private setScale(e: PanelEntry, scale: number): void {
    e.scale = scale;
    e.canvas.width = Math.round(e.designW * scale);
    e.canvas.height = Math.round(e.designH * scale);
    e.texture.dispose();
    const tex = new THREE.CanvasTexture(e.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAniso;
    e.texture = tex;
    e.mat.map = tex;
    e.mat.needsUpdate = true;
    this.redraw(e);
  }

  private redraw(e: PanelEntry): void {
    const c = e.ctx;
    c.setTransform(e.scale, 0, 0, e.scale, 0, 0);
    c.clearRect(0, 0, e.designW, e.designH);
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    // ★ 海报/视频屏（2026-09-21 用户定稿）：无边框**全出血**——挂海报、贴视频不要仪表盘边框，
    //   也不做环境光染色（染色的前提是「发光屏」，海报/视频是内容本身）。
    if (e.spec.component === 'image' || e.spec.component === 'video') {
      drawBareMedia(c, e);
      e.texture.needsUpdate = true;
      return;
    }
    // ★ 展签（2026-09-21）：空间独立内容牌——鎏金标牌视觉（标题 + 正文，不取数）
    if (e.spec.component === 'sign') {
      drawSignPanel(c, e);
      e.texture.needsUpdate = true;
      return;
    }
    drawFrame(c, e.designW, e.designH, e.view);
    drawTitle(c, e.designW, e.view, e.spec.title);
    switch (e.spec.component) {
      case 'line': drawLineBody(c, e.designW, e.designH, e.view); break;
      case 'status': drawStatusBody(c, e.designW, e.designH, e.view); break;
      case 'table': drawTableBody(c, e.designW, e.designH, e.view); break;
      default: drawKpiBody(c, e.designW, e.designH, e.view); break;
    }
    // ★ 融合①：环境光一致性染色（原型 applyEnvTint 同配方）——面板是「发光屏」，
    //   但轻微受环境色影响才不「发飘」：顶部冷蓝渐亮 + 底部压暗，强度克制。
    const tint = c.createLinearGradient(0, 0, 0, e.designH);
    tint.addColorStop(0, 'rgba(159,196,255,.075)');
    tint.addColorStop(1, 'rgba(10,16,32,.14)');
    c.fillStyle = tint;
    c.fillRect(0, 0, e.designW, e.designH);
    e.texture.needsUpdate = true;
  }
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 档位选择（带滞后）：降档阈值放宽 25%、升档阈值不变
 * —— 避免相机停在临界距离时反复重建 canvas/纹理（质量审查 P1）
 */
function pickScale(dist: number, current: number): number {
  for (const s of LOD_STEPS) {
    const th = s.maxDist * (s.scale < current ? 1.25 : 1);
    if (dist <= th) return s.scale;
  }
  return LOD_STEPS[LOD_STEPS.length - 1].scale;
}

/** 四态配色：live 青 / demo 橙 / stale 灰（越限橙红由调用方在 values 里体现数值即可） */
function stateColor(state: PanelState): { stroke: string; corner: string; fg: string; bd: string } {
  if (state === 'stale') {
    return { stroke: 'rgba(139,152,184,.5)', corner: 'rgba(139,152,184,.85)', fg: '#9aa6c2', bd: 'rgba(139,152,184,.55)' };
  }
  if (state === 'demo') {
    return { stroke: 'rgba(56,208,255,.55)', corner: 'rgba(56,208,255,.95)', fg: '#ffd08a', bd: 'rgba(255,182,72,.7)' };
  }
  return { stroke: 'rgba(56,208,255,.55)', corner: 'rgba(56,208,255,.95)', fg: '#8ff0c4', bd: 'rgba(61,220,151,.6)' };
}

/** 卡片底 + 描边 + 四角角标 + 环境光叠加（与原型同款视觉语言） */
function drawFrame(c: CanvasRenderingContext2D, W: number, H: number, view: PanelFrameView | null): void {
  const col = stateColor(view?.state ?? 'live');
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(11,19,35,.96)');
  g.addColorStop(1, 'rgba(8,13,24,.92)');
  c.fillStyle = g;
  roundRect(c, 6, 6, W - 12, H - 12, 16);
  c.fill();
  c.strokeStyle = view?.active ? 'rgba(56,208,255,.95)' : col.stroke;
  c.lineWidth = view?.active ? 3.5 : 2;
  roundRect(c, 6, 6, W - 12, H - 12, 16);
  c.stroke();
  c.strokeStyle = col.corner;
  c.lineWidth = 4;
  const L = 30, X0 = 6, Y0 = 6, X1 = W - 6, Y1 = H - 6;
  [[X0, Y0, 1, 1], [X1, Y0, -1, 1], [X0, Y1, 1, -1], [X1, Y1, -1, -1]].forEach(([x, y, sx, sy]) => {
    c.beginPath(); c.moveTo(x + sx * L, y); c.lineTo(x, y); c.lineTo(x, y + sy * L); c.stroke();
  });
  // 环境光一致性（顶部冷蓝渐亮 + 底部压暗）
  const env = c.createLinearGradient(0, 0, 0, H);
  env.addColorStop(0, 'rgba(159,196,255,.075)');
  env.addColorStop(.45, 'rgba(0,0,0,0)');
  env.addColorStop(1, 'rgba(10,16,32,.14)');
  c.fillStyle = env;
  roundRect(c, 6, 6, W - 12, H - 12, 16);
  c.fill();
}

/** 标题行：状态点 + 标题 ‖ 心跳 + 四态胶囊 */
function drawTitle(c: CanvasRenderingContext2D, W: number, view: PanelFrameView | null, title?: string): void {
  const state = view?.state ?? 'live';
  const col = stateColor(state);
  c.fillStyle = state === 'stale' ? '#6b7688' : state === 'demo' ? '#ffb648' : '#3ddc97';
  c.beginPath(); c.arc(24, 33, 5, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#e8eefc';
  c.font = FS(600, 22);
  c.fillText(title || '数据面板', 38, 41);
  const text = view?.stateText || '实时';
  c.font = FS(600, 13);
  const capW = c.measureText(text).width + 20;
  c.strokeStyle = col.bd;
  c.lineWidth = 1;
  roundRect(c, W - 18 - capW, 18, capW, 24, 12);
  c.stroke();
  c.fillStyle = col.fg;
  c.fillText(text, W - 18 - capW + 10, 35);
  if (view?.beatAt) {
    const a = Math.max(.25, Math.min(1, 1 - (performance.now() - view.beatAt) / 900));
    c.fillStyle = state === 'stale' ? `rgba(107,118,136,${a})` : `rgba(61,220,151,${a})`;
    c.beginPath(); c.arc(W - 26 - capW, 30, 4, 0, Math.PI * 2); c.fill();
  }
}

/** kpi：三大卡（等宽等高、单位右下固定、32px 读数档） */
function drawKpiBody(c: CanvasRenderingContext2D, W: number, H: number, view: PanelFrameView | null): void {
  const vals = view?.values ?? [];
  while (vals.length < 3) vals.push({ label: '—', value: '—' });
  const gap = 8, pad = 16;
  const cw = (W - pad * 2 - gap * 2) / 3;
  vals.slice(0, 3).forEach((v, i) => {
    const x = pad + i * (cw + gap), y = 56, h = 88;
    c.fillStyle = 'rgba(56,208,255,.07)';
    roundRect(c, x, y, cw, h, 10); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.10)'; c.lineWidth = 1; c.stroke();
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText(v.label, x + 12, y + 22);
    const m = /^(-?[\d.]+)\s*(.*)$/.exec(v.value.trim());
    const num = m ? m[1] : v.value;
    const unit = m ? m[2] : '';
    c.fillStyle = '#dff6ff'; c.font = FM(700, 32);
    c.fillText(num, x + 12, y + 66);
    if (unit) {
      c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
      c.textAlign = 'right';
      c.fillText(unit, x + cw - 12, y + 66);
      c.textAlign = 'left';
    }
  });
  // 底部读数
  c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
  c.fillText(vals.length > 3 ? `+${vals.length - 3} 项见列表` : '世界坐标锚定 · 真 3D 贴片', pad, H - 20);
}

/** line：大数 + 自绘折线（含 min/max 参考带）；不引 ECharts 控体积 */
function drawLineBody(c: CanvasRenderingContext2D, W: number, H: number, view: PanelFrameView | null): void {
  const main = view?.values[0] ?? { label: '—', value: '—' };
  const series = view?.series ?? [];
  c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
  c.fillText(main.label, 20, 74);
  c.fillStyle = '#dff6ff'; c.font = FM(700, 32);
  c.fillText(main.value, 20, 108);
  const px = 20, py = 126, pw = W - 40, ph = H - 126 - 26;
  c.fillStyle = 'rgba(255,255,255,.04)';
  roundRect(c, px, py, pw, ph, 8); c.fill();
  if (series.length >= 2) {
    const lo = Math.min(...series), hi = Math.max(...series);
    const span = hi - lo || 1;
    const X = (i: number) => px + (i / (series.length - 1)) * pw;
    const Y = (v: number) => py + ph - ((v - lo) / span) * (ph - 10) - 5;
    if (view?.band) {
      const [blo, bhi] = view.band;
      const y1 = py + ph - ((bhi - lo) / span) * (ph - 10) - 5;
      const y2 = py + ph - ((blo - lo) / span) * (ph - 10) - 5;
      c.fillStyle = 'rgba(61,220,151,.08)';
      c.fillRect(px, Math.max(py, y2), pw, Math.max(0, Math.min(py + ph, y1) - Math.max(py, y2)));
      c.strokeStyle = 'rgba(61,220,151,.35)';
      c.setLineDash([4, 4]);
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(px, y1); c.lineTo(px + pw, y1); c.stroke();
      c.beginPath(); c.moveTo(px, y2); c.lineTo(px + pw, y2); c.stroke();
      c.setLineDash([]);
    }
    const grad = c.createLinearGradient(0, py, 0, py + ph);
    grad.addColorStop(0, 'rgba(56,208,255,.4)');
    grad.addColorStop(1, 'rgba(56,208,255,0)');
    c.beginPath();
    series.forEach((v, i) => (i ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v))));
    c.lineTo(X(series.length - 1), py + ph);
    c.lineTo(X(0), py + ph);
    c.closePath();
    c.fillStyle = grad;
    c.fill();
    c.beginPath();
    series.forEach((v, i) => (i ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v))));
    c.strokeStyle = '#38d0ff';
    c.lineWidth = 2;
    c.stroke();
  } else {
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText('等待数据…', px + 12, py + 26);
  }
}

/**
 * 海报/视频屏（image/video）：**无边框全出血**——媒体 cover 铺满整张贴片，
 * 没有仪表盘边框/标题/状态胶囊（挂海报、贴视频就是内容本身）。
 * 兜底三态（未配置 / 加载中 / 加载失败）：失败文案提示 CORS —— canvas 污染会导致 WebGL 上传失败。
 */
function drawBareMedia(c: CanvasRenderingContext2D, e: PanelEntry): void {
  const W = e.designW, H = e.designH;
  // 视频就绪：每帧把当前帧画上画布（update() 里对播放中的视频每帧调用 redraw）
  if (e.spec.component === 'video') {
    if (e.video?.ready && e.video.el.videoWidth > 0) {
      drawCover(c, e.video.el, e.video.el.videoWidth, e.video.el.videoHeight, W, H);
      return;
    }
    drawBarePlaceholder(c, W, H, e.video?.error ? '视频加载失败（检查地址或跨域 CORS）' : (e.view?.stateText || '视频加载中…'));
    return;
  }
  // 图片海报
  const m = e.media;
  if (m?.img) {
    drawCover(c, m.img, m.img.naturalWidth || 1, m.img.naturalHeight || 1, W, H);
    return;
  }
  drawBarePlaceholder(c, W, H, !m?.url ? '未配置图片地址' : m.error ? '图片加载失败（检查地址或跨域 CORS）' : '图片加载中…');
}

/** cover 铺满（保持画幅不拉伸） */
function drawCover(
  c: CanvasRenderingContext2D,
  src: CanvasImageSource,
  sw: number,
  sh: number,
  W: number,
  H: number,
): void {
  const s = Math.max(W / (sw || 1), H / (sh || 1));
  const dw = (sw || 1) * s;
  const dh = (sh || 1) * s;
  c.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

/** 无边框占位：深底 + 居中一行说明（编辑态/加载中/失败共用） */
function drawBarePlaceholder(c: CanvasRenderingContext2D, W: number, H: number, text: string): void {
  c.fillStyle = 'rgba(10,16,30,.92)';
  c.fillRect(0, 0, W, H);
  c.strokeStyle = 'rgba(255,255,255,.10)';
  c.lineWidth = 2;
  c.strokeRect(1, 1, W - 2, H - 2);
  c.fillStyle = '#8b98b8';
  c.font = FS(500, 15);
  c.fillText(text, (W - c.measureText(text).width) / 2, H / 2 + 5);
}

/** 展签鎏金色板（与 noteSignRenderer 同语言：琥珀金标牌，区别于数据面板的青色） */
const SIGN_GOLD = {
  hi: '#ffe3ae', mid: '#ffcf7d', lo: 'rgba(255,182,72,.55)', line: 'rgba(255,203,107,.9)',
  med1: '#ffe9bd', med2: '#e2a23d', ink: '#2a1c07',
} as const;

/**
 * 展签面板（component='sign'）：空间独立内容牌——鎏金玻璃标牌 + 奖章「签」 + 标题 + 正文。
 * 视觉与子标注展签卡同族（用户定稿 2026-09-21）；不取数：title/text 即全部内容。
 */
function drawSignPanel(c: CanvasRenderingContext2D, e: PanelEntry): void {
  const A = SIGN_GOLD;
  const W = e.designW, H = e.designH;
  const pad = 8, r = 20;
  c.clearRect(0, 0, W, H);
  // 投影 + 玻璃主体
  c.save();
  c.shadowColor = 'rgba(0,0,0,.55)';
  c.shadowBlur = 26;
  c.shadowOffsetY = 12;
  c.fillStyle = '#0b1220';
  roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
  c.fill();
  c.restore();
  const bg = c.createLinearGradient(0, pad, 0, H - pad);
  bg.addColorStop(0, 'rgba(26,22,14,.96)');
  bg.addColorStop(1, 'rgba(9,12,22,.95)');
  c.fillStyle = bg;
  roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
  c.fill();
  const sheen = c.createRadialGradient(110, 6, 8, 110, 6, 300);
  sheen.addColorStop(0, 'rgba(255,255,255,.10)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = sheen;
  roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
  c.fill();
  const rimG = c.createLinearGradient(0, pad, 0, H - pad);
  rimG.addColorStop(0, A.line);
  rimG.addColorStop(1, A.lo);
  c.strokeStyle = rimG;
  c.lineWidth = 1.6;
  roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
  c.stroke();
  // 顶部饰线（两端渐隐金条 + 中央菱形）
  const ax = pad + 26, aw = W - (pad + 26) * 2, ay = pad + 16;
  const bar = c.createLinearGradient(ax, 0, ax + aw, 0);
  bar.addColorStop(0, 'rgba(255,207,125,0)');
  bar.addColorStop(0.5, A.mid);
  bar.addColorStop(1, 'rgba(255,207,125,0)');
  c.fillStyle = bar;
  c.fillRect(ax, ay, aw, 2.5);
  c.save();
  c.translate(W / 2, ay + 1.2);
  c.rotate(Math.PI / 4);
  c.fillStyle = A.mid;
  c.fillRect(-3.4, -3.4, 6.8, 6.8);
  c.restore();

  const x0 = pad + 28, x1 = W - pad - 20;
  // 奖章「签」+ 标题
  const my = 62, mr = 17;
  const med = c.createRadialGradient(x0 + mr - 5, my - 6, 2, x0 + mr, my, mr + 2);
  med.addColorStop(0, A.med1);
  med.addColorStop(1, A.med2);
  c.save();
  c.shadowColor = 'rgba(0,0,0,.4)';
  c.shadowBlur = 8;
  c.shadowOffsetY = 2;
  c.fillStyle = med;
  c.beginPath();
  c.arc(x0 + mr, my, mr, 0, Math.PI * 2);
  c.fill();
  c.restore();
  c.strokeStyle = 'rgba(255,255,255,.35)';
  c.lineWidth = 1;
  c.beginPath();
  c.arc(x0 + mr, my, mr, 0, Math.PI * 2);
  c.stroke();
  c.fillStyle = A.ink;
  c.font = FS(700, 17);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('签', x0 + mr, my + 1);
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#f4f8ff';
  c.font = FS(700, 26);
  setLetterSpacing(c, '1px');
  c.fillText(ellipsis(c, e.spec.title || '展签', x1 - (x0 + mr * 2 + 12)), x0 + mr * 2 + 12, my + 9);
  setLetterSpacing(c, '0px');
  const dv = c.createLinearGradient(x0, 0, x1, 0);
  dv.addColorStop(0, 'rgba(255,255,255,0)');
  dv.addColorStop(0.5, 'rgba(255,255,255,.15)');
  dv.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = dv;
  c.fillRect(x0, 92, x1 - x0, 1.2);

  // 正文（空 → 引导占位）
  const desc = (e.spec.text ?? '').trim();
  if (desc) {
    c.fillStyle = '#dde6f6';
    c.font = FS(400, 15.5);
    setLetterSpacing(c, '.3px');
    wrapText(c, desc, x0, 124, x1 - x0, 26, Math.floor((H - 124 - 24) / 26));
    setLetterSpacing(c, '0px');
  } else {
    c.fillStyle = '#7f8ba3';
    c.font = FS(400, 14);
    wrapText(c, '正文待填写：选中展签后在右侧「内容」区输入讲解文字。', x0, 124, x1 - x0, 22, 3);
  }
  // 页脚
  c.fillStyle = '#77839d';
  c.font = FS(500, 11);
  c.fillText('展签 · 空间内容牌', x0, H - 22);
}

/** status：多字段列表 + 条形指示 */
function drawStatusBody(c: CanvasRenderingContext2D, W: number, _H: number, view: PanelFrameView | null): void {
  const vals = view?.values ?? [];
  const rows = vals.slice(0, 4);
  if (!rows.length) {
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText('暂无字段', 20, 120);
    return;
  }
  rows.forEach((v, i) => {
    const y = 108 + i * 52;
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText(v.label, 20, y);
    c.fillStyle = '#dff6ff'; c.font = FM(700, 26);
    c.textAlign = 'right';
    c.fillText(v.value, W - 20, y + 2);
    c.textAlign = 'left';
    c.fillStyle = 'rgba(255,255,255,.07)';
    roundRect(c, 20, y + 12, W - 40, 8, 4); c.fill();
    c.fillStyle = 'rgba(56,208,255,.75)';
    roundRect(c, 20, y + 12, (W - 40) * ((i + 1) / (rows.length + 1)), 8, 4); c.fill();
  });
}

/** table：两列（字段名/值）最多 6 行 */
function drawTableBody(c: CanvasRenderingContext2D, W: number, _H: number, view: PanelFrameView | null): void {
  const vals = (view?.values ?? []).slice(0, 6);
  const x0 = 20, x1 = W - 20, top = 62, rowH = 34;
  c.strokeStyle = 'rgba(255,255,255,.10)';
  c.lineWidth = 1;
  c.beginPath(); c.moveTo(x0, top); c.lineTo(x1, top); c.stroke();
  vals.forEach((v, i) => {
    const y = top + 24 + i * rowH;
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText(v.label, x0, y);
    c.fillStyle = '#dff6ff'; c.font = FM(600, 14);
    c.textAlign = 'right';
    c.fillText(v.value, x1, y);
    c.textAlign = 'left';
    c.strokeStyle = 'rgba(255,255,255,.06)';
    c.beginPath(); c.moveTo(x0, y + 14); c.lineTo(x1, y + 14); c.stroke();
  });
  if (!vals.length) {
    c.fillStyle = '#8b98b8'; c.font = FS(500, 13);
    c.fillText('暂无数据', x0, top + 30);
  }
}
