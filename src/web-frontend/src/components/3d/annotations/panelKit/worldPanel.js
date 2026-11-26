// 世界坐标面板：把卡片画成真实尺寸的空间物体（不是 DOM 覆盖层）。
// 为什么必须做：WebXR 里没有 DOM；且只有真实几何才能参与遮挡判定。
// 内容布局来自 panel-kit 的同一份模板 —— 2D 与 3D 共用注册表，改模板两边同时生效。
import * as THREE from 'three';
import { buildSpec, renderCanvas, SKINS, BLOCKS } from './panel-kit.js';

const PX_PER_M = 720; // 面板贴图密度基准：0.72 mm/px
const MIN_TEX_PX = 512; // 长边保底像素：贴图密度不能跟着实物尺寸一起缩，否则 12 cm 的小牌只有 86 px，字全是糊的
const MAX_TEX_PX = 1024; // 上限：再大就超出展板在屏幕上实际占的宽度，白占显存
const FADE_MS = 450; // 出现/退场与遮挡过渡时长：瞬间增删在观众眼里是"闪"，不是"展签亮起"
const HIDE_EPS = 0.02; // 低于这个不透明度就当没有：再往下已经看不见了，继续渲染只浪费
// 可读性兜底：展签在屏幕上只有几十像素时，字是糊成一团的（实测 0.12 m 的牌在默认视距下约 44 px）。
// 允许按投影尺寸放大到 MAX_GROWTH 倍；放到上限仍读不了就**不接管**，退回固定像素字号的 DOM 卡片。
// 上限存在是因为无限放大等于把展板吹成比展品还大，物理上就假了。
const MIN_SCREEN_PX = 120;
const MAX_GROWTH = 3;
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();

/**
 * 量一次屏幕投影高度，决定放大倍数与"这条牌该不该由三维接管"。
 * 透视公式：世界高度 h 在屏上占 h·viewH / (2·d·tan(fov/2)) 像素（h 与 d 同为世界单位）。
 * 刻意做成**不依赖面板实例**的纯函数：管理器要在"要不要建面板"之前拿到结论，
 * 否则读不了的牌会每帧建一个面板、量完再删 —— 又变回刚被消灭的那种空转。
 */
export function projectReadability(heightU, camera, worldPos, viewH) {
  const fovRad = THREE.MathUtils.degToRad(camera?.fov || 45);
  const d = camera ? camera.position.distanceTo(worldPos) : 0;
  const pxPerUnit = viewH > 0 && d > 1e-6 ? viewH / (2 * d * Math.tan(fovRad / 2)) : 0;
  const basePx = heightU * pxPerUnit;                 // 1 倍时的屏幕高度
  const readScale = basePx > 0 ? Math.min(MAX_GROWTH, Math.max(1, MIN_SCREEN_PX / basePx)) : 1;
  return {
    readScale,
    screenH: Math.round(basePx * readScale),
    basePx: Math.round(basePx),
    // 够不够读：要么本来够，要么放大到上限后够；量不出来（没有画布高度）就按原行为走
    readable: pxPerUnit === 0 || basePx >= MIN_SCREEN_PX || basePx * MAX_GROWTH >= MIN_SCREEN_PX,
  };
}

/**
 * 世界面板。mount:
 *  - 'billboard' 绕 Y 轴朝向相机（悬浮说明牌）
 *  - 'wall'      贴墙：法线来自锚点 normal，面板从墙面外移 offsetM，真实展板感
 *  - 'plinth'    台座上斜立的解说牌（俯角固定）
 *
 * 遮挡说明：Spark 把 splat 先累积进离屏纹理再合成，普通网格与 splat 之间拿不到互相深度
 * （实测：纯红面板放在相机前 3 m，仍被身后的塔覆盖 99%）。因此遮挡由"深度代理 + 射线采样"
 * 在 CPU 侧判定。该做法在 WebXR 下同样成立，DOM 覆盖层则完全无法进入 XR。
 */
export class WorldPanel {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'worldPanel';
    this.group.renderOrder = 10;
    this.mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.renderOrder = 10;
    this.group.add(this.mesh);
    this.videoMesh = null;
    this.videoEl = null;
    this.card = null;
    this.template = 'doc';
    this.blocks = null;
    this.skin = 'glass';
    this.mount = 'billboard';
    this.normal = new THREE.Vector3(0, 0, 1);
    this.distText = '';
    this.statusText = '';
    this.speaking = false;
    this.sizeM = { w: 1.2, h: 0.75 };
    this.sizeU = { w: 1.2, h: 0.75 };
    this.offsetM = 0.04;
    this.mpu = 1;
    this.chapter = 0;
    this.rects = {};
    this.occluded = false;
    this._dirty = false;
    this._drawing = false;
    // 成本探针（验收用）：展签是每帧 sync 的，一旦"每帧都重画/重建"就会在这里累积出来，
    // 光看截图看不出来（画面照样对），只有计数能证明它是否在空转。
    this.draws = 0;
    this.geoBuilds = 0;
    // 过渡状态：alpha 是当前不透明度，enterFlag/occlFlag 是两个独立"该不该显示"的开关，
    // 两者相乘作为目标值再插值 —— 走进圈、走开、被挡住、露出来都走同一条淡入淡出。
    this.alpha = 0;
    this.enterFlag = 1;
    this.occlFlag = 1;
    // 默认"该在场"：管理器会用 setEnter 显式改它，但 demo 与任何直接调 update() 的宿主
    // 不会——初始给 0 就等于让展签永远淡不进来（本轮实测把 demo 的世界面板弄没就是这里）。
    // 淡入仍然成立：alpha 从 0 起步，第一帧 _fadeTarget 还是 null，会正常按 FADE_MS 爬上来。
    this.targetAlpha = 1;
    // 可读性：readScale 是当前放大倍数，screenH 是放大后的屏幕投影高度，
    // readable=false 表示"放到上限也读不了"，管理器据此决定要不要接管这条标注
    this.readScale = 1;
    this.screenH = 0;
    this.readable = true;
    this._fadeTarget = null;
    this._fadeFrom = 0;
    this._fadeT0 = 0;
    this._ray = new THREE.Raycaster();
    this._samples = [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0, -0.5], [0, 0.5], [-0.5, 0], [0.5, 0]];
  }

  setSize(wM, hM, mpu = 1) {
    // 面板按"米"设计，但世界单位不等于米（mpu = 米/单位），几何必须换算后再建
    this.mpu = mpu || 1;
    this.sizeM = { w: wM, h: hM };
    this.sizeU = { w: wM / this.mpu, h: hM / this.mpu };
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.PlaneGeometry(this.sizeU.w, this.sizeU.h);
    this.geoBuilds++;
    this._dirty = true;
  }

  async setCard(card, { template, blocks, skin, mount, normal, chapter = 0, offsetM, distText } = {}) {
    this.card = card;
    this.template = template || 'doc';
    this.blocks = blocks; // 行内布局覆盖（编辑器里增删/排序区块）
    this.skin = skin && SKINS[skin] ? skin : null; // 未显式指定时由模板决定皮肤
    this.mount = mount || 'billboard';
    if (normal) this.normal.set(normal[0], normal[1], normal[2]).normalize();
    if (typeof offsetM === 'number') this.offsetM = offsetM;
    this.chapter = chapter;
    this.distText = distText;
    await this.redraw();
    this._syncVideo();
  }

  /**
   * 贴图尺寸：按**长边**取像素，和实物米数解耦。
   * 原来直接 sizeM × 720，于是 0.12 m 的小牌算出 86×58 —— 实物小不等于字可以糊，
   * 展签凑近看（尤其 XR 里）依然是要读的，所以给长边保底 512、封顶 1024。
   */
  _texSize() {
    const longM = Math.max(this.sizeM.w, this.sizeM.h) || 1;
    const px = Math.min(MAX_TEX_PX, Math.max(MIN_TEX_PX, Math.round(longM * PX_PER_M)));
    const k = px / longM;
    return { W: Math.max(64, Math.round(this.sizeM.w * k)), H: Math.max(64, Math.round(this.sizeM.h * k)) };
  }

  async redraw() {
    if (!this.card) return;
    if (this._drawing) { this._dirty = true; return; }
    this._drawing = true;
    const { W, H } = this._texSize();
    try {
      const cv = this.mat.map?.image?.width === W ? this.mat.map.image : document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      this.draws++;
      const ctx = cv.getContext('2d');
      const spec = buildSpec(this.card, {
        template: this.template,
        blocks: this.blocks,
        skin: this.skin || undefined,
        chapter: this.chapter,
        speaking: this.speaking,
        statusText: this.statusText,
        distText: this.distText,
      });
      this.rects = await renderCanvas(spec, ctx, W, H);
      this.kinds = spec.blocks.map((b) => b.kind); // 供测试核对"同一模板驱动两种渲染"
      // 溢出取证：renderCanvas 排到画布底部会 break，后面的区块静默不画。
      // 只比"有 canvas 出口的区块数"，否则 chapters 这类只在 DOM 侧存在的块会被误判成裁切。
      const drawable = spec.blocks.filter((b) => BLOCKS[b.kind]?.canvas).length;
      this.overflowed = drawable > Object.keys(this.rects).length;
      this.drawableBlocks = drawable;
      this.drawnBlocks = Object.keys(this.rects).length;
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      this.mat.map?.dispose();
      this.mat.map = tex;
      this.mat.needsUpdate = true;
    } catch (e) {
      console.error('[panel] 重绘失败', e); // 单个区块出错不能锁死面板：_drawing 卡住会让后续重绘静默失效
    } finally {
      this._drawing = false;
    }
    if (this._dirty) { this._dirty = false; await this.redraw(); }
  }

  /** 视频作为真实几何贴在面板上（VideoTexture），位置由模板布局给出 */
  _syncVideo() {
    const url = this.card?.video;
    const rect = this.rects.video || this.rects['video#1'];
    if (!url || !rect) {
      if (this.videoMesh) {
        this.group.remove(this.videoMesh);
        this.videoMesh.geometry.dispose();
        this.videoMesh.material.map?.dispose();
        this.videoMesh.material.dispose();
        this.videoMesh = null;
      }
      return;
    }
    if (this.videoMesh && this.videoEl?.dataset.src === url) return;
    if (!this.videoEl) {
      this.videoEl = document.createElement('video');
      this.videoEl.muted = true;
      this.videoEl.loop = true;
      this.videoEl.playsInline = true;
      this.videoEl.crossOrigin = 'anonymous';
    }
    this.videoEl.dataset.src = url;
    this.videoEl.src = url;
    const tex = new THREE.VideoTexture(this.videoEl);
    tex.colorSpace = THREE.SRGBColorSpace;
    const W = this.mat.map.image.width;
    const H = this.mat.map.image.height;
    // canvas 像素矩形 → 面板局部单位：原点在左上，y 向下
    const sx = this.sizeU.w / W;
    const sy = this.sizeU.h / H;
    const geo = new THREE.PlaneGeometry(rect.w * sx, rect.h * sy);
    const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, side: THREE.DoubleSide, transparent: true, depthWrite: false, depthTest: false });
    if (this.videoMesh) {
      this.group.remove(this.videoMesh);
      this.videoMesh.geometry.dispose();
      this.videoMesh.material.map?.dispose();
      this.videoMesh.material.dispose();
    }
    this.videoMesh = new THREE.Mesh(geo, mat);
    this.videoMesh.renderOrder = 11;
    this.videoMesh.position.set((rect.x + rect.w / 2 - W / 2) * sx, (H / 2 - (rect.y + rect.h / 2)) * sy, 0.001);
    this.group.add(this.videoMesh);
    this.videoEl.play().catch(() => {});
  }

  setStatus(speaking, text, distText) {
    if (this.speaking === speaking && this.statusText === text && this.distText === distText) return;
    this.speaking = speaking;
    this.statusText = text;
    this.distText = distText;
    if (this.card) this.redraw();
  }

  /** 每帧：按安装方式定姿；billboard 需要跟镜头；并做代理射线遮挡判定
   *  @param now 可注入的时钟（默认 performance.now）：过渡是按真实时间算的，
   *             验收要能在帧率只有 1 fps 的机器上确定性地核对整条 alpha 曲线。 */
  update(camera, worldPos, occluders, now = performance.now()) {
    this.group.position.copy(worldPos);
    this.group.scale.setScalar(this.readScale);
    if (this.mount === 'billboard') {
      const dir = camera.position.clone().sub(worldPos);
      dir.y = 0;
      if (dir.lengthSq() > 1e-8) this.group.rotation.set(0, Math.atan2(-dir.x, -dir.z) + Math.PI, 0);
    } else if (this.mount === 'wall') {
      const n = this.normal.clone().normalize();
      this.group.lookAt(worldPos.clone().add(n));
      this.group.position.copy(worldPos).addScaledVector(n, this.offsetM / this.mpu);
    } else if (this.mount === 'plinth') {
      const dir = camera.position.clone().sub(worldPos);
      dir.y = 0;
      const yaw = dir.lengthSq() > 1e-8 ? Math.atan2(-dir.x, -dir.z) + Math.PI : 0;
      this.group.rotation.set(THREE.MathUtils.degToRad(-22), yaw, 0);
    }
    this._applyOcclusion(camera, occluders);
    this._stepFade(now);
  }

  /**
   * 不透明度按**真实时间**推进（不是按帧数）。
   * 为什么不能用逐帧插值：这个页面出帧会被节流（实测前台窗口只有 6 fps，空闲时更糟），
   * 逐帧逼近会在掉帧的那段时间里"淡到一半冻住"——展签停在半透明，比硬弹出还难看。
   * 解析式只要有一帧落地就能算到该到的位置，帧率再低也只是采样粗，不会卡住。
   */
  _stepFade(now = performance.now()) {
    // 只有管理器（会调 setEnter）才驱动过渡。宿主若直接调 update() —— demo 就是这么用的 ——
    // 就没有推进过渡的入口，alpha 从 0 起步会永远淡不进来；这类宿主保持"立刻可见"的老语义。
    if (!this._enterDriven) {
      this.alpha = 1;
      this.mat.opacity = 1;
      // 老语义：被挡住就直接不可见（不走过渡）。demo 的遮挡 A/B 断言读的就是 mesh.visible。
      const vis = !this.occluded;
      this.mesh.visible = vis;
      if (this.videoMesh) { this.videoMesh.material.opacity = 1; this.videoMesh.visible = vis; }
      return;
    }
    if (this.targetAlpha !== this._fadeTarget) {
      this._fadeTarget = this.targetAlpha;
      this._fadeFrom = this.alpha;
      this._fadeT0 = now;
    }
    const p = Math.min(1, (now - this._fadeT0) / FADE_MS);
    this.alpha = this._fadeFrom + (this.targetAlpha - this._fadeFrom) * p;
    this.mat.opacity = this.alpha;
    if (this.videoMesh) {
      this.videoMesh.material.opacity = this.alpha;
      this.videoMesh.visible = this.alpha > HIDE_EPS;
    }
    this.mesh.visible = this.alpha > HIDE_EPS;
  }

  /** 管理器告知"这条标注还在触发圈内"（0=该退场，1=该在场） */
  setEnter(flag) {
    this._enterDriven = true;
    this.enterFlag = flag ? 1 : 0;
    this._syncTarget();
  }

  _syncTarget() {
    this.targetAlpha = this.enterFlag * this.occlFlag;
  }

  _applyOcclusion(camera, occluders) {
    if (!occluders || !occluders.visible || !occluders.children.length) {
      // 没标定代理：不退化为"判定失败就藏起来"，直接当作不被挡
      this.occluded = false;
      this.lastHits = 0;
      this.lastSamples = [];
      this.occlFlag = 1;
      this._syncTarget();
      return;
    }
    this.group.updateMatrixWorld(true);
    let hits = 0;
    // 采样点世界坐标随手记一份：遮挡判错时要能看出射线打在哪（复用同一个循环，不再二次遍历）
    const samples = [];
    for (const [sx, sy] of this._samples) {
      _p.set(sx * this.sizeU.w, sy * this.sizeU.h, 0).applyMatrix4(this.mesh.matrixWorld);
      samples.push([+_p.x.toFixed(2), +_p.y.toFixed(2), +_p.z.toFixed(2)]);
      _d.subVectors(_p, camera.position);
      const dist = _d.length();
      if (dist < 1e-6) continue;
      this._ray.set(camera.position, _d.divideScalar(dist));
      this._ray.far = Math.max(0, dist - 1e-3);
      if (this._ray.intersectObjects(occluders.children, false).length) hits++;
    }
    this.lastSamples = samples;
    const ratio = hits / this._samples.length;
    // 遮挡判定本身也要迟滞：比例在 0.5 附近抖动时，同一块墙会让展签一闪一闪
    this.occluded = this.occluded ? ratio > 0.4 : ratio >= 0.5;
    // 验证用：遮挡判错时，要能看出是"射线没打中代理"还是"代理根本不在那条线上"
    this.lastHits = hits;
    this.occlFlag = this.occluded ? 0 : 1;
    this._syncTarget();
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.map?.dispose();
    this.mat.dispose();
    if (this.videoMesh) {
      this.videoMesh.geometry.dispose();
      this.videoMesh.material.map?.dispose();
      this.videoMesh.material.dispose();
    }
    if (this.videoEl) { this.videoEl.pause(); this.videoEl.src = ''; }
  }
}
