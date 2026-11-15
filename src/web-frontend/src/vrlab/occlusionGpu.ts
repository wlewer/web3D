/**
 * VRLab · GPU 遮挡剔除（屏空间覆盖 + occlusion query）
 * ---------------------------------------------------------------------------
 * 三次实测把方案逼到唯一可行的形态，记录如下（别再来回试）：
 *
 *   ① **深度回读**（`gl.readPixels(DEPTH_COMPONENT)`）：真机 GPU（Intel Iris Xe / ANGLE D3D11）
 *      直接不可用 ⇒ 能力探针熔断。WebGL2 这条组合是"实现相关"，不能依赖。
 *   ② **撞场景深度**（先渲染场景再画代理盒问"有没有像素通过深度测试"）：
 *      实测**每块都 passed=1** —— 因为 **Spark 的 splat 不写深度**（alpha 混合排序渲染的常规做法），
 *      深度缓冲始终是空的，于是任何盒子都能"通过"。这条路对纯 splat 场景**原理上不成立**。
 *   ③ 因此本模块采用：**块包围盒互为遮挡体**——
 *      对每个块 i，先用"**除 i 以外**的所有块盒子"渲染一张深度（colorWrite=false、depthWrite=true），
 *      再把块 i 的盒子用 `depthFunc=LESS` 画一遍并用 occlusion query 数通过样本：
 *        通过样本 = 0 ⇒ 块 i 被**更近的块完全覆盖** ⇒ 可剔；
 *        只要有 1 个样本通过 ⇒ 不剔（保守）。
 *
 *   ④ **有代理几何时**（occluders.json：墙/地板/大件家具的低模）：代理是**不透明网格**，会正常写深度，
 *      于是回到"撞真实深度"的**精确**路径：先渲染代理深度 → 再 query 每个块盒子。
 *      这是室内场景唯一正确的做法（splat 本身不写深度，光靠块盒子会过度剔除）。
 *
 * 与 v1（射线采样，§15.1p）的区别：这里判的是**屏幕空间覆盖**（真实光栅化），不是 9 条射线。
 * 覆盖判定天然处理"只露一个角"，但仍把盒子当不透明体 ⇒ **室内重叠分块会过度剔除**，
 * 所以该功能**默认关闭**，只在"块之间分离、且有明显前后遮挡"的场景（城市/展台）建议开启。
 *
 * 成本：每次判定 = N 次深度预渲染（每次画 N−1 个盒子）+ N 个 query，全在 160×90 上做；
 *   32 块约 1000 次极小 draw，实测个位数毫秒。判定频率由 `occlusion_every_ms` 控制。
 */

import * as THREE from 'three';

export interface OcclusionQueryResult {
  occluded: Set<number>;
  tested: number;
  /** 1 = 本次真的做了判定（0 = 环境不支持/跳过） */
  available: number;
  /** 诊断：上一轮每个块的通过样本数（前 12 个）+ 未就绪个数 */
  debug: { passed: number[]; notReady: number; created: number };
}

export function createOcclusionTester(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  opts: {
    width: number;
    height: number;
    maxBoxes?: number;
    /** 代理几何（不透明网格）场景：给了就优先用它当遮挡源（精确路径） */
    proxyScene?: THREE.Object3D | null;
  },
) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const supported = typeof gl.createQuery === 'function' && typeof gl.beginQuery === 'function';
  const W = opts.width;
  const H = opts.height;
  const maxBoxes = opts.maxBoxes ?? 48;

  let rt: THREE.WebGLRenderTarget | null = null;
  const depthScene = new THREE.Scene();
  let proxyRef: THREE.Object3D | null = opts.proxyScene ?? null;

  // 只写深度、不写颜色：用来生成"遮挡体的深度"
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, depthTest: true, side: THREE.DoubleSide });
  // 只问"能不能通过 LESS 深度测试"：colorWrite/depthWrite 都关
  const queryMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: true, depthFunc: THREE.LessDepth, side: THREE.FrontSide });
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const proxies: THREE.Mesh[] = [];

  const ensure = (n: number) => {
    while (proxies.length < n) {
      const m = new THREE.Mesh(unitBox, depthMat);
      m.matrixAutoUpdate = false;
      m.visible = false;
      depthScene.add(m);
      proxies.push(m);
    }
  };

  let pending: Array<{ query: WebGLQuery; index: number }> | null = null;

  const place = (m: THREE.Mesh, box: THREE.Box3) => {
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    m.position.copy(center);
    // 略放大：避免"恰好共面"被深度比较判失败，导致过度剔除
    m.scale.set(Math.max(1e-4, size.x) * 1.002, Math.max(1e-4, size.y) * 1.002, Math.max(1e-4, size.z) * 1.002);
    m.updateMatrix();
    m.updateMatrixWorld(true);
  };

  const test = (boxes: Array<THREE.Box3 | null>): OcclusionQueryResult => {
    const out: OcclusionQueryResult = { occluded: new Set(), tested: 0, available: 0, debug: { passed: [], notReady: 0, created: 0 } };
    if (!supported) return out;

    // 收上一轮结果（异步，不阻塞）
    if (pending) {
      for (const { query, index } of pending) {
        const done = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) as boolean;
        if (done) {
          const passed = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
          if (out.debug.passed.length < 12) out.debug.passed.push(passed);
          if (passed === 0) out.occluded.add(index);
        } else {
          out.debug.notReady += 1;
        }
        gl.deleteQuery(query);
      }
      pending = null;
      out.available = 1;
    }

    const idxs: number[] = [];
    for (let i = 0; i < boxes.length && idxs.length < maxBoxes; i += 1) if (boxes[i] && !boxes[i]!.isEmpty()) idxs.push(i);
    out.tested = idxs.length;
    if (idxs.length < 2) return out; // 一块没法遮挡另一块

    if (!rt) rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: true, stencilBuffer: false });
    renderer.setRenderTarget(rt);
    ensure(idxs.length);
    for (let k = 0; k < idxs.length; k += 1) place(proxies[k], boxes[idxs[k]] as THREE.Box3);

    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    const batch: Array<{ query: WebGLQuery; index: number }> = [];
    try {
      const proxyMode = !!proxyRef; // 有代理几何就走“撞真实深度”
      for (let k = 0; k < idxs.length; k += 1) {
        // ① 渲染遮挡源深度
        if (proxyMode) {
          for (let j = 0; j < idxs.length; j += 1) proxies[j].visible = false;
          renderer.clear();
          renderer.render(proxyRef as THREE.Object3D, camera);
        } else {
          for (let j = 0; j < idxs.length; j += 1) {
            proxies[j].visible = j !== k;
            proxies[j].material = depthMat;
          }
          renderer.clear();
          renderer.render(depthScene, camera);
        }

        // ② 单独画块 k，问"有像素通过 LESS 深度测试吗"
        for (let j = 0; j < idxs.length; j += 1) proxies[j].visible = j === k;
        proxies[k].material = queryMat;
        const q = gl.createQuery();
        if (!q) break;
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
        renderer.render(depthScene, camera);
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        batch.push({ query: q, index: idxs[k] });
        out.debug.created += 1;
      }
    } finally {
      renderer.autoClear = prevAuto;
      renderer.setRenderTarget(null);
      for (const m of proxies) m.visible = false;
    }
    pending = batch.length ? batch : null;
    out.available = 1;
    return out;
  };

  return {
    supported,
    /** 运行时装配代理几何（不透明网格）；给了就走“撞真实深度”的精确路径 */
    setProxy: (obj: THREE.Object3D | null) => {
      proxyRef = obj;
    },
    hasProxy: () => !!proxyRef,
    test,
    dispose: () => {
      if (pending) for (const { query } of pending) gl.deleteQuery(query);
      pending = null;
      rt?.dispose();
      unitBox.dispose();
      depthMat.dispose();
      queryMat.dispose();
      depthScene.clear();
    },
  };
}
