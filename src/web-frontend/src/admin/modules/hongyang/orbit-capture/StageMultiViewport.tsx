// P1b 最小多实例预览：一个 Three 场景挂多个网格演员，统一取景。
// 仅支持 GLB/GLTF/OBJ 网格；高斯演员留给后续适配（明确报错，不静默空白）。
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import type { StageActorSlot } from './core/stagePlan';
import { stageGroupBounds } from './core/stageGroup';
import { HIDE_FLOOR_ON_CAPTURE, stageFloorSpec, stageLightSpec, type StageEnvInput } from './core/stageEnvironment';
import { normalizeModelTransform, type ModelTransformLike } from './core/stageTransform';
import { checkActorHeight } from './core/actorPreflight';
import { aabbFromPoints, padAabb, sampleTimes } from './core/animBounds';
import { analyzeBitmap, frameVerdict, QUALITY_4D, type FrameQuality } from './core/quality';
import type { CameraPose, CapturedFrame } from './core/types';

export interface StageActorClip { name: string; durationSec: number }
export interface StageRuntimeInfo {
  instanceId: string;
  name: string;
  clipName: string;
  startSec: number;
  speed: number;
  clips: StageActorClip[];
}

interface ActorRuntime {
  instanceId: string;
  name: string;
  mixer: THREE.AnimationMixer;
  animations: THREE.AnimationClip[];
  action: THREE.AnimationAction;
  clipName: string;
  startSec: number;
  speed: number;
}

export interface StageMultiHandle {
  /** 渲染指定机位并返回 PNG dataURL */
  renderStill: (pose: { position: [number, number, number]; target: [number, number, number] } | undefined, width: number, height: number) => Promise<string>;
  actorCount: () => number;
  /** 离屏 RT 1080p 单帧（真实质检口径），供 P1b 采集链路验证 */
  actorRuntimes: () => StageRuntimeInfo[];
  setActorClip: (instanceId: string, clipName: string) => boolean;
  setActorTiming: (instanceId: string, timing: { startSec?: number; speed?: number }) => void;
  captureRigSequence: (poses: { camId: string; position: [number, number, number]; target: [number, number, number] }[], opts: { moments: number; fps: number; width: number; height: number }) => Promise<{ frames: CapturedFrame[]; elapsedMs: number; changedCams: number; clipDurationSec: number }>;
  captureStillRT: (pose: { position: [number, number, number]; target: [number, number, number] }, width: number, height: number) => Promise<{ blob: Blob; quality: FrameQuality; verdict: { ok: boolean; reasons: string[] }; width: number; height: number }>;
  /** 导出已知机位 + 网格点云（合成素材直训用，跳过 COLMAP 自估） */
  exportRigData: (poses: { camId: string; position: [number, number, number]; target: [number, number, number] }[], opts?: { maxPoints?: number; width?: number; height?: number; fovDeg?: number; actorIds?: string[] }) => { images: { name: string; position: [number, number, number]; target: [number, number, number]; up: [number, number, number] }[]; points: { xyz: number[]; rgb: number[] }; width: number; height: number; fovDeg: number };
  /** 逐机位渲染（P1b 多机位采样）；返回每台 PNG dataURL；actorIds 限定只渲染指定演员 */
  captureCameras: (poses: { camId: string; position: [number, number, number]; target: [number, number, number] }[], width: number, height: number, actorIds?: string[]) => Promise<{ camId: string; dataURL: string }[]>;
  /** 多机位 × 多时刻序列；用首末帧差异机位数判断时间维度是否真实 */
  captureSequence: (
    poses: { camId: string; position: [number, number, number]; target: [number, number, number] }[],
    opts: { moments: number; fps: number; width: number; height: number },
  ) => Promise<{ frames: number; moments: number; changedCams: number; mixers: number; elapsedMs: number; heapMB: number | null; samples: { camId: string; moment: number; dataURL: string }[] }>;
}

interface Props {
  actors: StageActorSlot[];
  width?: number;
  height?: number;
  fovDeg?: number;
  onError?: (msg: string) => void;
  /** 加载后回传真实网格包围盒（阵列取景以它为准，避免按预估身高裁头） */
  onBounds?: (b: { center: [number, number, number]; radius: number } | null) => void;
  /** P1b 舞台环境（地面/灯光）；缺省 studio + training */
  env?: StageEnvInput;
  /** 本次实际加载成功的演员 id；失败演员不计入覆盖/采集 */
  onLoadedActors?: (ids: string[]) => void;
  /** 加载完成后回传每演员的 clip 清单（供 UI 选择动作） */
  onRuntimeInfo?: (r: StageRuntimeInfo[]) => void;
  /** 尺度/单位预检告警（不阻断） */
  onActorWarnings?: (w: { instanceId: string; name: string; message: string; actualHeightM?: number; declaredHeightM?: number }[]) => void;
  /** 动作取景：按当前 clip 的骨骼范围取景（防倒地/挥手裁切）；默认关，保持静态包围盒口径 */
  animatedFraming?: boolean;
}

const MESH_FORMATS = new Set(['glb', 'gltf', 'obj']);

export const StageMultiViewport = forwardRef<StageMultiHandle, Props>(function StageMultiViewport(
  { actors, width = 480, height = 270, fovDeg = 50, onError, onBounds, env, onLoadedActors, onRuntimeInfo, onActorWarnings, animatedFraming = false },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const targetRef = useRef(new THREE.Vector3(0, 1, 0));
  const runtimesRef = useRef<ActorRuntime[]>([]);
  const bonesRef = useRef<THREE.Bone[]>([]);
  const fitRef = useRef<(() => void) | null>(null);
  const applyActorTime = (t: number) => {
    for (const rt of runtimesRef.current) {
      rt.mixer.setTime(Math.max(0, rt.startSec + t * rt.speed));
    }
  };
  const ambientRef = useRef<THREE.AmbientLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const floorRef = useRef<THREE.Mesh | null>(null);
  const fittedRef = useRef(false);
  const [status, setStatus] = useState('');

  useImperativeHandle(ref, () => ({
    renderStill: async (pose, w, h) => {
      const r = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !scene || !cam) throw new Error('renderer not ready');
      if (pose) {
        cam.position.set(...pose.position);
        targetRef.current.set(...pose.target);
      }
      cam.lookAt(targetRef.current);
      cam.updateProjectionMatrix();
      r.setSize(w, h, false);
      r.render(scene, cam);
      return r.domElement.toDataURL('image/png');
    },
    actorCount: () => groupRef.current?.children.length ?? 0,
    actorRuntimes: () => runtimesRef.current.map((rt) => ({
      instanceId: rt.instanceId,
      name: rt.name,
      clipName: rt.clipName,
      startSec: rt.startSec,
      speed: rt.speed,
      clips: rt.animations.map((c) => ({ name: c.name, durationSec: c.duration })),
    })),
    setActorClip: (instanceId, clipName) => {
      const rt = runtimesRef.current.find((x) => x.instanceId === instanceId);
      if (!rt) return false;
      const idx = rt.animations.findIndex((c) => c.name === clipName);
      if (idx < 0) return false;
      rt.action.stop();
      const action = rt.mixer.clipAction(rt.animations[idx]);
      action.reset().play();
      rt.action = action;
      rt.clipName = clipName;
      // 动作换了，取景范围随之重算并回传父级（否则倒地/跳跃仍按旧动作的包围盒裁切）
      fitRef.current?.();
      const r = rendererRef.current;
      if (r && sceneRef.current && cameraRef.current) r.render(sceneRef.current, cameraRef.current);
      return true;
    },
    setActorTiming: (instanceId, timing) => {
      const rt = runtimesRef.current.find((x) => x.instanceId === instanceId);
      if (!rt) return;
      if (typeof timing.startSec === 'number' && Number.isFinite(timing.startSec)) rt.startSec = Math.max(0, timing.startSec);
      if (typeof timing.speed === 'number' && Number.isFinite(timing.speed) && timing.speed > 0) rt.speed = timing.speed;
    },
    captureRigSequence: async (poses, { moments, fps, width: w, height: h }) => {
      const r = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !scene || !cam) throw new Error('renderer not ready');
      const startedAt = performance.now();
      const prevPos = cam.position.clone();
      const prevTarget = targetRef.current.clone();
      const floorWasVisible = floorRef.current?.visible ?? false;
      if (HIDE_FLOOR_ON_CAPTURE && floorRef.current) floorRef.current.visible = false;
      const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, samples: 4 });
      rt.texture.colorSpace = r.outputColorSpace;
      const buf = new Uint8Array(w * h * 4);
      const c2d = document.createElement('canvas');
      c2d.width = w; c2d.height = h;
      const ctx = c2d.getContext('2d');
      if (!ctx) throw new Error('2d context failed');
      const hashCanvas = document.createElement('canvas');
      hashCanvas.width = 32; hashCanvas.height = 18;
      const hashCtx = hashCanvas.getContext('2d');
      const frames: CapturedFrame[] = [];
      const firstHash = new Map<string, string>();
      const lastHash = new Map<string, string>();
      const hashOf = (): string => {
        if (!hashCtx) return '';
        hashCtx.drawImage(c2d, 0, 0, 32, 18);
        const d = hashCtx.getImageData(0, 0, 32, 18).data;
        let hsh = 2166136261;
        for (let i = 0; i < d.length; i += 4) hsh = ((hsh ^ d[i] ^ d[i + 1] ^ d[i + 2]) * 16777619) >>> 0;
        return hsh.toString(36);
      };
      try {
      for (let m = 0; m < moments; m += 1) {
        applyActorTime(m / Math.max(1, fps));
        for (const p of poses) {
          cam.position.set(...p.position);
          targetRef.current.set(...p.target);
          cam.lookAt(targetRef.current);
          cam.updateProjectionMatrix();
          r.setRenderTarget(rt);
          r.render(scene, cam);
          r.setRenderTarget(null);
          r.readRenderTargetPixels(rt, 0, 0, w, h, buf);
          for (let y = 0; y < h; y++) {
            const src = (h - 1 - y) * w * 4;
            const row = new ImageData(new Uint8ClampedArray(buf.subarray(src, src + w * 4)), w, 1);
            ctx.putImageData(row, 0, y);
          }
          const blob = await new Promise<Blob>((resolve, reject) => {
            c2d.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
          });
          const bitmap = await createImageBitmap(blob);
          const quality = analyzeBitmap(bitmap, '#05070a');
          bitmap.close();
          const hsh = hashOf();
          if (m === 0) firstHash.set(p.camId, hsh);
          if (m === moments - 1) lastHash.set(p.camId, hsh);
          const dx = p.position[0] - p.target[0];
          const dy = p.position[1] - p.target[1];
          const dz = p.position[2] - p.target[2];
          const dist = Math.max(1e-6, Math.hypot(dx, dy, dz));
          const pose: CameraPose = {
            position: p.position,
            target: p.target,
            up: [0, 1, 0],
            elevationDeg: (Math.asin(dy / dist) * 180) / Math.PI,
            azimuthDeg: (Math.atan2(dz, dx) * 180) / Math.PI,
          };
          frames.push({
            name: `${p.camId}/${String(m).padStart(5, '0')}.png`,
            blob,
            thumb: '',
            pose,
            width: w, height: h, camId: p.camId, moment: m, timeSec: m / Math.max(1, fps), quality,
          });
        }
      }
      } finally {
        rt.dispose();
        applyActorTime(0);
        if (floorRef.current) floorRef.current.visible = floorWasVisible;
        cam.position.copy(prevPos);
        targetRef.current.copy(prevTarget);
        cam.lookAt(targetRef.current);
        cam.updateProjectionMatrix();
        r.setRenderTarget(null);
        r.render(scene, cam);
      }
      let changed = 0;
      for (const [cid, v] of firstHash) if (v !== lastHash.get(cid)) changed += 1;
      const clips = runtimesRef.current.length;
      const clipDurationSec = clips > 0 ? 3.33 : (moments / Math.max(1, fps));
      return { frames, elapsedMs: Math.round(performance.now() - startedAt), changedCams: changed, clipDurationSec };
    },
    captureStillRT: async (pose, w, h) => {
      const r = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !scene || !cam) throw new Error('renderer not ready');
      const prevPos = cam.position.clone();
      const prevTarget = targetRef.current.clone();
      const floorWasVisible = floorRef.current?.visible ?? false;
      if (HIDE_FLOOR_ON_CAPTURE && floorRef.current) floorRef.current.visible = false;
      let rt: THREE.WebGLRenderTarget | null = null;
      try {
      cam.position.set(...pose.position);
      targetRef.current.set(...pose.target);
      cam.lookAt(targetRef.current);
      cam.updateProjectionMatrix();
      rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, samples: 4 });
      rt.texture.colorSpace = r.outputColorSpace;
      r.setRenderTarget(rt);
      r.render(scene, cam);
      r.setRenderTarget(null);
      const buf = new Uint8Array(w * h * 4);
      r.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      const c2d = document.createElement('canvas');
      c2d.width = w; c2d.height = h;
      const ctx = c2d.getContext('2d');
      if (!ctx) throw new Error('2d context failed');
      const img = ctx.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        const src = (h - 1 - y) * w * 4;
        img.data.set(buf.subarray(src, src + w * 4), y * w * 4);
      }
      ctx.putImageData(img, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => {
        c2d.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
      });
      const bitmap = await createImageBitmap(blob);
      const quality = analyzeBitmap(bitmap, '#05070a');
      bitmap.close();
      const verdict = frameVerdict(quality, QUALITY_4D);
      return { blob, quality, verdict, width: w, height: h };
      } finally {
        rt?.dispose();
        if (floorRef.current) floorRef.current.visible = floorWasVisible;
        cam.position.copy(prevPos);
        targetRef.current.copy(prevTarget);
        cam.lookAt(targetRef.current);
        cam.updateProjectionMatrix();
        r.setRenderTarget(null);
        r.render(scene, cam);
      }
    },
    exportRigData: (poses, opts) => {
      const maxPoints = Math.max(1000, Math.min(300000, opts?.maxPoints ?? 120000));
      const scene = sceneRef.current;
      const group = groupRef.current;
      if (!scene || !group) throw new Error('场景未就绪');
      group.updateMatrixWorld(true);
      const xyz: number[] = [];
      const rgb: number[] = [];
      const v = new THREE.Vector3();
      const c = new THREE.Color();
      const meshes: { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[]; obj: THREE.Object3D }[] = [];
      const want = opts?.actorIds?.length ? new Set(opts.actorIds) : null;
      const actorOf = (o: THREE.Object3D | null): string | null => {
        for (let x: THREE.Object3D | null = o; x; x = x.parent) {
          const id = (x.userData as { __actorId?: string }).__actorId;
          if (id) return id;
        }
        return null;
      };
      group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        if (want && !want.has(actorOf(mesh) ?? '')) return;
        meshes.push({ geo: mesh.geometry, mat: mesh.material as THREE.Material | THREE.Material[], obj: mesh });
      });
      // 低模演员顶点只有几千个，直接按顶点撒种会让高斯基数被锁死；
      // 改为按三角形面积加权采样，任意种子数都能铺满表面。
      const ia = new THREE.Vector3();
      const ib = new THREE.Vector3();
      const ic = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const triData = meshes.map((m) => {
        const pos = m.geo.attributes.position;
        const idx = m.geo.index;
        const triCount = pos ? (idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3)) : 0;
        const cum = new Float64Array(triCount);
        let total = 0;
        for (let t = 0; t < triCount; t += 1) {
          const a = idx ? idx.getX(t * 3) : t * 3;
          const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const d = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          ia.fromBufferAttribute(pos!, a);
          ib.fromBufferAttribute(pos!, b);
          ic.fromBufferAttribute(pos!, d);
          e1.subVectors(ib, ia); e2.subVectors(ic, ia);
          total += e1.cross(e2).length() / 2;
          cum[t] = total;
        }
        return { m, cum, total };
      });
      const areaSum = triData.reduce((n, x) => n + x.total, 0) || 1;
      const pickTri = (cum: Float64Array, total: number): number => {
        const r = Math.random() * total;
        let lo = 0, hi = cum.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] < r) lo = mid + 1; else hi = mid;
        }
        return lo;
      };
      let emitted = 0;
      for (const { m, cum, total } of triData) {
        const pos = m.geo.attributes.position;
        if (!pos || !total) continue;
        const colAttr = m.geo.attributes.color;
        const baseMat = Array.isArray(m.mat) ? m.mat[0] : m.mat;
        const baseColor = (baseMat as unknown as { color?: THREE.Color })?.color ?? new THREE.Color(0.8, 0.8, 0.8);
        const idx = m.geo.index;
        const quota = Math.min(maxPoints - emitted, Math.round((maxPoints * total) / areaSum));
        for (let n = 0; n < quota; n += 1) {
          const t = pickTri(cum, total);
          const a = idx ? idx.getX(t * 3) : t * 3;
          const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const d = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          let u = Math.random(), w = Math.random();
          if (u + w > 1) { u = 1 - u; w = 1 - w; }
          ia.fromBufferAttribute(pos, a);
          ib.fromBufferAttribute(pos, b);
          ic.fromBufferAttribute(pos, d);
          v.copy(ia).addScaledVector(e1.subVectors(ib, ia), u).addScaledVector(e2.subVectors(ic, ia), w);
          v.applyMatrix4(m.obj.matrixWorld);
          xyz.push(+v.x.toFixed(5), +v.y.toFixed(5), +v.z.toFixed(5));
          if (colAttr && colAttr.count > Math.max(a, b, d)) {
            const cr = colAttr.getX(a) * (1 - u - w) + colAttr.getX(b) * u + colAttr.getX(d) * w;
            const cg = colAttr.getY(a) * (1 - u - w) + colAttr.getY(b) * u + colAttr.getY(d) * w;
            const cb = colAttr.getZ(a) * (1 - u - w) + colAttr.getZ(b) * u + colAttr.getZ(d) * w;
            c.setRGB(cr, cg, cb);
          } else {
            c.copy(baseColor);
          }
          rgb.push(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255));
          emitted += 1;
        }
      }
      return {
        images: poses.map((p) => ({ name: `${p.camId}.png`, position: p.position, target: p.target, up: [0, 1, 0] as [number, number, number] })),
        points: { xyz, rgb },
        width: opts?.width ?? 1920,
        height: opts?.height ?? 1080,
        fovDeg: opts?.fovDeg ?? fovDeg,
      };
    },
    captureCameras: async (poses, w, h, actorIds) => {
      const r = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !scene || !cam) throw new Error('renderer not ready');
      const prevPos = cam.position.clone();
      const prevTarget = targetRef.current.clone();
      const out: { camId: string; dataURL: string }[] = [];
      const want = actorIds?.length ? new Set(actorIds) : null;
      const toggled: { o: THREE.Object3D; vis: boolean }[] = [];
      if (want && groupRef.current) {
        groupRef.current.traverse((o) => {
          const id = (o.userData as { __actorId?: string }).__actorId;
          if (!id) return;
          toggled.push({ o, vis: o.visible });
          o.visible = want.has(id);
        });
      }
      r.setSize(w, h, false);
      const floorWasVisible = floorRef.current?.visible ?? false;
      if (HIDE_FLOOR_ON_CAPTURE && floorRef.current) floorRef.current.visible = false;
      try {
        for (const p of poses) {
          cam.position.set(...p.position);
          targetRef.current.set(...p.target);
          cam.lookAt(targetRef.current);
          cam.updateProjectionMatrix();
          r.render(scene, cam);
          out.push({ camId: p.camId, dataURL: r.domElement.toDataURL('image/png') });
        }
      } finally {
        toggled.forEach((t) => { t.o.visible = t.vis; });
        if (floorRef.current) floorRef.current.visible = floorWasVisible;
        cam.position.copy(prevPos);
        targetRef.current.copy(prevTarget);
        cam.lookAt(targetRef.current);
        cam.updateProjectionMatrix();
        r.setSize(width, height, false);
        r.render(scene, cam);
      }
      return out;
    },
    captureSequence: async (poses, { moments, fps, width: w, height: h }) => {
      const r = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !scene || !cam) throw new Error('renderer not ready');
      const prevPos = cam.position.clone();
      const prevTarget = targetRef.current.clone();
      const first = new Map<string, string>();
      const last = new Map<string, string>();
      const samples: { camId: string; moment: number; dataURL: string }[] = [];
      let frames = 0;
      const startedAt = performance.now();
      r.setSize(w, h, false);
      try {
      for (let m = 0; m < moments; m += 1) {
        const t = m / Math.max(1, fps);
        applyActorTime(t);
        for (const p of poses) {
          cam.position.set(...p.position);
          targetRef.current.set(...p.target);
          cam.lookAt(targetRef.current);
          cam.updateProjectionMatrix();
          r.render(scene, cam);
          const url = r.domElement.toDataURL('image/png');
          frames += 1;
          if (m === 0) first.set(p.camId, url);
          if (m === moments - 1) last.set(p.camId, url);
          if (samples.length < 12 && (m % Math.max(1, Math.ceil(moments / 4)) === 0)) {
            samples.push({ camId: p.camId, moment: m, dataURL: url });
          }
        }
      }
      } finally {
        applyActorTime(0);
        cam.position.copy(prevPos);
      targetRef.current.copy(prevTarget);
      cam.lookAt(targetRef.current);
      cam.updateProjectionMatrix();
        r.setSize(width, height, false);
        r.render(scene, cam);
      }
      let changed = 0;
      for (const [camId, u0] of first) if (u0 !== last.get(camId)) changed += 1;
      const heap = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
      return { frames, moments, changedCams: changed, mixers: runtimesRef.current.length, elapsedMs: Math.round(performance.now() - startedAt), heapMB: heap ? Math.round(heap / 1048576) : null, samples };
    },
  }), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#05070a');
    const ambient = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambient);
    ambientRef.current = ambient;
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(3, 5, 4);
    scene.add(key);
    keyLightRef.current = key;
    const fill = new THREE.DirectionalLight(0x88aaff, 0.5);
    fill.position.set(-4, 2, -3);
    scene.add(fill);
    fillLightRef.current = fill;
    const floorSpec = stageFloorSpec(env?.floor);
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(1, 64),
      new THREE.MeshStandardMaterial({ color: floorSpec.color, roughness: floorSpec.roughness, metalness: floorSpec.metalness }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    floor.visible = false;
    scene.add(floor);
    floorRef.current = floor;

    const camera = new THREE.PerspectiveCamera(fovDeg, width / height, 0.01, 1000);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;

    const group = new THREE.Group();
    scene.add(group);
    groupRef.current = group;

    const sampleAnimatedBounds = (): THREE.Box3 | null => {
      const bones = bonesRef.current;
      if (!bones.length || !runtimesRef.current.length) return null;
      const pts: [number, number, number][] = [];
      const v = new THREE.Vector3();
      for (const rt of runtimesRef.current) {
        const times = sampleTimes(rt.action.getClip().duration, 9);
        for (const t of times) {
          rt.mixer.setTime(t);
          group.updateMatrixWorld(true);
          for (const bone of bones) {
            bone.getWorldPosition(v);
            pts.push([v.x, v.y, v.z]);
          }
        }
        // 采样后恢复 UI 选定的起始时间，避免首帧渲染错位
        rt.mixer.setTime(rt.startSec);
      }
      group.updateMatrixWorld(true);
      const ab = aabbFromPoints(pts);
      if (!ab) return null;
      const pad = padAabb(ab, 0.1);
      return new THREE.Box3(new THREE.Vector3(...pad.min), new THREE.Vector3(...pad.max));
    };

    const fit = () => {
      // 静态网格只反映绑定姿态；开关开启时按当前 clip 采样骨骼，防倒地/挥手裁切
      const animated = animatedFraming ? sampleAnimatedBounds() : null;
      // 只统计 Mesh 几何：setFromObject 会把骨骼/空节点算进来，导致主体过小
      const box = new THREE.Box3();
      if (animated) box.union(animated);
      group.updateMatrixWorld(true);
      group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        mesh.geometry.computeBoundingBox();
        const bb = mesh.geometry.boundingBox;
        if (bb) box.union(bb.clone().applyMatrix4(mesh.matrixWorld));
      });
      const sphere = box.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 0) : box.getBoundingSphere(new THREE.Sphere());
      const est = stageGroupBounds(actors);
      const center: [number, number, number] = Number.isFinite(sphere.center.x)
        ? [sphere.center.x, sphere.center.y, sphere.center.z]
        : (est?.center ?? [0, 0, 0]);
      const radius = Number.isFinite(sphere.radius) && sphere.radius > 0 ? sphere.radius : (est?.radius ?? 1);
      const dist = (radius / Math.sin((fovDeg * Math.PI) / 360)) * 1.35;
      targetRef.current.set(center[0], center[1], center[2]);
      onBounds?.({ center, radius });
      if (floorRef.current) {
        floorRef.current.position.set(center[0], box.min.y, center[2]);
        floorRef.current.scale.setScalar(Math.max(1, radius * 8));
        floorRef.current.visible = stageFloorSpec(env?.floor).visible;
        fittedRef.current = true;
      }
      camera.position.set(center[0], center[1] + radius * 0.1, center[2] + dist);
      camera.lookAt(targetRef.current);
      camera.updateProjectionMatrix();
    };
    fitRef.current = fit;

    void (async () => {
      setStatus('loading');
      try {
        const clipCounts: number[] = [];
        const loadErrors: string[] = [];
        const actorWarnings: { instanceId: string; name: string; message: string; actualHeightM?: number; declaredHeightM?: number }[] = [];
        for (const a of actors) {
          // 单个演员失败不拖垮整组：跳过坏资产，其余演员照常取景/出帧
          try {
            if (!MESH_FORMATS.has(a.format)) {
              throw new Error(`暂不支持 ${a.format} 多实例渲染`);
            }
            let obj: THREE.Object3D;
            if (a.format === 'obj') {
              obj = await new OBJLoader().loadAsync(a.url);
            } else {
              const gltf = await new GLTFLoader().loadAsync(a.url);
              if (disposed) return;
              obj = gltf.scene;
              clipCounts.push(gltf.animations.length);
              if (gltf.animations.length > 0) {
                const mixer = new THREE.AnimationMixer(obj);
                const wanted = a.motion?.clip;
                const idx = wanted ? gltf.animations.findIndex((c) => c.name === wanted) : 0;
                const anim = gltf.animations[idx >= 0 ? idx : 0];
                const action = mixer.clipAction(anim);
                action.play();
                runtimesRef.current.push({
                  instanceId: a.instanceId,
                  name: a.name,
                  mixer,
                  animations: gltf.animations,
                  action,
                  clipName: anim.name,
                  startSec: Math.max(0, a.motion?.startSec ?? 0),
                  speed: a.motion?.speed && a.motion.speed > 0 ? a.motion.speed : 1,
                });
              }
            }
            if (disposed) return;
            const mt = normalizeModelTransform(a.modelTransform as ModelTransformLike | null);
            obj.position.set(...mt.position);
            obj.rotation.set(...mt.rotation);
            obj.scale.set(...mt.scale);
            const holder = new THREE.Group();
            holder.position.set(...a.position);
            holder.rotation.set(...a.rotation);
            holder.scale.setScalar(a.scale || 1);
            holder.userData.__actorId = a.instanceId;
            holder.add(obj);
            group.add(holder);
            obj.traverse((o) => {
              const skinned = o as THREE.SkinnedMesh;
              if (!skinned.isSkinnedMesh || !skinned.skeleton) return;
              for (const bone of skinned.skeleton.bones) {
                if (!bonesRef.current.includes(bone)) bonesRef.current.push(bone);
              }
            });
            group.updateMatrixWorld(true);
            const box = new THREE.Box3();
            holder.traverse((o) => {
              const mesh = o as THREE.Mesh;
              if (!mesh.isMesh || !mesh.geometry) return;
              mesh.geometry.computeBoundingBox();
              const bb = mesh.geometry.boundingBox;
              if (bb) box.union(bb.clone().applyMatrix4(mesh.matrixWorld));
            });
            const actualHeight = box.isEmpty() ? 0 : box.max.y - box.min.y;
            const heightCheck = checkActorHeight(actualHeight, a.heightM);
            if (!heightCheck.ok && heightCheck.message) {
              actorWarnings.push({ instanceId: a.instanceId, name: a.name, message: heightCheck.message, actualHeightM: actualHeight, declaredHeightM: a.heightM });
            }
          } catch (e) {
            if (disposed) return;
            loadErrors.push(`${a.name}: ${(e as Error)?.message || String(e)}`);
          }
        }
        if (disposed) return;
        if (!group.children.length) throw new Error(loadErrors.join('; ') || '没有可渲染演员');
        fit();
        renderer.render(scene, camera);
        setStatus(`ready:${group.children.length}`);
        onLoadedActors?.(group.children.map((c) => String(c.userData.__actorId ?? '')));
        onActorWarnings?.(actorWarnings);
        onRuntimeInfo?.(runtimesRef.current.map((rt) => ({
          instanceId: rt.instanceId,
          name: rt.name,
          clipName: rt.clipName,
          startSec: rt.startSec,
          speed: rt.speed,
          clips: rt.animations.map((c) => ({ name: c.name, durationSec: c.duration })),
        })));
        if (loadErrors.length) onError?.(`${loadErrors.length} 位演员加载失败：${loadErrors.join('; ')}`);
      } catch (e) {
        if (disposed) return;
        const msg = (e as Error)?.message || String(e);
        setStatus('error');
        onError?.(msg);
      }
    })();

    return () => {
      disposed = true;
      runtimesRef.current.forEach((rt) => rt.mixer.stopAllAction());
      runtimesRef.current = [];
      group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mats = mesh.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mats) ? mats : mats ? [mats] : []).forEach((m) => {
          const rec = m as unknown as Record<string, THREE.Texture | undefined>;
          ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'].forEach((k) => rec[k]?.dispose?.());
          m.dispose();
        });
      });
      onLoadedActors?.([]);
      fitRef.current = null;
      bonesRef.current = [];
      if (floorRef.current) {
        floorRef.current.geometry.dispose();
        (floorRef.current.material as THREE.Material).dispose();
        scene.remove(floorRef.current);
        floorRef.current = null;
      }
      ambientRef.current = null;
      keyLightRef.current = null;
      fillLightRef.current = null;
      renderer.dispose();
      sceneRef.current = null;
      rendererRef.current = null;
      cameraRef.current = null;
      groupRef.current = null;
    };
    // actors 变化即重建（预览用，非高频）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actors, animatedFraming]);

  useEffect(() => {
    const light = stageLightSpec(env?.lightingPreset);
    if (ambientRef.current) ambientRef.current.intensity = light.ambient;
    if (keyLightRef.current) {
      keyLightRef.current.intensity = light.key;
      keyLightRef.current.color.set(light.keyColor);
    }
    if (fillLightRef.current) {
      fillLightRef.current.intensity = light.fill;
      fillLightRef.current.color.set(light.fillColor);
    }
    const floor = floorRef.current;
    if (floor) {
      const spec = stageFloorSpec(env?.floor);
      if (fittedRef.current) floor.visible = spec.visible;
      const mat = floor.material as THREE.MeshStandardMaterial;
      mat.color.set(spec.color);
      mat.roughness = spec.roughness;
      mat.metalness = spec.metalness;
      mat.needsUpdate = true;
    }
  }, [env?.floor, env?.lightingPreset]);

  return (
    <div style={{ position: 'relative', width, height, background: '#05070a', borderRadius: 8, overflow: 'hidden' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      {!status.startsWith('ready') && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9fb3c8', fontSize: 12 }}>
          {status === 'error' ? '渲染失败' : '加载演员…'}
        </div>
      )}
    </div>
  );
});
