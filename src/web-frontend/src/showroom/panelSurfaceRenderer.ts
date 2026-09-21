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

export type PanelOrientation = 'surface' | 'billboard';
export type PanelComponent = 'kpi' | 'line' | 'table' | 'status' | 'image';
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
  /** 媒体地址（component='image' 时生效；站内相对路径或 https 直链，跨域需服务端允许 CORS） */
  mediaUrl?: string;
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

/** 离屏剔除距离（米）：超过即隐藏并停止重绘（护栏） */
const MAX_VISIBLE_DISTANCE_M = 30;

const FS = (w: number | string, s: number) => `${w} ${s}px system-ui,"PingFang SC","Microsoft YaHei",sans-serif`;
const FM = (w: number | string, s: number) => `${w} ${s}px ui-monospace,Consolas,monospace`;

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
}

/** ★ 融合②：软影地面高度**按房间标定**（setFloorY）——3DGS 房间地板不一定在 y=0（实测茶馆≈-3m） */

/** 软影纹理（径向渐变 2:1，全渲染器共享一张） */
let shadowTexture: THREE.CanvasTexture | null = null;
function getShadowTexture(): THREE.CanvasTexture {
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

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export class PanelSurfaceRenderer {
  private scene: THREE.Scene;
  private maxAniso: number;
  private entries = new Map<string, PanelEntry>();
  private disposed = false;
  /** ★ 软影地面标高：按房间内容包围盒最低点标定（宿主经 setFloorY 注入；缺省 0） */
  private floorY = 0;

  constructor(opts: { scene: THREE.Scene; renderer?: THREE.WebGLRenderer | null }) {
    this.scene = opts.scene;
    this.maxAniso = opts.renderer?.capabilities.getMaxAnisotropy() ?? 8;
  }

  /** ★ 软影地面标定：3DGS 房间地板不一定在 y=0（实测茶馆≈-3m），宿主在场景构建后注入 */
  setFloorY(y: number): void {
    this.floorY = Number.isFinite(y) ? y : 0;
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
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthTest: true,
      depthWrite: false,      // 不破坏透明排序（与原型/航点管道同族）
      side: THREE.FrontSide,  // 背面剔除：等同真实海报
    });
    // ★ 尺寸域 [0.05,5]m：场景世界尺度任意（实测茶馆=±0.5m 微缩，0.66m 默认面板在其中是巨幕）
    const worldW = clampNum(spec.worldW ?? 0.66, 0.05, 5);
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
        this.redraw(entry);
      };
      img.onerror = () => {
        if (this.entries.get(spec.id) !== entry) return;
        media.error = true;
        this.redraw(entry);
      };
      img.src = spec.mediaUrl;
    }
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
    const w = clampNum(worldW, 0.05, 5);
    const h = w * e.designH / e.designW;
    const grow = w / Math.max(0.05, e.spec.worldW);
    e.spec.worldW = w;
    e.mesh.geometry.dispose();
    e.mesh.geometry = new THREE.PlaneGeometry(w, h);
    e.baseH = h;
    if (e.shadow) e.shadow.scale.multiplyScalar(grow);   // ★ 软影随面板等比缩放
    this.redraw(e);
  }

  /** 每帧调用：billboard 朝向 + LOD 档位 + 离屏剔除 */
  update(camera: THREE.Camera): void {
    if (this.disposed) return;
    this.entries.forEach((e) => {
      const dist = camera.position.distanceTo(e.mesh.position);
      e.mesh.visible = dist <= MAX_VISIBLE_DISTANCE_M;
      if (e.shadow) e.shadow.visible = e.mesh.visible;   // ★ 软影随面板同隐同现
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
    drawFrame(c, e.designW, e.designH, e.view);
    drawTitle(c, e.designW, e.view, e.spec.title);
    switch (e.spec.component) {
      case 'line': drawLineBody(c, e.designW, e.designH, e.view); break;
      case 'status': drawStatusBody(c, e.designW, e.designH, e.view); break;
      case 'table': drawTableBody(c, e.designW, e.designH, e.view); break;
      case 'image': drawImageBody(c, e.designW, e.designH, e.media); break;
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
 * image：媒体贴图（cover 裁切，保持画幅不拉伸）+ 三态兜底（未配置 / 加载中 / 加载失败）。
 * 加载失败文案同时提示 CORS —— 这是图片面板最常见的线上问题（canvas 污染会导致 WebGL 上传失败）。
 */
function drawImageBody(
  c: CanvasRenderingContext2D,
  W: number,
  H: number,
  media?: { url: string; img: HTMLImageElement | null; error: boolean },
): void {
  const x = 16, y = 56, w = W - 32, h = H - 72;
  c.save();
  roundRect(c, x, y, w, h, 10);
  c.clip();
  if (media?.img) {
    const iw = media.img.naturalWidth || 1, ih = media.img.naturalHeight || 1;
    const s = Math.max(w / iw, h / ih);              // cover：铺满不拉伸
    const dw = iw * s, dh = ih * s;
    c.drawImage(media.img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    c.restore();
    return;
  }
  // 兜底：未配置 / 加载中 / 加载失败
  c.fillStyle = 'rgba(56,208,255,.05)';
  c.fillRect(x, y, w, h);
  c.fillStyle = '#8b98b8';
  c.font = FS(500, 15);
  const text = !media?.url ? '未配置图片地址' : media.error ? '图片加载失败（检查地址或跨域 CORS）' : '图片加载中…';
  c.fillText(text, x + (w - c.measureText(text).width) / 2, y + h / 2 + 5);
  c.restore();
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
