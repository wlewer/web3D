// 世界坐标面板管理器：把"卡片标注"变成场景里的真实三维展板（贴墙 / 立牌 / billboard）。
//
// 为什么放在 AnnotationLayer 而不是新造一套运行时：
//   AnnotationLayer 已经有每帧 rAF、viewer 句柄（model/camera）、标注局部坐标→世界的换算与遮挡降频节奏，
//   再开一个循环就会出现"两套每帧逻辑互相看不见"的老问题。
//
// 关键约定：
//   1) 面板与代理组都挂在 model.parent（场景）上，**不进 model 子树**。
//      现有 DOM 标注的遮挡判定是 raycaster.intersectObject(model, true)，
//      代理若挂进 model 子树会让 DOM 针脚误判"被挡住"。
//   2) 面板位置用 model.localToWorld(ann.position)：标注存的是模型局部坐标，
//      这样 modelTransform 一动，展板自动跟随。
//   3) 米/单位(mpu) 没有标定就不猜死：退化为 1 并跳过遮挡判定，
//      宁可"展板不被挡"也不要"因为没标定而整块能力消失"。
import * as THREE from 'three';
import { WorldPanel, projectReadability } from './worldPanel.js';
import { buildOccluders } from './occluders.js';
import { resolveCardContent, templateSize, resolvePanel3d } from './panel-kit.js';

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();

// 迟滞带宽：进了半径就显示，但要走到 1.2 倍以外才退场。
// 没有这条带子时，观众在阈值附近挪半步，展签就会反复出现/消失（实测过这种闪）。
const EXIT_BAND = 1.2;

/**
 * 标注（编辑器扁平字段）→ 内核卡片形状。
 * 刻意不 import cardType.tsx：那个模块顶层有 registerAnnotationType() 与
 * mergeServerTemplates() 的副作用，运行时层不该因为"想要一个映射函数"就改变标注渲染行为。
 */
export function defaultToCard(ann) {
  return {
    title: ann.title || '',
    subtitle: ann.subtitle || '',
    text: ann.description || ann.text || '',
    template: ann.cardTemplate || 'placard',
    skin: ann.cardSkin || 'ink',
    poster: ann.cardPoster || null,
    video: ann.cardVideo || null,
    narration: ann.cardNarration || '',
    audio: ann.cardAudio || null,
    chapters: ann.chapters || [],
    links: ann.links || [],
    // 新版式区块的内容：与 2D 侧同一个 resolveCardContent 解析（结构化字段优先，
    // 否则解析属性面板里手打的扁平文本）。漏掉这一步就会出现"2D 有参数表、贴墙展签没有"。
    ...resolveCardContent(ann),
  };
}

export class WorldPanelManager {
  constructor() {
    this.host = null;          // 面板与代理的父节点（= model.parent）
    this.panels = new Map();   // annotationId -> WorldPanel
    this.occluderGroup = null;
    this.occluderKey = '';
    /** 本帧每条 card 标注的可读性判定（含未接管的），供验收核对分支用 */
    this.readability = new Map();
  }

  _ensureHost(scene) {
    if (this.host === scene) return;
    this.dispose();
    this.host = scene;
  }

  /** 标定里的代理包 → 场景里的隐形射线体（只在需要时重建） */
  _syncOccluders(scene, profile, bbox) {
    const key = JSON.stringify({ p: profile?.occluders || [], b: [bbox.min.toArray(), bbox.max.toArray()] });
    if (key === this.occluderKey && this.occluderGroup) return this.occluderGroup;
    if (this.occluderGroup) {
      scene.remove(this.occluderGroup);
      this.occluderGroup.traverse((o) => o.geometry?.dispose?.());
      this.occluderGroup = null;
    }
    this.occluderKey = key;
    const list = profile?.occluders;
    if (!Array.isArray(list) || !list.length) return null;
    this.occluderGroup = buildOccluders(list, bbox);
    scene.add(this.occluderGroup);
    return this.occluderGroup;
  }

  /**
   * 每帧调用。
   * @param cardAnns 已过滤出的 card 类型标注
   * @param ctx { viewer, model, camera, scene, mpu, toCard, occluders }
   */
  sync(cardAnns, ctx) {
    const { viewer, model, camera, scene, mpu, toCard } = ctx;
    if (!model || !camera || !scene) return;
    this._ensureHost(scene);

    // 必须由调用方给世界包围盒：Box3.setFromObject() 对 Spark 的 SplatMesh 返回**空盒**
    // （splat 没有标准 geometry），空盒会让代理尺寸算成 0、遮挡判定形同虚设。
    const bbox = ctx.modelBox;
    if (!bbox || bbox.isEmpty()) return;
    const occluders = this._syncOccluders(scene, ctx.profile, bbox);

    const live = new Set();
    const seen = new Set();
    this.readability.clear();
    for (const ann of cardAnns) {
      const trig = ann.cardNearM != null ? Number(ann.cardNearM) : null;
      if (trig == null || !Number.isFinite(trig)) continue; // 没配触发半径就不该凭空出现
      seen.add(ann.id);
      _v.set(ann.position?.[0] ?? 0, ann.position?.[1] ?? 0, ann.position?.[2] ?? 0);
      const world = model.localToWorld(_v.clone());
      const distM = world.distanceTo(camera.position) * mpu;

      // 安装参数（贴墙/朝向/偏移/展板尺寸/是否允许退回 2D）：嵌套 panel3d 与编辑器扁平字段都算，
      // 解析规则放在内核两侧共用 —— 编辑器 FieldRenderer 只认一级 key，没有扁平入口时
      // 这些个性化只能手改 JSON，等于"世界坐标那半边"没给运营留门。
      const p3 = resolvePanel3d(ann);
      // 展板形状：标注显式写的优先，其次用模板自带的形状（版式的长宽比本就是版式的一部分）。
      // 必须先算这个再量可读性：以前几何按模板形状建、可读性却按 `p3.size ?? 0.9` 算，
      // 于是 11 套里 9 套声明了尺寸的模板，放大倍数是按 0.9 m 的假高度算出来的 —— 量错对象。
      const sz = p3.size || templateSize(ann.cardTemplate) || [1.4, 0.9];
      // 可读性先量出来：它决定放大倍数，也决定"显式要求退回 DOM"时该不该退场
      const rd = projectReadability(sz[1] / (mpu || 1), camera, world, ctx.viewH || 0);
      // 每条标注都记账，包括**没被接管**的：验收要核对的是分支判定本身，
      // 只看"在场面板"会让"全部退回 DOM"这种整体失灵看起来像通过。
      this.readability.set(ann.id, {
        basePx: rd.basePx, screenH: rd.screenH, readScale: +rd.readScale.toFixed(3),
        readable: rd.readable, fallback: p3.fallback === true, distM: +distM.toFixed(3),
      });
      let wp = this.panels.get(ann.id);
      // 迟滞：已经亮着的展签要走到 trig*EXIT_BAND 之外才退场；从未进圈的不凭空出现。
      // 可读性**默认不决定是否进三维**：主任务就是"面板呈现世界坐标"，
      // 因为牌子小就把它挡在世界坐标之外，等于把这套能力悄悄关掉（上一轮就是这么弄出"达不到世界坐标系"的）。
      // 只有标注显式写了 panel3d.fallback=true，才在"放大到上限仍读不了"时退回固定像素字号的 DOM 卡片。
      const want = (distM <= trig || (!!wp && wp.enterFlag === 1 && distM <= trig * EXIT_BAND))
        && (p3.fallback === true ? rd.readable : true);
      if (!want && !wp) continue;
      if (!wp) {
        wp = new WorldPanel();
        scene.add(wp.group);
        this.panels.set(ann.id, wp);
      }
      // 淡出期间仍算"三维接管"：否则 DOM 卡片会在展签还在淡的时候瞬间补上，看上去是两份
      live.add(ann.id);
      wp.setEnter(want ? 1 : 0);
      wp.readScale = rd.readScale;
      wp.screenH = rd.screenH;
      wp.readable = rd.readable;

      if (want) {
        const card = toCard(ann);
        // 法线是模型局部的，转成世界朝向才能跟随 modelTransform
        const normal = _n
          .set(p3.normal?.[0] ?? 0, p3.normal?.[1] ?? 0, p3.normal?.[2] ?? 1)
          .transformDirection(model.matrixWorld).toArray();
        // sync 每帧都跑，内容没变就必须什么都不做：
        // 原来这里每帧 setSize（dispose+重建几何）+ setCard（整张 CanvasTexture 重画再上传），
        // 画面看着照样对，实际每帧都在空转，卡片一多就把帧率拖下去。
        const sig = [
          sz[0], sz[1], mpu,
          ann.cardTemplate || 'placard', ann.cardSkin || 'ink', p3.mount || 'wall',
          p3.offsetM ?? 0.22,
          normal.map((v) => +v.toFixed(4)).join(','),
          JSON.stringify(card),
        ].join('|');
        if (wp.sig !== sig) {
          wp.sig = sig;
          wp.setSize(sz[0], sz[1], mpu);
          wp.setCard(card, {
            template: ann.cardTemplate || 'placard',
            skin: ann.cardSkin || 'ink',
            mount: p3.mount || 'wall',
            normal,
            offsetM: p3.offsetM ?? 0.22,
          });
        }
      }
      wp.update(camera, world, occluders);
    }

    // 该摘的立刻摘（标注已删除），退场的等淡出走完再摘，别把几何留在场景里
    for (const [id, wp] of this.panels) {
      if (!seen.has(id)) {
        this.host.remove(wp.group);
        wp.dispose();
        this.panels.delete(id);
      } else if (wp.enterFlag === 0 && wp.alpha <= 0.02) {
        this.host.remove(wp.group);
        wp.dispose();
        this.panels.delete(id);
        live.delete(id);
      }
    }
    // 把"本帧由三维展签接管了哪些标注"回给调用方：
    // 否则同一条 card 标注会同时出现 DOM 卡片和三维展签两份（实测重叠在一起，视觉上是坏的）。
    return live;
  }

  dispose() {
    if (this.host) {
      for (const wp of this.panels.values()) {
        this.host.remove(wp.group);
        wp.dispose();
      }
      if (this.occluderGroup) this.host.remove(this.occluderGroup);
    }
    this.panels.clear();
    this.occluderGroup = null;
    this.occluderKey = '';
    this.host = null;
  }
}
