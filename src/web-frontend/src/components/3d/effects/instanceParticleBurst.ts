/**
 * instanceParticleBurst — 商品「颗粒化分解 → 整合」点云特效核心（2026-09-24 P2a）
 * ============================================================================
 * 设计要点（先读再改）：
 *  ① **采样在 CPU、动画在 GPU**：挂载时按三角形面积加权把模型表面采样成 N 个点
 *     （aOrigin/aDir/aStagger/aColor），运行期只推一个 `uProgress` uniform ——
 *     逐帧零 CPU 几何写入，几万粒子也不掉帧。
 *  ② **坐标空间**：所有采样点统一变换到实例 wrapper 的**局部空间**（Points 作为 wrapper
 *     子节点挂载），因此 wrapper 的摆放/自转变换天然带动粒子，无需额外同步。
 *  ③ **接管/交还**：progress ∈ (0.02, 0.96) 期间隐藏原网格、显示粒子；
 *     progress ≤ 0.02 或 ≥ 0.96 交还原模型（粒子几乎归位/几乎全散时切换，肉眼无跳变）。
 *  ④ progress 曲线 = sin(π·u)（0→1→0 往返），由驱动层（useInstanceMotion）推 u。
 *
 * 范围：mesh 族（GLB/GLTF/STL/OBJ）与以 THREE.Points 兜底加载的点云。
 * 高斯族（SplatMesh）不支持本模块（P2b 走 SplatMesh.objectModifier 路线）。
 */

import * as THREE from 'three';

/** 可复现随机数（mulberry32）：同一模型每次特效的散开形态一致，避免"每次长得不一样" */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SampledSurface {
  /** 采样点（目标几何的局部坐标） */
  positions: Float32Array;
  /** 散开方向（局部坐标，单位向量；优先顶点法线） */
  normals: Float32Array;
  /** 顶点色（无顶点色/材质色时为白色） */
  colors: Float32Array;
}

/**
 * 三角形面积加权表面采样。
 * 复杂度 O(T 预处理 + count·logT)；T 为三角形数。退化三角形跳过（面积≈0 不参与）。
 */
export function sampleSurface(
  geometry: THREE.BufferGeometry,
  count: number,
  rng: () => number,
): SampledSurface {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  const nrmAttr = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const colAttr = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!posAttr) return { positions: new Float32Array(0), normals: new Float32Array(0), colors: new Float32Array(0) };

  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  const n = Math.max(1, Math.floor(count));

  // 三角形累计面积（Float64 防大模型精度丢失）
  const cum = new Float64Array(triCount);
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  const AB = new THREE.Vector3(), AC = new THREE.Vector3(), cross = new THREE.Vector3();
  let total = 0;
  for (let t = 0; t < triCount; t += 1) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    A.fromBufferAttribute(posAttr, i0);
    B.fromBufferAttribute(posAttr, i1);
    C.fromBufferAttribute(posAttr, i2);
    AB.subVectors(B, A);
    AC.subVectors(C, A);
    total += cross.crossVectors(AB, AC).length() * 0.5;
    cum[t] = total;
  }
  if (total <= 0) return { positions: new Float32Array(0), normals: new Float32Array(0), colors: new Float32Array(0) };

  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  const faceNormal = new THREE.Vector3();
  for (let k = 0; k < n; k += 1) {
    // 二分找三角形
    const target = rng() * total;
    let lo = 0, hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < target) lo = mid + 1; else hi = mid;
    }
    const t = lo;
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    // 重心坐标（sqrt 保证面积均匀）
    const r1 = Math.sqrt(rng());
    const r2 = rng();
    const a = 1 - r1;
    const b = r1 * (1 - r2);
    const c = r1 * r2;

    A.fromBufferAttribute(posAttr, i0);
    B.fromBufferAttribute(posAttr, i1);
    C.fromBufferAttribute(posAttr, i2);
    const px = A.x * a + B.x * b + C.x * c;
    const py = A.y * a + B.y * b + C.y * c;
    const pz = A.z * a + B.z * b + C.z * c;
    positions[k * 3] = px; positions[k * 3 + 1] = py; positions[k * 3 + 2] = pz;

    // 法线：优先插值顶点法线，缺失则用面法线
    if (nrmAttr) {
      const nx = nrmAttr.getX(i0) * a + nrmAttr.getX(i1) * b + nrmAttr.getX(i2) * c;
      const ny = nrmAttr.getY(i0) * a + nrmAttr.getY(i1) * b + nrmAttr.getY(i2) * c;
      const nz = nrmAttr.getZ(i0) * a + nrmAttr.getZ(i1) * b + nrmAttr.getZ(i2) * c;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals[k * 3] = nx / len; normals[k * 3 + 1] = ny / len; normals[k * 3 + 2] = nz / len;
    } else {
      faceNormal.crossVectors(AB.subVectors(B, A), AC.subVectors(C, A)).normalize();
      normals[k * 3] = faceNormal.x; normals[k * 3 + 1] = faceNormal.y; normals[k * 3 + 2] = faceNormal.z;
    }

    // 顶点色：有就用，无则白（运行期还有材质色兜底通道，这里保持简单）
    if (colAttr) {
      colors[k * 3] = colAttr.getX(i0) * a + colAttr.getX(i1) * b + colAttr.getX(i2) * c;
      colors[k * 3 + 1] = colAttr.getY(i0) * a + colAttr.getY(i1) * b + colAttr.getY(i2) * c;
      colors[k * 3 + 2] = colAttr.getZ(i0) * a + colAttr.getZ(i1) * b + colAttr.getZ(i2) * c;
    } else {
      colors[k * 3] = 1; colors[k * 3 + 1] = 1; colors[k * 3 + 2] = 1;
    }
  }
  return { positions, normals, colors };
}

/** 点云内容（THREE.Points 兜底加载的 PLY 等）：等步长抽稀 + 抖动，方向取径向 */
export function sampleCloud(
  source: THREE.BufferAttribute,
  count: number,
  rng: () => number,
  center: THREE.Vector3,
): SampledSurface {
  const total = source.count;
  const n = Math.max(1, Math.min(count, total));
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  const step = total / n;
  for (let k = 0; k < n; k += 1) {
    const i = Math.min(total - 1, Math.floor(k * step + rng() * step));
    v.fromBufferAttribute(source, i);
    positions[k * 3] = v.x; positions[k * 3 + 1] = v.y; positions[k * 3 + 2] = v.z;
    const dx = v.x - center.x, dy = v.y - center.y, dz = v.z - center.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    normals[k * 3] = dx / len; normals[k * 3 + 1] = dy / len; normals[k * 3 + 2] = dz / len;
    colors[k * 3] = 1; colors[k * 3 + 1] = 1; colors[k * 3 + 2] = 1;
  }
  return { positions, normals, colors };
}

const VERT = `
attribute vec3 aDir;
attribute float aStagger;
attribute vec3 aColor;
attribute vec3 aRand;
uniform float uProgress;
uniform float uTime;
uniform float uScatter;
uniform float uSwirl;
uniform float uSag;
uniform float uSize;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  // 交错：aStagger 已含「自下而上的扫描波」（构建期烘焙），每颗粒子在自己的窗口内完成
  float local = clamp((uProgress - aStagger * 0.35) / 0.65, 0.0, 1.0);
  // ease-in-out cubic：起步有蓄力、收尾有减速 —— 比线性/sin 自然
  float eased = local < 0.5 ? 4.0 * local * local * local
                            : 1.0 - pow(-2.0 * local + 2.0, 3.0) / 2.0;
  // ★ 湍流：三轴异频 sin 噪声（相位 = 粒子随机数 + 位置），替代纯法线直飞 —— 有"气流"感
  vec3 turb = vec3(
    sin(aRand.x * 17.0 + uTime * 1.6 + position.y * 3.1),
    sin(aRand.y * 19.0 + uTime * 1.2 + position.z * 2.7),
    sin(aRand.z * 23.0 + uTime * 1.9 + position.x * 3.3));
  vec3 dir = normalize(mix(normalize(aDir), normalize(turb), 0.6));
  // 散开距离：每粒子幅度不同（0.55~1.0），避免"整齐划一"的假感
  float amp = uScatter * (0.55 + 0.45 * aRand.x);
  vec3 off = dir * (amp * eased);
  off.y -= uSag * eased * eased;              // 轻微下坠：飞散轨迹带重力感
  float ang = eased * uSwirl;
  float c = cos(ang), s = sin(ang);
  vec3 pos = position + off;
  pos.xz = mat2(c, -s, s, c) * pos.xz;
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  // 飞行中缩小（远去感），归位时恢复
  gl_PointSize = uSize * (1.0 - 0.55 * eased) * uPixelRatio * (1.0 / max(0.001, -mv.z));
  vColor = aColor;
  // 飞行中淡出（全散时近乎消隐=「分解完成」的呼吸感），归位时恢复不透明
  vAlpha = 1.0 - 0.85 * eased;
}
`;

const FRAG = `
varying vec3 vColor;
varying float vAlpha;
void main() {
  // 软边圆点：边缘 smoothstep 渐隐（硬边圆点在浅色背景上会很"塑料"）
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.18, d);
  if (a < 0.02) discard;
  gl_FragColor = vec4(vColor, vAlpha * a);
}
`;

export interface ParticleBurstHandle {
  /** 粒子对象（已挂到 object 下； Dispose 时自动摘除） */
  points: THREE.Points;
  /** 设置视觉进度：0 = 实体，1 = 全散（0→1→0 往返即「分解→整合」）；timeSec 用于湍流相位 */
  setProgress: (p: number, timeSec?: number) => void;
  /** 原网格内容的可见性（驱动层在粒子态隐藏、交还时恢复） */
  setContentVisible: (visible: boolean) => void;
  dispose: () => void;
}

export interface ParticleBurstOptions {
  /** 实例 wrapper（采样与挂载都在它的局部空间；旋转/摆放天然带动粒子） */
  object: THREE.Object3D;
  particleCount: number;
  /** 散开距离系数（× 模型包围盒高度），缺省 1.2 —— 相对值让多尺度场景观感一致 */
  scatterScale?: number;
  seed?: number;
}

/**
 * 创建粒子特效。返回 null = 该对象没有可采样的内容（调用方静默跳过，不影响自转等其他动效）。
 */
export function createParticleBurst(opts: ParticleBurstOptions): ParticleBurstHandle | null {
  const { object, particleCount } = opts;
  const rng = mulberry32(opts.seed ?? 0x9e3779b9);

  object.updateWorldMatrix(true, true);
  const objInv = new THREE.Matrix4().copy(object.matrixWorld).invert();
  const objWorldQuat = new THREE.Quaternion();
  object.getWorldQuaternion(objWorldQuat);

  // 收集内容：mesh（面积加权采样）与 points（抽稀），点数按三角形数/顶点数占比分配
  const meshes: THREE.Mesh[] = [];
  const clouds: THREE.Points[] = [];
  let triTotal = 0;
  let vertTotal = 0;
  object.traverse((child) => {
    if (child === object) return;
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry?.getAttribute('position')) {
      const index = mesh.geometry.getIndex();
      const tri = index ? Math.floor(index.count / 3) : Math.floor(mesh.geometry.getAttribute('position').count / 3);
      triTotal += tri;
      meshes.push(mesh);
      return;
    }
    const cloud = child as THREE.Points;
    if (cloud.isPoints && cloud.geometry?.getAttribute('position')) {
      vertTotal += cloud.geometry.getAttribute('position').count;
      clouds.push(cloud);
    }
  });
  if (!meshes.length && !clouds.length) return null;

  const sampled: SampledSurface[] = [];
  const pushSampled = (s: SampledSurface, meshWorldQuat: THREE.Quaternion | null) => {
    if (!s.positions.length) return;
    // 局部坐标 → wrapper 局部（位置走矩阵，方向只转旋转——实例缩放恒定均匀）
    if (meshWorldQuat) {
      const q = objWorldQuat.clone().invert().multiply(meshWorldQuat);
      const v = new THREE.Vector3();
      for (let i = 0; i < s.normals.length; i += 3) {
        v.set(s.normals[i], s.normals[i + 1], s.normals[i + 2]).applyQuaternion(q);
        s.normals[i] = v.x; s.normals[i + 1] = v.y; s.normals[i + 2] = v.z;
      }
    }
    sampled.push(s);
  };

  if (meshes.length) {
    const v = new THREE.Vector3();
    for (const mesh of meshes) {
      const index = mesh.geometry.getIndex();
      const tri = index ? Math.floor(index.count / 3) : Math.floor(mesh.geometry.getAttribute('position').count / 3);
      const share = triTotal > 0 ? Math.round((particleCount * tri) / triTotal) : 0;
      if (share < 1) continue;
      const s = sampleSurface(mesh.geometry, share, rng);
      if (!s.positions.length) continue;
      // mesh 局部 → wrapper 局部
      mesh.updateWorldMatrix(true, false);
      const toLocal = objInv.clone().multiply(mesh.matrixWorld);
      for (let i = 0; i < s.positions.length; i += 3) {
        v.set(s.positions[i], s.positions[i + 1], s.positions[i + 2]).applyMatrix4(toLocal);
        s.positions[i] = v.x; s.positions[i + 1] = v.y; s.positions[i + 2] = v.z;
      }
      const mq = new THREE.Quaternion();
      mesh.getWorldQuaternion(mq);
      pushSampled(s, mq);
    }
  }
  if (clouds.length) {
    const v = new THREE.Vector3();
    for (const cloud of clouds) {
      const attr = cloud.geometry.getAttribute('position') as THREE.BufferAttribute;
      const share = vertTotal > 0 ? Math.round((particleCount * attr.count) / vertTotal) : 0;
      if (share < 1) continue;
      const center = new THREE.Vector3();
      cloud.geometry.computeBoundingBox();
      cloud.geometry.boundingBox?.getCenter(center);
      const s = sampleCloud(attr, share, rng, center);
      if (!s.positions.length) continue;
      cloud.updateWorldMatrix(true, false);
      const toLocal = objInv.clone().multiply(cloud.matrixWorld);
      for (let i = 0; i < s.positions.length; i += 3) {
        v.set(s.positions[i], s.positions[i + 1], s.positions[i + 2]).applyMatrix4(toLocal);
        s.positions[i] = v.x; s.positions[i + 1] = v.y; s.positions[i + 2] = v.z;
      }
      pushSampled(s, null);
    }
  }
  if (!sampled.length) return null;

  // 尺寸基准：模型高度（包围盒）→ 散开距离/扫描波/粒子大小都相对它，多尺度场景观感一致
  const bbox = new THREE.Box3().setFromObject(object);
  const height = Math.max(0.05, bbox.max.y - bbox.min.y);
  const scatter = (opts.scatterScale ?? 1.2) * height;
  const minY = bbox.min.y;

  // 合并（★ stagger 在此烘焙「自下而上的扫描波」：底部的粒子先飞，顶部后飞 —— 比纯随机有序、
  //   观感像"从底座开始气化"，这是主流 disintegration 特效的通用手法）
  const total = sampled.reduce((acc, s) => acc + s.positions.length / 3, 0);
  const positions = new Float32Array(total * 3);
  const dirs = new Float32Array(total * 3);
  const stagger = new Float32Array(total);
  const rands = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  let w = 0;
  for (const s of sampled) {
    const cnt = s.positions.length / 3;
    positions.set(s.positions, w * 3);
    dirs.set(s.normals, w * 3);
    colors.set(s.colors, w * 3);
    for (let i = 0; i < cnt; i += 1) {
      const hFrac = Math.min(1, Math.max(0, (s.positions[i * 3 + 1] - minY) / height));
      // 扫描波为主（75%）+ 随机抖动（25%）：有秩序又不死板
      stagger[w + i] = (hFrac * 0.75 + rng() * 0.25) % 1;
      rands[w * 3 + i * 3] = rng();
      rands[w * 3 + i * 3 + 1] = rng();
      rands[w * 3 + i * 3 + 2] = rng();
    }
    w += cnt;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aDir', new THREE.BufferAttribute(dirs, 3));
  geometry.setAttribute('aStagger', new THREE.BufferAttribute(stagger, 1));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aRand', new THREE.BufferAttribute(rands, 3));

  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uScatter: { value: Math.max(0.05, scatter) },
      uSwirl: { value: 0.9 },
      uSag: { value: height * 0.12 },
      uSize: { value: Math.max(1.5, height * 3.2) },
      uPixelRatio: { value: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1 },
    },
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;      // 散开时粒子可能超出原包围盒，避免被误剔除
  points.visible = false;
  object.add(points);

  const setProgress = (p: number, timeSec?: number) => {
    const c = Math.min(1, Math.max(0, Number.isFinite(p) ? p : 0));
    material.uniforms.uProgress.value = c;
    if (timeSec !== undefined) material.uniforms.uTime.value = timeSec;
    points.visible = c > 0.015;
    const showMesh = c <= 0.02 || c >= 0.96;
    for (const mesh of meshes) mesh.visible = showMesh;
    for (const cloud of clouds) cloud.visible = showMesh;
  };
  const setContentVisible = (visible: boolean) => {
    for (const mesh of meshes) mesh.visible = visible;
    for (const cloud of clouds) cloud.visible = visible;
  };

  return {
    points,
    setProgress,
    setContentVisible,
    dispose: () => {
      object.remove(points);
      geometry.dispose();
      material.dispose();
      setContentVisible(true);
    },
  };
}
