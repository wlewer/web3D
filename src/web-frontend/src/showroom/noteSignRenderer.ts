/**
 * 标注展签「真 3D」渲染层（A+B 混合 / 多场景适用）
 * ============================================================================
 * 与 `panelSurfaceRenderer` 同族：Canvas2D 自绘 → CanvasTexture → 真 3D 网格
 * （零新依赖）。区别在**几何组装**：
 *
 *   立柱态（A，落地/落桌商品）        引线态（B，挂墙/悬空商品）
 *     ┌──────────┐                      ● 锚点
 *     │ 展签卡    │                       └────┐
 *     └────┬─────┘                      ┌──────────┐
 *          │ 细杆                        │ 展签卡    │
 *     ═════╪══════ 地面                  └──────────┘
 *
 * 关键渲染参数（与面板同族，勿擅改）：
 *   · 卡片/徽章：transparent + depthTest:true + depthWrite:false + renderOrder 996/997
 *   · 立柱/引线：不透明（写深度）→ 被商品真遮挡
 *   · 朝向：**水平面向相机**（yaw-only billboard，保持「立牌」竖直感，不俯仰）
 *   · 3DGS 点云不写深度 → 点云永不遮挡展签（与面板同一物理边界，非缺陷）
 *
 * 遮挡提示（承诺的「被挡住降到 25%」）：宿主经 setOccluders 注入商品包围盒，
 * 每帧从相机向展签打一条射线，被盒体挡住 → 透明度降到 0.25（不消失，仍可点）。
 *
 * 布局数学**全部**来自 noteSignLayout（单一真源）——本文件只负责「按数摆上去 + 画」。
 * @date 2026-09-21
 */
import * as THREE from 'three';
import { ellipsis, roundRect, setLetterSpacing, wrapText } from './canvasTextKit';
import {
  LEADER_RADIUS_M,
  NOTE_BADGE_DESIGN,
  NOTE_CARD_DESIGN,
  POLE_RADIUS_M,
  horizontalDirFrom,
  noteSignCardSizeForBadge,
  noteSignLayout,
  effectiveBadgeDiameter,
  resolveNoteSignMode,
  type NoteSignMode,
} from './noteSignLayout';
import { getShadowTexture } from './panelSurfaceRenderer';

/** 展签（单条子标注）的渲染规格 */
export interface NoteSignSpec {
  /** 渲染层唯一键：`${instanceId|productKey}:${noteId}`（noteId 只在实例内唯一） */
  id: string;
  /** 显示序号（01…N；调用方决定口径） */
  seq: number;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  /** 锚点世界坐标（米） */
  anchor: THREE.Vector3;
  /** 所属商品的世界参考点：决定卡片朝哪边偏（null → +X 兜底） */
  productRef?: THREE.Vector3 | null;
  /** 所属商品 key（点击定位 / 选中高亮用） */
  productKey?: string | null;
  /** 商品别名（卡片副标题） */
  alias?: string;
  /** 形态：auto / pole / leader（含历史值，渲染层归一） */
  style?: unknown;
  /**
   * ★ 展签大小 = 徽章直径（米），直接输入（2026-09-21 起新文档用这个）；
   *   **null/undefined = 自动**：按商品世界尺寸比例推导（productMaxDim × 12%，见 noteSignLayout）；
   *   显式数值 = 用户自定义覆盖。非法/越域回退 `font` 档兜底。
   */
  badgeSize?: number | null;
  /** ★ 商品世界包围盒最长边（米）：自动徽章直径的推导源（随商品缩放/换模由调用方重算） */
  productMaxDim?: number | null;
  /** 历史字号档（s/m/l）：仅旧数据兜底 */
  font?: unknown;
  /** 正文为空时的引导文案（编辑态 / 展厅态口径不同，由调用方给） */
  emptyText?: string;
}

/** 拾取结果 */
export interface NoteSignHit {
  /** 渲染层唯一键 */
  id: string;
  /** 命中的是徽章还是已展开的卡片（卡片点击 = 收起） */
  target: 'badge' | 'card';
  productKey?: string | null;
}

/** 单条展签的增量同步签名（内容 / 锚点分轨） */
export interface NoteSignSig {
  content: string;
  anchor: string;
}

/** 内容签名（不含锚点）：变了才重绘纹理；锚点变化走 setAnchor 零开销路径 */
function specContentSig(s: NoteSignSpec): string {
  return JSON.stringify([
    s.seq, s.title, s.description ?? '', s.imageUrl ?? '', s.alias ?? '',
    typeof s.style === 'string' ? s.style : '', s.badgeSize ?? '', s.productMaxDim ?? '', typeof s.font === 'string' ? s.font : '', s.emptyText ?? '',
  ]);
}

/**
 * 增量同步一组展签（编辑器 hook 与展厅层**共用**，禁第二份实现）：
 *   新 id → addNote；内容变 → updateNote；仅锚点变 → setAnchor；消失 → removeNote。
 * `sigs` 由调用方持有（组件/实例卸载即丢弃）。
 */
export function syncNoteSigns(
  renderer: NoteSignRenderer,
  specs: NoteSignSpec[],
  sigs: Map<string, NoteSignSig>,
): void {
  const seen = new Set<string>();
  for (const s of specs) {
    seen.add(s.id);
    const content = specContentSig(s);
    const anchor = `${s.anchor.x},${s.anchor.y},${s.anchor.z}`;
    const prev = sigs.get(s.id);
    if (!prev) {
      renderer.addNote(s);
      sigs.set(s.id, { content, anchor });
    } else if (prev.content !== content) {
      renderer.updateNote(s.id, s);
      prev.content = content;
      prev.anchor = anchor;
    } else if (prev.anchor !== anchor) {
      renderer.setAnchor(s.id, s.anchor);
      prev.anchor = anchor;
    }
  }
  for (const id of [...sigs.keys()]) {
    if (seen.has(id)) continue;
    renderer.removeNote(id);
    sigs.delete(id);
  }
}

/** 离屏剔除距离（米）：与面板同档 */
const MAX_VISIBLE_DISTANCE_M = 30;
/** 纹素倍率（@2x） */
const SCALE = 2;
/** 遮挡时的透明度（不消失：仍可读轮廓、仍可点） */
const OCCLUDED_OPACITY = 0.25;

/** 共享单位圆柱（半径 1 / 高 1）：立柱与引线用 scale 复用，避免每条标注新建几何 */
let unitCylinder: THREE.CylinderGeometry | null = null;
function getUnitCylinder(): THREE.CylinderGeometry {
  if (!unitCylinder) unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  return unitCylinder;
}

const FONT_STACK = 'system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
const FS = (w: number | string, s: number) => `${w} ${s}px ${FONT_STACK}`;

/**
 * 展签主题色板（2026-09-21 设计原型定稿回灌）：鎏金琥珀为默认，
 * 与「编号热点」青色胶囊、数据面板青色版式明确区分——展签是"文物说明牌"，不是数据屏。
 * 结构保留 cyan 档：将来要做主题切换只改构造参数，不再改绘制代码。
 */
const ACCENTS = {
  gold: {
    hi: '#ffe3ae', mid: '#ffcf7d', lo: 'rgba(255,182,72,.55)', line: 'rgba(255,203,107,.9)',
    med1: '#ffe9bd', med2: '#e2a23d', ink: '#2a1c07', glow: 'rgba(255,182,72,.4)',
    num: '#ffcf7d', pole: 0xc9a15c, collar: 0xffd98e, base: 0x2a3346, dot: 0xffd98e,
  },
  cyan: {
    hi: '#b8ecff', mid: '#5fd4ff', lo: 'rgba(56,208,255,.5)', line: 'rgba(120,220,255,.9)',
    med1: '#d8f4ff', med2: '#2f9cc8', ink: '#06202c', glow: 'rgba(56,208,255,.4)',
    num: '#5fd4ff', pole: 0x5f8fb0, collar: 0xbdeeff, base: 0x22304c, dot: 0xbdeeff,
  },
} as const;
type AccentKey = keyof typeof ACCENTS;

/** 立柱金属感贴片：横向渐变（暗-亮-暗）绕圆柱一圈 → 无光源也有"金属高光"（生产用 Basic 材质） */
const poleTexCache = new Map<AccentKey, THREE.CanvasTexture>();
function getPoleTexture(accent: AccentKey): THREE.CanvasTexture {
  const hit = poleTexCache.get(accent);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = 64; cv.height = 8;
  const c = cv.getContext('2d')!;
  const stops = accent === 'gold'
    ? ['#5b4520', '#e9c27a', '#fff1cf', '#e9c27a', '#5b4520']
    : ['#1d3a4d', '#7adcff', '#e2f7ff', '#7adcff', '#1d3a4d'];
  const g = c.createLinearGradient(0, 0, 64, 0);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 8);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  poleTexCache.set(accent, tex);
  return tex;
}

/** 共享几何：呼吸光环 / 鎏金环 / 底座 / 端点光珠（尺寸固定，全渲染器一份） */
let pulseGeo: THREE.RingGeometry | null = null;
let collarGeo: THREE.CylinderGeometry | null = null;
let baseGeo: THREE.CylinderGeometry | null = null;
let dotGeo: THREE.SphereGeometry | null = null;

/**
 * ★ 2026-10-25 引线虚线纹理（参考展馆说明牌的 dashed 指引线）：
 *   竖向 4 段「实-空」交替，wrapT=Repeat 按实际长度铺 repeat ⇒ 任意长度虚线密度一致。
 *   每段引线 clone 一份（repeat 独立）。
 */
const leaderDashTexCache = new Map<AccentKey, THREE.CanvasTexture>();
function getLeaderDashTexture(accent: AccentKey): THREE.CanvasTexture {
  const hit = leaderDashTexCache.get(accent);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = 8;
  cv.height = 64;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, 8, 64);
  g.fillStyle = ACCENTS[accent].mid;
  for (let y = 0; y < 64; y += 16) g.fillRect(0, y, 8, 9); // 实 9px / 空 7px
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  leaderDashTexCache.set(accent, tex);
  return tex;
}

function getSharedGeo() {
  if (!pulseGeo) pulseGeo = new THREE.RingGeometry(0.85, 1.0, 40);
  if (!collarGeo) collarGeo = new THREE.CylinderGeometry(POLE_RADIUS_M * 1.9, POLE_RADIUS_M * 1.9, 0.016, 12);
  if (!baseGeo) baseGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.014, 20);
  if (!dotGeo) dotGeo = new THREE.SphereGeometry(0.009, 12, 10);
  return { pulseGeo, collarGeo, baseGeo, dotGeo };
}

interface NoteSignEntry {
  spec: NoteSignSpec;
  group: THREE.Group;
  mode: NoteSignMode;
  cardW: number;
  cardH: number;
  badgeD: number;
  expanded: boolean;
  /** 所属商品被选中（徽章高亮） */
  active: boolean;

  badge: THREE.Mesh;
  badgeCanvas: HTMLCanvasElement;
  badgeCtx: CanvasRenderingContext2D;
  badgeTex: THREE.CanvasTexture;

  card: THREE.Mesh;
  cardCanvas: HTMLCanvasElement;
  cardCtx: CanvasRenderingContext2D;
  cardTex: THREE.CanvasTexture;
  /** 卡片纹理是否需要（重）绘制：首次展开才画，省掉 N 张未读卡片的显存 */
  cardDirty: boolean;

  /** 命中扩大区（透明、不可见但可 raycast）：徽章本体只有 ~12cm，直接点太难点中 */
  hit: THREE.Mesh;

  /** 呼吸光环（加色 Ring，全 billboard；设计定稿的"活"感来源） */
  pulse: THREE.Mesh;

  pole: THREE.Mesh | null;
  /** 鎏金环（杆顶装饰）与底座（立柱态专属） */
  collar: THREE.Mesh | null;
  base: THREE.Mesh | null;
  /** 引线 + 两端光珠（设计定稿：端点光珠让"锚点→卡片"的从属关系一眼可读） */
  leader: { segH: THREE.Mesh; segV: THREE.Mesh; d1: THREE.Mesh; d2: THREE.Mesh } | null;
  /** 立柱落地软影（仅立柱态：地面接触点给一点「站得住」的观感） */
  shadow: THREE.Mesh | null;

  /** 徽章签名（序号 + 选中态）：变了才重绘徽章 canvas */
  badgeSig: string;
  /** 媒体（配图）异步加载状态 */
  media?: { url: string; img: HTMLImageElement | null };
}

export class NoteSignRenderer {
  private scene: THREE.Scene;
  private maxAniso: number;
  private entries = new Map<string, NoteSignEntry>();
  private disposed = false;
  private floorY = 0;
  /** 遮挡体（商品包围盒）：宿主注入；空数组 = 不做遮挡淡化 */
  private occluders: { box: THREE.Box3; id: string }[] = [];
  private expandedId: string | null = null;
  private activeProductKey: string | null = null;
  /** 主题（设计定稿=鎏金琥珀；cyan 备用） */
  private accent: AccentKey;

  constructor(opts: { scene: THREE.Scene; renderer?: THREE.WebGLRenderer | null; accent?: AccentKey }) {
    this.scene = opts.scene;
    this.maxAniso = opts.renderer?.capabilities.getMaxAnisotropy() ?? 8;
    this.accent = opts.accent ?? 'gold';
  }

  /** ★ 地面标高：3DGS 房间地板不一定在 y=0（实测茶馆≈-3m），宿主在场景就绪后注入 */
  setFloorY(y: number): void {
    const next = Number.isFinite(y) ? y : 0;
    if (Math.abs(next - this.floorY) < 1e-6) return;
    this.floorY = next;
    // 地面变了 → 全部展签重排（立柱长度/卡片高度都按离地高度算）
    this.entries.forEach((e) => this.relayout(e));
  }

  /** ★ 遮挡体注入：商品包围盒（宿主在实例挂载/变换变化后刷新；空 = 关闭该特性）
   *   ★ 2026-10-02 修复「遮挡自误判」：带 id 后射线判定会**排除展签所属商品自己的盒**——
   *     此前贴面/立柱标注常被自己宿主商品的包围盒挡住，被误判为遮挡而降到 25% 透明。 */
  setOccluders(boxes: { box: THREE.Box3; id: string }[]): void {
    this.occluders = boxes;
  }

  get count(): number {
    return this.entries.size;
  }

  get mountedScene(): THREE.Scene {
    return this.scene;
  }

  /** ★ 标注 Gizmo 挂点（2026-10-02 标注画布拖拽定位）：返回徽章 group——其 position = 锚点世界坐标，
   *   billboard（update 里 setYawFacing）只改 quaternion 不改 position → TransformControls 拖拽安全；
   *   syncNoteSigns 的 setAnchor 走零纹理开销增量路径，拖拽回写 anchor 即时重定位、不抖。 */
  getObject3D(id: string): THREE.Object3D | null {
    return this.entries.get(id)?.group ?? null;
  }

  addNote(spec: NoteSignSpec): void {
    if (this.disposed || this.entries.has(spec.id)) return;
    // ★ 大小解析单一真源（v2）：显式 badgeSize（自定义）优先 → 商品尺寸自动 → font 档兜底；
    //   卡片按定稿比例联动
    const badgeD = effectiveBadgeDiameter(spec.badgeSize, spec.productMaxDim, spec.font);
    const { w: cardW, h: cardH } = noteSignCardSizeForBadge(badgeD);

    const group = new THREE.Group();
    group.name = `note-sign:${spec.id}`;

    // —— 徽章（常显：锚点标记 + 点击入口）——
    const badgeCanvas = document.createElement('canvas');
    badgeCanvas.width = NOTE_BADGE_DESIGN * SCALE;
    badgeCanvas.height = NOTE_BADGE_DESIGN * SCALE;
    const badgeCtx = badgeCanvas.getContext('2d')!;
    const badgeTex = this.makeTexture(badgeCanvas);
    const badgeMat = new THREE.MeshBasicMaterial({
      map: badgeTex, transparent: true, depthTest: true, depthWrite: false, side: THREE.FrontSide,
    });
    const badge = new THREE.Mesh(new THREE.PlaneGeometry(badgeD, badgeD), badgeMat);
    badge.renderOrder = 996;
    group.add(badge);

    // —— 命中扩大区（1.9× 徽章）——
    const hit = new THREE.Mesh(
      new THREE.PlaneGeometry(badgeD * 1.9, badgeD * 1.9),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
    );
    hit.renderOrder = 995;
    group.add(hit);

    // —— 呼吸光环（设计定稿：加色 Ring，全 billboard，update() 里做 1.8s 呼吸）——
    const { pulseGeo } = getSharedGeo();
    const pulse = new THREE.Mesh(
      pulseGeo,
      new THREE.MeshBasicMaterial({
        color: ACCENTS[this.accent].mid, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    pulse.renderOrder = 994;
    group.add(pulse);

    // —— 卡片（展开才显示 / 才绘制）——
    const cardCanvas = document.createElement('canvas');
    cardCanvas.width = NOTE_CARD_DESIGN.w * SCALE;
    cardCanvas.height = NOTE_CARD_DESIGN.h * SCALE;
    const cardCtx = cardCanvas.getContext('2d')!;
    const cardTex = this.makeTexture(cardCanvas);
    const cardMat = new THREE.MeshBasicMaterial({
      map: cardTex, transparent: true, depthTest: true, depthWrite: false, side: THREE.FrontSide,
    });
    const card = new THREE.Mesh(new THREE.PlaneGeometry(cardW, cardH), cardMat);
    card.renderOrder = 997;
    card.visible = false;
    group.add(card);

    this.scene.add(group);
    const entry: NoteSignEntry = {
      spec: { ...spec },
      group, mode: 'pole', cardW, cardH, badgeD,
      expanded: false, active: false,
      badge, badgeCanvas, badgeCtx, badgeTex,
      card, cardCanvas, cardCtx, cardTex, cardDirty: true,
      hit, pulse,
      pole: null, collar: null, base: null, leader: null, shadow: null,
      badgeSig: '',
    };
    this.entries.set(spec.id, entry);

    // 配图异步加载（跨域自动带 CORS，否则 canvas 被污染 → WebGL 上传失败）
    if (spec.imageUrl) {
      const media = { url: spec.imageUrl, img: null as HTMLImageElement | null };
      entry.media = media;
      const img = new Image();
      try {
        const u = new URL(spec.imageUrl, window.location.href);
        if (u.origin !== window.location.origin) img.crossOrigin = 'anonymous';
      } catch { /* 非法 URL 交给 onerror 兜底 */ }
      img.onload = () => {
        if (this.entries.get(spec.id) !== entry) return;  // 已移除 → 丢弃在途结果
        media.img = img;
        if (entry.expanded) this.drawCard(entry);
      };
      img.onerror = () => { /* 失败：卡片画「配图加载失败」占位 */ if (entry.expanded) this.drawCard(entry); };
      img.src = spec.imageUrl;
    }

    this.relayout(entry);
    this.drawBadge(entry);
    // ★ 落点后即时展开：宿主（编辑器落标注）通常在 addNote **之前**就调了 setExpanded；
    //   不补这一步，新落的标注会「明明调了展开却仍显示收起态」（用户看到"落了个点没反应"）。
    if (this.expandedId === spec.id) {
      entry.expanded = true;
      this.applyVisibility(entry);
      this.drawCard(entry);
    }
  }

  /** 局部更新：内容/锚点/形态变化统一入口（几何按需重建，纹理按需重绘） */
  updateNote(id: string, patch: Partial<NoteSignSpec>): void {
    const e = this.entries.get(id);
    if (!e) return;
    const prevImage = e.spec.imageUrl ?? '';
    Object.assign(e.spec, patch);
    // 配图换了：重置媒体状态并重新加载
    if ((e.spec.imageUrl ?? '') !== prevImage) {
      e.media = undefined;
      e.cardDirty = true;
      if (e.spec.imageUrl) {
        const media = { url: e.spec.imageUrl, img: null as HTMLImageElement | null };
        e.media = media;
        const img = new Image();
        try {
          const u = new URL(e.spec.imageUrl, window.location.href);
          if (u.origin !== window.location.origin) img.crossOrigin = 'anonymous';
        } catch { /* 忽略 */ }
        img.onload = () => {
          if (this.entries.get(id) !== e) return;
          media.img = img;
          if (e.expanded) this.drawCard(e);
        };
        img.onerror = () => { if (e.expanded) this.drawCard(e); };
        img.src = e.spec.imageUrl;
      }
    }
    // 大小变了 → 卡片/徽章世界尺寸变化（几何重建）；解析真源同 addNote（自定义优先 → 商品自动 → font 档）
    const badgeD = effectiveBadgeDiameter(e.spec.badgeSize, e.spec.productMaxDim, e.spec.font);
    const { w: cardW, h: cardH } = noteSignCardSizeForBadge(badgeD);
    if (Math.abs(cardW - e.cardW) > 1e-6 || Math.abs(cardH - e.cardH) > 1e-6) {
      e.cardW = cardW; e.cardH = cardH;
      e.card.geometry.dispose();
      e.card.geometry = new THREE.PlaneGeometry(cardW, cardH);
      e.cardDirty = true;
    }
    if (Math.abs(badgeD - e.badgeD) > 1e-6) {
      e.badgeD = badgeD;
      e.badge.geometry.dispose();
      e.badge.geometry = new THREE.PlaneGeometry(badgeD, badgeD);
      e.hit.geometry.dispose();
      e.hit.geometry = new THREE.PlaneGeometry(badgeD * 1.9, badgeD * 1.9);
    }
    this.relayout(e);
    // 徽章仅在「序号/选中态」变化时重绘；内容变化只脏化卡片
    const badgeSig = `${e.spec.seq}|${e.active ? 1 : 0}`;
    if (badgeSig !== e.badgeSig) this.drawBadge(e);
    e.cardDirty = true;
    if (e.expanded) this.drawCard(e);
  }

  /** 仅改锚点（拖动/高频路径）：零纹理开销，只重排几何 */
  setAnchor(id: string, anchor: THREE.Vector3): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.spec.anchor = anchor.clone();
    this.relayout(e);
  }

  removeNote(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.disposeEntry(e);
    this.entries.delete(id);
    if (this.expandedId === id) this.expandedId = null;
  }

  /** 展开某条标注（null = 全部收起）；同一时刻只展开一张，避免卡片互压 */
  setExpanded(id: string | null): void {
    this.expandedId = id;
    this.entries.forEach((e) => {
      const want = typeof id === 'string' && e.spec.id === id;
      if (want !== e.expanded) {
        e.expanded = want;
        if (want) this.drawCard(e);
      }
      this.applyVisibility(e);
    });
  }

  get expanded(): string | null {
    return this.expandedId;
  }

  /** 选中商品 → 其名下标注徽章高亮（与展厅三栏联动同语义） */
  setActiveProduct(productKey: string | null): void {
    if (this.activeProductKey === productKey) return;
    this.activeProductKey = productKey;
    this.entries.forEach((e) => {
      const active = !!productKey && e.spec.productKey === productKey;
      if (active === e.active) return;
      e.active = active;
      this.drawBadge(e);
    });
  }

  /** 每帧：yaw-billboard + 离屏剔除 + 遮挡淡化 */
  update(camera: THREE.Camera): void {
    if (this.disposed) return;
    const camPos = camera.position;
    this.entries.forEach((e) => {
      const dist = camPos.distanceTo(e.group.position);
      // ★ 远距淡出（2026-10-02 优化）：原 dist>MAX 直接 visible=false 硬切，大场景标注整片
      //   "啪"地消失，过渡生硬。现在 [FADE_START_M, MAX_VISIBLE_DISTANCE_M] 区间线性淡出，
      //   超出 MAX 才真正隐藏（拾取门限仍为 MAX，淡出期仍可点）。
      const FADE_START_M = 24;
      let fade = 1;
      if (dist > FADE_START_M) {
        if (dist >= MAX_VISIBLE_DISTANCE_M) { e.group.visible = false; return; }
        fade = 1 - (dist - FADE_START_M) / (MAX_VISIBLE_DISTANCE_M - FADE_START_M);
      }
      e.group.visible = true;
      // ★ 朝向与遮挡判定一律走**世界坐标**：徽章/卡片是组内子对象（组锚在锚点上），
      //   直接用 obj.position 是局部小量，远离原点（如茶馆 x≈10m）时朝向会明显算错。
      setYawFacing(e.badge, camPos);
      setYawFacing(e.hit, camPos);
      if (e.expanded) setYawFacing(e.card, camPos);
      // 呼吸光环（1.8s 一息；全 billboard——光环是"效果"不是"标牌"，跟相机完全对齐）
      e.pulse.quaternion.copy(camera.quaternion);
      const ph = (performance.now() % 1800) / 1800;
      // ★ 传宿主 id：展签 spec.id = `${instanceId}:${noteId}`（展厅侧为 `${productKey}:${noteId}`）
      const ownerId = e.spec.id.split(':')[0];
      const occluded = this.isOccluded(camPos, (e.expanded ? e.card : e.badge).getWorldPosition(_v3w), ownerId);
      const pulseMat = e.pulse.material as THREE.MeshBasicMaterial;
      pulseMat.opacity = 0.38 * (1 - ph) * (occluded ? 0.25 : 1) * fade;
      const ps = e.badgeD * (0.9 + ph * 1.5);
      e.pulse.scale.set(ps, ps, 1);
      const op = (occluded ? OCCLUDED_OPACITY : 1) * fade;
      (e.badge.material as THREE.MeshBasicMaterial).opacity = op;
      (e.card.material as THREE.MeshBasicMaterial).opacity = op;
      if (e.pole) (e.pole.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.15 : 1) * fade;
      if (e.collar) (e.collar.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.22 : 1) * fade;
      if (e.base) (e.base.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.15 : 1) * fade;
      if (e.leader) {
        (e.leader.segH.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.15 : 0.85) * fade;
        (e.leader.segV.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.25 : 1) * fade;
        (e.leader.d1.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.25 : 1) * fade;
        (e.leader.d2.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.25 : 1) * fade;
      }
      if (e.shadow) (e.shadow.material as THREE.MeshBasicMaterial).opacity = (occluded ? 0.06 : 0.22) * fade;
    });
  }

  /** raycast 拾取（徽章常显；卡片仅展开时可拾取） */
  pick(raycaster: THREE.Raycaster): NoteSignHit | null {
    let best: { hit: NoteSignHit; dist: number } | null = null;
    this.entries.forEach((e) => {
      if (!e.group.visible) return;
      const test = (obj: THREE.Mesh, target: 'badge' | 'card') => {
        const hits = raycaster.intersectObject(obj, false);
        if (!hits.length) return;
        const d = hits[0].distance;
        if (!best || d < best.dist) {
          best = { hit: { id: e.spec.id, target, productKey: e.spec.productKey ?? null }, dist: d };
        }
      };
      test(e.hit, 'badge');
      if (e.expanded) test(e.card, 'card');
    });
    return best ? (best as { hit: NoteSignHit }).hit : null;
  }

  dispose(): void {
    this.disposed = true;
    this.entries.forEach((e) => this.disposeEntry(e));
    this.entries.clear();
    this.expandedId = null;
  }

  // ── 内部 ───────────────────────────────────────────────────────────────────

  private makeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAniso;
    return tex;
  }

  /** 按 noteSignLayout 重排几何（徽章/卡片/立柱/引线/软影） */
  private relayout(e: NoteSignEntry): void {
    const anchor = e.spec.anchor;
    const ref = e.spec.productRef;
    const dirH = horizontalDirFrom(
      [anchor.x, anchor.y, anchor.z],
      ref ? [ref.x, ref.y, ref.z] : [anchor.x, anchor.y, anchor.z],
    );
    const mode = resolveNoteSignMode(e.spec.style, anchor.y, this.floorY);
    const L = noteSignLayout({
      anchor: [anchor.x, anchor.y, anchor.z],
      dirH,
      mode,
      cardW: e.cardW,
      cardH: e.cardH,
      floorY: this.floorY,
    });
    e.mode = mode;
    e.group.position.set(anchor.x, anchor.y, anchor.z);
    e.badge.position.copy(localPos(e.group, L.badgeCenter));
    e.hit.position.copy(e.badge.position);
    e.card.position.copy(localPos(e.group, L.cardCenter));

    // 立柱（仅立柱态）：金属感贴片 + 鎏金环 + 底座（设计定稿「广告牌立柱」三件套）
    if (L.pole) {
      const h = Math.max(0.02, L.pole.y1 - L.pole.y0);
      if (!e.pole) {
        e.pole = new THREE.Mesh(
          getUnitCylinder(),
          new THREE.MeshBasicMaterial({ map: getPoleTexture(this.accent), transparent: true }),
        );
        e.group.add(e.pole);
      }
      e.pole.visible = true;
      e.pole.position.copy(localPos(e.group, [L.pole.x, (L.pole.y0 + L.pole.y1) / 2, L.pole.z]));
      e.pole.scale.set(POLE_RADIUS_M, h, POLE_RADIUS_M);
      // 鎏金环（杆顶装饰，贴着卡片下缘）+ 底座（落地接触）
      if (!e.collar || !e.base) {
        const { collarGeo, baseGeo } = getSharedGeo();
        const A = ACCENTS[this.accent];
        e.collar = new THREE.Mesh(collarGeo, new THREE.MeshBasicMaterial({ color: A.collar, transparent: true }));
        e.base = new THREE.Mesh(baseGeo, new THREE.MeshBasicMaterial({ color: A.base, transparent: true }));
        e.group.add(e.collar);
        e.group.add(e.base);
      }
      e.collar.position.copy(localPos(e.group, [L.pole.x, L.pole.y1 - 0.012, L.pole.z]));
      e.base.position.copy(localPos(e.group, [L.pole.x, this.floorY + 0.007, L.pole.z]));
    } else if (e.pole) {
      e.pole.visible = false;
    }

    // 引线（两态都有：立柱态也画一条细接点线）+ 端点光珠
    // ★★ 2026-10-25 升级为「L 型折线 + 虚线」（参考展馆说明牌）：
    //   卡片边缘 → 横向段 → 竖直段落到锚点（elbow = 锚点 xz + 卡片高度 y）；
    //   立柱态横向段长度≈0 自动隐藏 = 优雅退化为竖直虚线。虚线密度按实际长度铺 repeat。
    const from = localPos(e.group, L.leader.from);
    const to = localPos(e.group, L.leader.to);
    const elbow = new THREE.Vector3(to.x, from.y, to.z);
    const pathLen = from.distanceTo(elbow) + elbow.distanceTo(to);
    if (pathLen > 0.03) {
      if (!e.leader) {
        const { dotGeo } = getSharedGeo();
        const A = ACCENTS[this.accent];
        const mkSeg = () => {
          const tex = getLeaderDashTexture(this.accent).clone();
          tex.needsUpdate = true;
          const m = new THREE.Mesh(
            getUnitCylinder(),
            new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.85 }),
          );
          m.renderOrder = 991;
          e.group.add(m);
          return m;
        };
        const segH = mkSeg();
        const segV = mkSeg();
        const d1 = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: A.dot, transparent: true }));
        const d2 = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: A.dot, transparent: true }));
        e.group.add(d1);
        e.group.add(d2);
        e.leader = { segH, segV, d1, d2 };
      }
      const placeSeg = (mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) => {
        const d = b.clone().sub(a);
        const len = Math.max(d.length(), 1e-4);
        mesh.visible = len > 0.02;
        if (!mesh.visible) return;
        mesh.position.copy(a).addScaledVector(d, 0.5);
        mesh.scale.set(LEADER_RADIUS_M, len, LEADER_RADIUS_M);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
        // 虚线密度随长度铺 repeat（变化超 15% 才改，避免每帧重设）
        const tex = (mesh.material as THREE.MeshBasicMaterial).map as THREE.Texture | null;
        if (tex) {
          const want = Math.max(2, Math.round(len / 0.14));
          if (Math.abs(tex.repeat.y - want) / want > 0.15) tex.repeat.set(1, want);
        }
      };
      placeSeg(e.leader.segH, from, elbow);
      placeSeg(e.leader.segV, elbow, to);
      e.leader.d1.visible = true;
      e.leader.d2.visible = true;
      e.leader.d1.position.copy(from);
      e.leader.d2.position.copy(to);
    } else if (e.leader) {
      e.leader.segH.visible = false;
      e.leader.segV.visible = false;
      e.leader.d1.visible = false;
      e.leader.d2.visible = false;
    }

    // 落地软影（仅立柱态）
    if (L.pole) {
      if (!e.shadow) {
        e.shadow = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 0.5),
          new THREE.MeshBasicMaterial({ map: getShadowTexture(), transparent: true, opacity: 0.22, depthWrite: false }),
        );
        e.shadow.rotation.x = -Math.PI / 2;
        e.shadow.renderOrder = 994;
        this.scene.add(e.shadow);
      }
      e.shadow.visible = true;
      e.shadow.position.set(L.pole.x, this.floorY + 0.005, L.pole.z);
      e.shadow.scale.set(e.badgeD * 3, e.badgeD * 3, 1);
    } else if (e.shadow) {
      e.shadow.visible = false;
    }

    this.applyVisibility(e);
  }

  private applyVisibility(e: NoteSignEntry): void {
    e.card.visible = e.expanded;
    // 收起态：只留徽章 + 呼吸光环（干净）；立柱/引线属于「展开的展签」，一并隐藏
    if (e.pole) e.pole.visible = e.expanded && e.mode === 'pole';
    if (e.collar) e.collar.visible = e.expanded && e.mode === 'pole';
    if (e.base) e.base.visible = e.expanded && e.mode === 'pole';
    if (e.leader) {
      e.leader.segH.visible = e.expanded;
      e.leader.segV.visible = e.expanded;
      e.leader.d1.visible = e.expanded;
      e.leader.d2.visible = e.expanded;
    }
    if (e.shadow) e.shadow.visible = e.expanded && e.mode === 'pole';
  }

  private isOccluded(camPos: THREE.Vector3, target: THREE.Vector3, ownerId?: string): boolean {
    if (this.occluders.length === 0) return false;
    const dir = target.clone().sub(camPos);
    const dist = dir.length();
    if (dist < 1e-3) return false;
    dir.divideScalar(dist);
    const ray = _ray.set(camPos, dir);
    const hit = _v3;
    for (const occ of this.occluders) {
      if (ownerId && occ.id === ownerId) continue;   // ★ 排除宿主自身：贴面标注不该被自己挡住
      if (ray.intersectBox(occ.box, hit) === null) continue;
      if (hit.distanceTo(camPos) < dist - 0.05) return true;
    }
    return false;
  }

  /** 精修徽章（设计定稿回灌）：外发光 + 玻璃方牌 + 上亮下暗金边 + 顶部内高光弧 + 菱形徽记 + 序号 */
  private drawBadge(e: NoteSignEntry): void {
    e.badgeSig = `${e.spec.seq}|${e.active ? 1 : 0}`;
    const A = ACCENTS[this.accent];
    const c = e.badgeCtx;
    const S = NOTE_BADGE_DESIGN;
    c.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    c.clearRect(0, 0, S, S);
    const pad = 12;
    const size = S - pad * 2;
    const r = size * 0.3;
    // 外发光
    const glow = c.createRadialGradient(S / 2, S / 2, size * 0.3, S / 2, S / 2, S * 0.52);
    glow.addColorStop(0, A.glow);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, S, S);
    // 玻璃底（带投影）
    const g = c.createLinearGradient(pad, pad, pad, pad + size);
    g.addColorStop(0, 'rgba(30,38,60,.96)');
    g.addColorStop(1, 'rgba(10,14,26,.96)');
    c.save();
    c.shadowColor = 'rgba(0,0,0,.5)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 5;
    c.fillStyle = g;
    roundRect(c, pad, pad, size, size, r);
    c.fill();
    c.restore();
    // 金边（上亮下暗渐变；选中商品 → 全亮加粗）
    const rimG = c.createLinearGradient(pad, pad, pad, pad + size);
    rimG.addColorStop(0, A.hi);
    rimG.addColorStop(1, A.lo);
    c.strokeStyle = e.active ? A.hi : rimG;
    c.lineWidth = e.active ? 4 : 2.5;
    roundRect(c, pad, pad, size, size, r);
    c.stroke();
    // 顶部内高光弧（玻璃厚度感）
    c.strokeStyle = 'rgba(255,255,255,.16)';
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(S / 2, S / 2, size * 0.4, Math.PI * 1.15, Math.PI * 1.85);
    c.stroke();
    // 菱形徽记 + 序号
    c.save();
    c.translate(S / 2, pad + 15);
    c.rotate(Math.PI / 4);
    c.fillStyle = A.mid;
    c.fillRect(-3, -3, 6, 6);
    c.restore();
    c.fillStyle = e.active ? '#fff3dc' : A.num;
    c.font = FS(800, 52);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(String(e.spec.seq || 1).padStart(2, '0'), S / 2, S / 2 + 3);
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    e.badgeTex.needsUpdate = true;
  }

  /** 精修展签卡（设计定稿回灌）：投影 + 玻璃三层渐变 + 冷光 sheen + 金边 + 顶部饰线
   *  + 奖章序号 + 商品名胶囊 + 图文正文 + 页脚细线。坐标系与设计原型 v1.0 一致（480×300）。 */
  private drawCard(e: NoteSignEntry): void {
    e.cardDirty = false;
    const A = ACCENTS[this.accent];
    const c = e.cardCtx;
    const W = NOTE_CARD_DESIGN.w;
    const H = NOTE_CARD_DESIGN.h;
    c.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    c.clearRect(0, 0, W, H);
    const pad = 8;
    const r = 20;
    // 投影（先画一层实底，让 shadow 只落在卡外）
    c.save();
    c.shadowColor = 'rgba(0,0,0,.55)';
    c.shadowBlur = 26;
    c.shadowOffsetY = 12;
    c.fillStyle = '#0b1220';
    roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
    c.fill();
    c.restore();
    // 玻璃主体（三段渐变）
    const bg = c.createLinearGradient(0, pad, 0, H - pad);
    bg.addColorStop(0, 'rgba(23,31,52,.97)');
    bg.addColorStop(0.55, 'rgba(14,20,36,.96)');
    bg.addColorStop(1, 'rgba(8,12,22,.97)');
    c.fillStyle = bg;
    roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
    c.fill();
    // 左上冷光 sheen
    const sheen = c.createRadialGradient(110, 6, 8, 110, 6, 300);
    sheen.addColorStop(0, 'rgba(255,255,255,.10)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = sheen;
    roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
    c.fill();
    // 金边（上亮下暗）+ 内 hairline
    const rimG = c.createLinearGradient(0, pad, 0, H - pad);
    rimG.addColorStop(0, A.line);
    rimG.addColorStop(1, A.lo);
    c.strokeStyle = e.active ? A.hi : rimG;
    c.lineWidth = e.active ? 3 : 1.6;
    roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
    c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.06)';
    c.lineWidth = 1;
    roundRect(c, pad + 4, pad + 4, W - pad * 2 - 8, H - pad * 2 - 8, r - 4);
    c.stroke();
    // 顶部饰线（两端渐隐金条 + 中央菱形）
    const ax = pad + 26;
    const aw = W - (pad + 26) * 2;
    const ay = pad + 16;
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

    const x0 = pad + 28;
    const x1 = W - pad - 20;
    // ① 奖章序号 + 标题 + 商品名胶囊
    const my = 62;
    const mr = 17;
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
    c.font = FS(800, 19);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(String(e.spec.seq || 1).padStart(2, '0'), x0 + mr, my + 1);
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#f4f8ff';
    c.font = FS(700, 27);
    setLetterSpacing(c, '1px');
    c.fillText(ellipsis(c, e.spec.title || '细节标注', x1 - (x0 + mr * 2 + 130)), x0 + mr * 2 + 16, my + 10);
    setLetterSpacing(c, '0px');
    if (e.spec.alias) {
      c.font = FS(500, 12);
      const cw = c.measureText(e.spec.alias).width + 20;
      c.strokeStyle = 'rgba(255,255,255,.16)';
      c.lineWidth = 1;
      roundRect(c, x1 - cw, my - 13, cw, 26, 13);
      c.stroke();
      c.fillStyle = '#9fb0d0';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(e.spec.alias, x1 - cw / 2, my + 1);
      c.textAlign = 'left';
      c.textBaseline = 'alphabetic';
    }
    // ② 分隔 hairline（渐隐）
    const dv = c.createLinearGradient(x0, 0, x1, 0);
    dv.addColorStop(0, 'rgba(255,255,255,0)');
    dv.addColorStop(0.5, 'rgba(255,255,255,.15)');
    dv.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = dv;
    c.fillRect(x0, 94, x1 - x0, 1.2);

    // ③ 正文 + 配图
    const bodyTop = 106;
    const bodyBottom = H - 46;
    let textX = x0;
    let textW = x1 - x0;
    if (e.spec.imageUrl) {
      const bw = 148;
      const bh = bodyBottom - bodyTop;
      drawMedia(c, x0, bodyTop, bw, bh, e.media?.img ?? null);
      textX = x0 + bw + 16;
      textW = x1 - textX;
    }
    const desc = (e.spec.description ?? '').trim();
    if (desc) {
      c.fillStyle = '#dde6f6';
      c.font = FS(400, 15.5);
      setLetterSpacing(c, '.3px');
      wrapText(c, desc, textX, bodyTop + 20, textW, 26, Math.floor((bodyBottom - bodyTop - 8) / 26));
      setLetterSpacing(c, '0px');
    } else {
      c.fillStyle = '#7f8ba3';
      c.font = FS(400, 14);
      wrapText(c, e.spec.emptyText || '暂无讲解内容', textX, bodyTop + 20, textW, 22, 3);
    }

    // ④ 页脚（细线 + 双侧说明）
    const fh = H - 26;
    const fv = c.createLinearGradient(x0, 0, x1, 0);
    fv.addColorStop(0, 'rgba(255,255,255,0)');
    fv.addColorStop(0.5, 'rgba(255,255,255,.10)');
    fv.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = fv;
    c.fillRect(x0, fh - 14, x1 - x0, 1);
    c.fillStyle = '#77839d';
    c.font = FS(500, 11);
    c.fillText(`细节标注 · ${String(e.spec.seq || 1).padStart(2, '0')}`, x0, fh);
    if (e.spec.alias) {
      c.textAlign = 'right';
      c.fillText(ellipsis(c, e.spec.alias, 160), x1, fh);
      c.textAlign = 'left';
    }
    // ⑤ 环境光一致性染色（与面板同配方：顶部冷蓝渐亮 + 底部压暗，避免「发光贴纸」感）
    const tint = c.createLinearGradient(0, 0, 0, H);
    tint.addColorStop(0, 'rgba(159,196,255,.07)');
    tint.addColorStop(1, 'rgba(10,16,32,.14)');
    c.fillStyle = tint;
    roundRect(c, pad, pad, W - pad * 2, H - pad * 2, r);
    c.fill();
    e.cardTex.needsUpdate = true;
  }

  private disposeEntry(e: NoteSignEntry): void {
    this.scene.remove(e.group);
    e.badge.geometry.dispose();
    e.badgeTex.dispose();
    (e.badge.material as THREE.Material).dispose();
    e.hit.geometry.dispose();
    (e.hit.material as THREE.Material).dispose();
    // 呼吸光环：几何共享（getSharedGeo）→ 只释放材质
    (e.pulse.material as THREE.Material).dispose();
    e.card.geometry.dispose();
    e.cardTex.dispose();
    (e.card.material as THREE.Material).dispose();
    // 立柱/引线的几何是共享单位圆柱 → 只释放各自材质
    if (e.pole) (e.pole.material as THREE.Material).dispose();
    if (e.collar) (e.collar.material as THREE.Material).dispose();
    if (e.base) (e.base.material as THREE.Material).dispose();
    if (e.leader) {
      for (const seg of [e.leader.segH, e.leader.segV]) {
        const m = seg.material as THREE.MeshBasicMaterial;
        (m.map as THREE.Texture | null)?.dispose(); // 每段独立的虚线纹理 clone 也要释放
        m.dispose();
      }
      (e.leader.d1.material as THREE.Material).dispose();
      (e.leader.d2.material as THREE.Material).dispose();
    }
    if (e.shadow) {
      this.scene.remove(e.shadow);
      e.shadow.geometry.dispose();
      (e.shadow.material as THREE.Material).dispose();
    }
  }
}

// —— 小工具 ────────────────────────────────────────────────────────────────

const _ray = new THREE.Ray();
const _v3 = new THREE.Vector3();    // 遮挡盒交点缓存
const _v3w = new THREE.Vector3();   // 世界坐标缓存（billboard / 遮挡目标）

/** 水平面向相机（只转 Y：保持展签竖直，不跟着相机俯仰翻倒） */
function setYawFacing(obj: THREE.Object3D, camPos: THREE.Vector3): void {
  const w = obj.getWorldPosition(_v3w);
  const dx = camPos.x - w.x;
  const dz = camPos.z - w.z;
  // 只转 Y：父级（组）无旋转，故局部 rotation.y 直接等于世界 yaw
  if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) return;
  obj.rotation.set(0, Math.atan2(dx, dz), 0);
}

/** 世界坐标 → 组内局部坐标（组锚在锚点上，避免大数相减的浮点抖动） */
function localPos(group: THREE.Group, world: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(world[0] - group.position.x, world[1] - group.position.y, world[2] - group.position.z);
}

/** 配图（cover 裁切 + 底部压暗 + 描边）：未就绪 / 失败时给占位，避免卡片出现空洞 */
function drawMedia(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  img: HTMLImageElement | null,
): void {
  c.save();
  roundRect(c, x, y, w, h, 12);
  c.clip();
  if (img && img.naturalWidth > 0) {
    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * s;
    const dh = img.naturalHeight * s;
    c.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    const vg = c.createLinearGradient(0, y + h - 40, 0, y + h);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(4,8,16,.45)');
    c.fillStyle = vg;
    c.fillRect(x, y + h - 40, w, 40);
  } else {
    c.fillStyle = 'rgba(255,182,72,.08)';
    c.fillRect(x, y, w, h);
    c.fillStyle = '#8b98b8';
    c.font = FS(500, 12);
    c.textAlign = 'center';
    c.fillText(img ? '配图加载失败' : '配图加载中…', x + w / 2, y + h / 2);
    c.textAlign = 'left';
  }
  c.restore();
  c.strokeStyle = 'rgba(255,255,255,.14)';
  c.lineWidth = 1;
  roundRect(c, x, y, w, h, 12);
  c.stroke();
}
