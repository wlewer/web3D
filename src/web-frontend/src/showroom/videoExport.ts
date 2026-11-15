/**
 * 展厅短视频导出（2026-09-23 · 引流素材生产）
 * ============================================================================
 * 沿巡航航点路线把 WebGL 画布录成视频（可选品牌水印），供抖音/视频号/小红书投放引流。
 *
 * 三个关键技术决策（都有实证依据）：
 *  ① **录 canvas.captureStream(30)，不做 2D 代理合成**——Base3DViewer 的 WebGLRenderer
 *     未开 preserveDrawingBuffer，offscreen 2D 画布 drawImage(glCanvas) 会拿到空白帧；
 *     captureStream 由浏览器合成器抓帧，是未开 preserve 时唯一可靠通道。
 *  ② **水印 = 挂相机的 3D 贴片**（createBrandOverlay）——引擎原生渲染、天然进视频、
 *     零合成开销；随相机固定屏幕右下角（按 fov/aspect 换算尺寸，任意分辨率自适应）。
 *  ③ mime 优先 mp4（Chrome 126+ 已支持 MediaRecorder 出 mp4），回退 webm 系——
 *     抖音/视频号更吃 mp4，能出 mp4 就出 mp4。
 *
 * @date 2026-09-23
 */
import * as THREE from 'three';

/** 浏览器可用的录制格式（优先 mp4；全不支持 → null） */
export function pickRecorderFormat(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mime)) return c;
    } catch { /* 某些环境 isTypeSupported 会抛：继续试下一个 */ }
  }
  return null;
}

export interface CanvasRecorder {
  /** 停止录制并取回成品（Blob）；重复调用安全 */
  stop: () => Promise<Blob>;
  /** 成品容器后缀（mp4 / webm） */
  ext: string;
}

/**
 * 启动画布录制。canvas 必须是**可见的渲染画布**（captureStream 抓的是合成输出）。
 * @param bitrate 目标码率；缺省按画布**真实像素数**分档（2026-10-01 修复「导出片马赛克闪屏」，
 *   并据 3DGS 颗粒细节上调高清档位）：高 DPI 屏下 canvas 已是设备像素（dpr=2 → 1080p CSS 实为
 *   4K 画布），早期 px×9.6 公式几乎必撞 28M 封顶、自适应事实失效；现按真实分辨率分档，
 *   4K/超采样给到 40M、1080p 级 22M，运动剧烈也不出量化块。显式传参可覆盖。
 */
export function startCanvasRecorder(canvas: HTMLCanvasElement, bitrate?: number): CanvasRecorder | null {
  const pick = pickRecorderFormat();
  if (!pick) return null;
  // ★ 防御（2026-10-01 质量加固）：captureStream 对未挂载/0 尺寸的画布会抛错或被合成器忽略，
  //   导致录制静默失败/黑片。前端 ShowroomPage 保证传可见画布，这里加一道断言提前退出，
  //   把「抓不到帧」的诡异现象转成明确 warn，而非在 MediaRecorder 构造处偶发崩溃。
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    console.warn('[videoExport] 画布未就绪（不可见或 0 尺寸），放弃录制');
    return null;
  }
  const px = canvas.width * canvas.height;
  const auto = px >= 6_200_000 ? 40_000_000   // 4K / 超采样画布：颗粒细节最吃码率
    : px >= 3_000_000 ? 30_000_000            // 2.5K 级
    : px >= 1_600_000 ? 22_000_000            // 1080p 级（CSS 1080p + dpr2 ≈ 8.3M px 落此/上一档）
    : px >= 700_000 ? 15_000_000             // 720p 级
    : 12_000_000;                            // 更低：保底清晰
  const targetBitrate = bitrate ?? auto;
  let stream: MediaStream;
  let rec: MediaRecorder;
  try {
    stream = canvas.captureStream(30);
    rec = new MediaRecorder(stream, { mimeType: pick.mime, videoBitsPerSecond: targetBitrate });
  } catch {
    return null;
  }
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  const done = new Promise<Blob>((resolve) => {
    rec.onstop = () => {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      resolve(new Blob(chunks, { type: pick.mime.split(';')[0] }));
    };
  });
  rec.start(250);   // 250ms 一片：崩溃/提前停也不丢整段
  return {
    ext: pick.ext,
    stop: () => {
      try {
        if (rec.state !== 'inactive') rec.stop();
      } catch { /* 已停 */ }
      return done;
    },
  };
}

/**
 * 品牌水印贴片（挂相机）：
 *   左下角半透明圆角条：主标题（展厅名）+ 副行（分享链接/引导语）。
 *   返回的 mesh 需由调用方 camera.add(mesh)；**camera 必须在场景图内**（否则子节点不渲染）。
 */
export function createBrandOverlay(
  camera: THREE.PerspectiveCamera,
  title: string,
  sub: string,
): THREE.Mesh {
  const W = 1024;
  const H = 224;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d');
  if (c) {
    // 半透明圆角底
    const r = 28;
    c.fillStyle = 'rgba(8, 14, 26, 0.55)';
    c.beginPath();
    c.moveTo(r, 0);
    c.arcTo(W, 0, W, H, r);
    c.arcTo(W, H, 0, H, r);
    c.arcTo(0, H, 0, 0, r);
    c.arcTo(0, 0, W, 0, r);
    c.closePath();
    c.fill();
    // 金色左饰条（品牌感，与展签鎏金同语言）
    c.fillStyle = 'rgba(255, 203, 107, 0.9)';
    c.fillRect(r + 6, 30, 8, H - 60);
    c.fillStyle = '#ffe3ae';
    c.font = '600 64px system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
    c.fillText(title.slice(0, 18), r + 40, 92);
    c.fillStyle = 'rgba(220, 230, 245, 0.85)';
    c.font = '34px system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
    c.fillText(sub.slice(0, 42), r + 40, 156);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthTest: false,    // 永远最前（水印语义）
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, H / W), mat);
  mesh.renderOrder = 9999;
  mesh.frustumCulled = false;
  // 放到相机前 1m、左下角（按 fov/aspect 反算可视尺寸 → 任意画幅自适应）
  const dist = 1;
  const visH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * dist;
  const visW = visH * camera.aspect;
  const planeW = visW * 0.36;
  const planeH = planeW * (H / W);
  mesh.scale.set(planeW, planeH, 1);
  mesh.position.set(
    -visW / 2 + planeW / 2 + visW * 0.035,
    -visH / 2 + planeH / 2 + visH * 0.05,
    -dist,
  );
  camera.add(mesh);
  return mesh;
}

/** 卸载水印（几何/纹理/材质全释放；从相机移除） */
export function disposeBrandOverlay(mesh: THREE.Mesh | null): void {
  if (!mesh) return;
  mesh.parent?.remove(mesh);
  mesh.geometry.dispose();
  const mat = mesh.material as THREE.MeshBasicMaterial;
  mat.map?.dispose();
  mat.dispose();
}
