/**
 * SparkLodDemo —— Spark 2.x 渐进加载验证页（2026-09-24）
 *
 * ★ 本页已改为复用产品级共享模块 `components/3d/utils/pointCloudSkeleton.ts`
 *   （与 Base3DViewer 主链路 / ModelLoader .splat 分支同一条管线）——
 *   在这里验证通过的行为，就是主链路的行为。此前页内自带解析器已删除
 *   （其 props[字节偏移] 取 getter 的 bug 由共享模块的单测抓出并修复）。
 *
 * 验证点：骨架先行（毫秒级轮廓）→ 泼溅交叉淡化接管 → LoD 后台细化；LoD on/off 对照；翻转测试。
 * 用法：/test/spark-lod-demo —— 预设 URL 走 vite 代理 `/models/*` → 后端静态服务（根 models/）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SplatFileType, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { SmartCenteringEngine } from '../../components/3d/engines/SmartCenteringEngine';
import { animateCameraTo, boxesSimilar, loadGaussianProgressive, type PointCloudSkeleton } from '../../components/3d/utils/pointCloudSkeleton';

/** 预设素材（走 /models 代理 → 根 models/；从小到大覆盖典型场景） */
const PRESETS: Array<{ label: string; url: string; size: string }> = [
  { label: '小猫 47M', url: '/models/cat-new.ply', size: '47M' },
  { label: '场景 76M', url: '/models/scene.ply', size: '76M' },
  { label: '大场景 435M', url: '/models/4aa7e495_output.ply', size: '435M' },
];

type LogLine = { t: string; msg: string };

/** 模型库条目（GET /api/v1/models/public，免鉴权） */
interface LibModel {
  id: string;
  name: string;
  format: string;
  model_url: string;
  thumbnail_url: string | null;
  file_size: number;
}

const FORMAT_COLORS: Record<string, string> = {
  ply: '#8a6ff0', splat: '#36cfc9', spz: '#f59e0b', sog: '#5b8cff',
  rad: '#f87171', ksplat: '#94a3b8', glb: '#4ade80', gltf: '#4ade80',
};

/** 行级日志（带相对时间戳，ms 精度——验证"首帧可见时间"的关键读数） */
function useLog() {
  const [lines, setLines] = useState<LogLine[]>([]);
  const t0Ref = useRef<number>(performance.now());
  const log = useCallback((msg: string) => {
    const t = `${((performance.now() - t0Ref.current) / 1000).toFixed(2)}s`;
    setLines((prev) => [...prev.slice(-80), { t, msg }]);
  }, []);
  const reset = useCallback(() => {
    t0Ref.current = performance.now();
    setLines([]);
  }, []);
  return { lines, log, reset };
}

export default function SparkLodDemo() {
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const sparkRef = useRef<SparkRenderer | null>(null);
  const splatRef = useRef<SplatMesh | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const rafRef = useRef(0);
  /** ★ 加载序号令牌：React 18 StrictMode 下 effect 双执行，旧加载完成后必须自弃（项目既有教训） */
  const loadSeqRef = useRef(0);
  /** ★ 骨架点云（渐进解析期显示，交叉淡化自毁） */
  const skeletonRef = useRef<PointCloudSkeleton | null>(null);
  /** ★ 翻转计数（测试态：只影响当前画布对象，不写数据库/模型库） */
  const flipCountRef = useRef(0);
  /** ★ 模型视觉中心（翻转的旋转枢轴——绕原点转会让模型甩出视野，实测教训） */
  const pivotRef = useRef(new THREE.Vector3(0, 0, 0));

  const [url, setUrl] = useState(PRESETS[0].url);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [fps, setFps] = useState(0);
  const [splatCount, setSplatCount] = useState<number | null>(null);
  const { lines, log, reset } = useLog();
  /** ★ 模型库（右侧面板）：随时点选库里任意格式的模型做渲染体验测试 */
  const [libModels, setLibModels] = useState<LibModel[]>([]);

  // 拉取模型库（公开接口免鉴权；只留高斯族 + glb，点选即测）
  useEffect(() => {
    fetch('/api/v1/models/public?page=1&page_size=100')
      .then((r) => r.json())
      .then((j) => {
        const list: LibModel[] = (j?.data ?? []).filter((m: LibModel) =>
          ['ply', 'splat', 'spz', 'sog', 'rad', 'ksplat', 'glb', 'gltf'].includes((m.format || '').toLowerCase()),
        );
        setLibModels(list);
      })
      .catch(() => { /* 模型库拉取失败不阻塞 demo（可手输 URL） */ });
  }, []);

  // ── 场景初始化（一次）：渲染器 / 相机 / Spark / 网格 / 渲染循环 ──
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(mount.clientWidth || 800, mount.clientHeight || 600);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d0f16);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(50, mount.clientWidth / Math.max(1, mount.clientHeight), 0.05, 2000);
    camera.position.set(0, 1.2, 2.5);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.4, 0);
    controls.update();
    controlsRef.current = controls;

    const spark = new SparkRenderer({ renderer });
    sparkRef.current = spark;
    scene.add(spark);
    // ★ 不放地面网格（用户要求：纯测试技术效果，网格面板干扰观察）

    let frames = 0;
    let last = performance.now();
    const loop = () => {
      rafRef.current = requestAnimationFrame(loop);
      // ★ 权威用法（Base3DViewer:1630 同款）：必须传 scene —— 缺 scene 会每帧抛「No next accumulator」
      spark.update({ scene, camera });
      renderer.render(scene, camera);
      controls.update();
      frames += 1;
      const now = performance.now();
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
    };
    rafRef.current = requestAnimationFrame(loop);

    const onResize = () => {
      if (!mount) return;
      camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(rafRef.current);
      controls.dispose();
      spark.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  /** 应用当前翻转态（测试态）：绕视觉中心旋转 → rotation.z = π×n，position = pivot − R·pivot */
  const applyFlip = useCallback((obj: THREE.Object3D | null) => {
    if (!obj) return;
    const n = ((flipCountRef.current % 2) + 2) % 2;   // 只区分正/反（0 或 1 个 π）
    obj.rotation.z = Math.PI * n;
    const pivot = pivotRef.current;
    obj.position.set(pivot.x - (n ? -pivot.x : pivot.x), pivot.y - (n ? -pivot.y : pivot.y), 0);
  }, []);

  /** ★ 一键翻转 180°（测试用，不写数据库、不改模型库） */
  const flipModel = useCallback(() => {
    flipCountRef.current += 1;
    applyFlip(splatRef.current);
    applyFlip(skeletonRef.current?.points ?? null);
    log(`↻ 已翻转 180°（第 ${flipCountRef.current} 次；绕模型视觉中心，仅本次画布测试态，不落库）`);
  }, [applyFlip, log]);

  /** 清理当前 SplatMesh + 骨架点云 */
  const clearAll = useCallback(() => {
    const scene = sceneRef.current;
    if (scene && splatRef.current) {
      scene.remove(splatRef.current);
      try { splatRef.current.dispose(); } catch { /* ignore */ }
      splatRef.current = null;
    }
    skeletonRef.current?.disposeNow();
    skeletonRef.current = null;
  }, []);

  /** ★ 用实时包围盒取景。平坦场景自动抬仰角。 */
  const fitCameraToBox = useCallback(async (box: THREE.Box3, tag: string) => {
    const canvas = rendererRef.current?.domElement;
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    if (!canvas || !cam || !controls) return;
    for (let i = 0; i < 30 && canvas.clientWidth === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));   // 等画布有尺寸（aspect=NaN 会取景错）
    }
    const fit = SmartCenteringEngine.calculateFit(new THREE.Object3D(), canvas, {
      margin: 1.6, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true,
      boundsOverride: box,   // ★ 字节流解析的真实盒（最可靠）
    });
    // 平坦场景（高 << 水平跨度）：仰角抬到 ~38°，避免"细线"贴边视角
    const size = box.getSize(new THREE.Vector3());
    const hMax = Math.max(size.x, size.z);
    if (size.y > 0 && size.y < hMax * 0.35) {
      const dir = fit.cameraPosition.clone().sub(fit.modelCenter);
      const horiz = Math.hypot(dir.x, dir.z);
      if (horiz > 1e-6) {
        const dist = dir.length();
        dir.y = Math.tan(THREE.MathUtils.degToRad(38)) * horiz;
        dir.setLength(dist);
        fit.cameraPosition.copy(fit.modelCenter).add(dir);
        log('平坦场景：仰角自动抬到 ~38°');
      }
    }
    // ★ 相机动画飞向取景点（700ms）：取景框变化不再表现为"模型坐标跳了"（用户实测反馈）
    animateCameraTo(cam, controls, fit.cameraPosition, fit.modelCenter, 700);
    pivotRef.current.copy(fit.modelCenter);   // 翻转枢轴 = 视觉中心
    const s = box.getSize(new THREE.Vector3());
    log(`${tag}：尺寸 (${s.x.toFixed(2)}, ${s.y.toFixed(2)}, ${s.z.toFixed(2)})，中心 (${fit.modelCenter.x.toFixed(2)}, ${fit.modelCenter.y.toFixed(2)}, ${fit.modelCenter.z.toFixed(2)})`);
  }, [log]);

  /** 加载模型：共享渐进管线（与主链路同源）→ 骨架先行 → 泼溅接管。
   *  ★ 刻意不用运行时 lod（实测：建树阻塞接管 ~20s/193 万点，且帧率无可测收益）——
   *    泼溅级渐进细化走 .RAD 离线路线（方案 P2）。 */
  const loadModel = useCallback(async (targetUrl: string) => {
    clearAll();
    setSplatCount(null);
    setLoading(true);
    setProgress(0);
    reset();
    log(`开始加载 ${targetUrl}`);
    const t0 = performance.now();
    const seq = ++loadSeqRef.current;

    try {
      let lastBox: THREE.Box3 | null = null;
      let earlyFitBox: THREE.Box3 | null = null;
      const prog = await loadGaussianProgressive(targetUrl, {
        onProgress: (p) => {
          if (seq !== loadSeqRef.current) return;
          setProgress(p);
        },
        onSkeleton: (sk) => {
          if (seq !== loadSeqRef.current) return;
          if (!sk) {
            // 骨架退场（交叉淡化开始）：完整盒与早取景盒**相近就不再二次取景**（避免坐标跳变感知）
            skeletonRef.current = null;
            if (lastBox && !lastBox.isEmpty() && (!earlyFitBox || !boxesSimilar(earlyFitBox, lastBox))) {
              void fitCameraToBox(lastBox, '自动取景（完整盒）');
            }
            return;
          }
          applyFlip(sk.points);
          sceneRef.current?.add(sk.points);
          skeletonRef.current = sk;
          log(`⚡ 骨架先行：${(sk.parsedCount / 10000).toFixed(1)} 万点缓冲已建，边下边充实上屏`);
          // 轮询：解析达 30%（或 ≥3 万点）早取景——点序空间偏斜的文件越晚取越准
          const iv = window.setInterval(() => {
            if (skeletonRef.current !== sk) { window.clearInterval(iv); return; }
            if (sk.parsedCount === 0) return;
            lastBox = sk.getBBox().clone();
            setSplatCount(sk.parsedCount);
            const need = sk.totalCount > 0 ? Math.max(30000, Math.floor(sk.totalCount * 0.3)) : 30000;
            if (!earlyFitBox && sk.parsedCount >= need && !sk.getBBox().isEmpty()) {
              earlyFitBox = sk.getBBox().clone();
              void fitCameraToBox(earlyFitBox, '骨架自动取景');
            }
          }, 250);
        },
        fileType: /\.splat$/i.test(targetUrl) ? (SplatFileType.SPLAT as never) : undefined,
      });
      if (seq !== loadSeqRef.current) return;

      const splat = prog.model as unknown as SplatMesh;
      applyFlip(splat);                    // 翻转态延续到泼溅网格
      splatRef.current = splat;
      sceneRef.current?.add(splat);

      const packed = splat.packedSplats as unknown as { getNumSplats?: () => number } | undefined;
      const packedCount = packed?.getNumSplats?.() ?? 0;
      if (packedCount > 0) setSplatCount(packedCount);
      setLoading(false);
      setProgress(100);
      log(`✅ 泼溅接管（全程 ${((performance.now() - t0) / 1000).toFixed(2)}s，骨架已交叉淡化）${prog.skeletonUsed ? '' : '（未走骨架：小文件/布局不支持）'}`);
      if (!lastBox) log('（无可靠包围盒：保持默认机位，可用鼠标导航寻找模型）');
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      log(`❌ 加载失败：${(e as Error).message}`);
      setLoading(false);
    }
  }, [applyFlip, clearAll, fitCameraToBox, log, reset]);

  /** 首次自动加载默认预设（★ StrictMode 双执行守卫：didInitRef 只放行一次，清理函数不重置） */
  const didInitRef = useRef(false);
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    void loadModel(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ display: 'flex', height: '100vh', background: '#0d0f16', color: '#dfe3ee', fontFamily: 'ui-sans-serif, system-ui' }}>
      {/* 控制栏 */}
      <div style={{ width: 320, flex: '0 0 320px', padding: 16, overflowY: 'auto', borderRight: '1px solid #232738' }}>
        <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Spark 2.x 渐进加载验证 Demo</h2>
        <p style={{ fontSize: 11, color: '#8a90a3', margin: '0 0 12px' }}>
          「骨架先行 → 泼溅接管」：下载中边解析边上屏（毫秒级真实轮廓），Spark 就绪后交叉淡化接管。
          骨架与主链路共用 pointCloudSkeleton 模块；spark@2.2.0。
        </p>

        <div style={{ fontSize: 12, marginBottom: 10 }}>
          <div style={{ color: '#8a90a3', marginBottom: 4 }}>预设素材（/models 代理）</div>
          {PRESETS.map((p) => (
            <button
              key={p.url}
              onClick={() => { setUrl(p.url); void loadModel(p.url); }}
              style={{
                display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, padding: '6px 10px',
                borderRadius: 6, border: url === p.url ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                background: url === p.url ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee', cursor: 'pointer',
              }}
            >
              {p.label} <span style={{ color: '#8a90a3', fontSize: 11 }}>({p.size})</span>
            </button>
          ))}
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="或输入任意 /models/xxx.ply"
            style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '6px 8px', borderRadius: 6, border: '1px solid #2a2f42', background: '#161927', color: '#dfe3ee', fontSize: 12 }}
          />
        </div>

        {/* ★ 进度条（用户要求）：下载/构建阶段可视化 */}
        {loading && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#8a90a3', marginBottom: 4 }}>
              <span>{progress >= 100 ? '泼溅构建中…' : '下载 / 骨架充实中…'}</span>
              <span>{progress}%</span>
            </div>
            <div style={{ height: 6, background: '#232738', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${progress}%`, background: 'linear-gradient(90deg,#5b7cfa,#8a9df0)', transition: 'width .15s linear' }} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <button
            onClick={() => void loadModel(url)}
            disabled={loading}
            style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#5b7cfa', color: '#fff', cursor: loading ? 'wait' : 'pointer' }}
          >
            {loading ? '加载中…' : '重新加载'}
          </button>
          <button
            onClick={flipModel}
            title="测试态翻转：只影响当前画布显示，不写数据库、不改模型库"
            style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid #f59e0b', background: 'rgba(245,158,11,.12)', color: '#f59e0b', cursor: 'pointer' }}
          >
            ↻ 翻转 180°
          </button>
          {loading && <span style={{ color: '#8a90a3' }}>{progress}%</span>}
        </div>

        {/* 读数区 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
          <div style={{ background: '#161927', borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 10, color: '#8a90a3' }}>FPS</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: fps >= 45 ? '#4ade80' : fps >= 25 ? '#facc15' : '#f87171' }}>{fps}</div>
          </div>
          <div style={{ background: '#161927', borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 10, color: '#8a90a3' }}>Splats</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{splatCount != null ? `${(splatCount / 10000).toFixed(1)}万` : '—'}</div>
          </div>
        </div>

        {/* 阶段日志 */}
        <div style={{ background: '#0f1119', borderRadius: 8, padding: 8, fontSize: 11, lineHeight: 1.7, maxHeight: 320, overflowY: 'auto', fontFamily: 'ui-monospace, monospace' }}>
          {lines.length === 0 && <span style={{ color: '#8a90a3' }}>日志将在这里出现…</span>}
          {lines.map((l, i) => (
            <div key={i}><span style={{ color: '#5b7cfa' }}>[{l.t}]</span> {l.msg}</div>
          ))}
        </div>
      </div>

      {/* 画布 */}
      <div ref={mountRef} style={{ flex: 1, minWidth: 0, position: 'relative' }} />

      {/* ★ 模型库面板（对标标注编辑器右侧模型数据栏）：随时点选不同格式模型测渲染体验 */}
      <div style={{ width: 252, flex: '0 0 252px', padding: 12, overflowY: 'auto', borderLeft: '1px solid #232738' }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
          模型库 <span style={{ color: '#8a90a3', fontSize: 11, fontWeight: 400 }}>（点击加载测试）</span>
        </div>
        {libModels.length === 0 && (
          <div style={{ fontSize: 11, color: '#8a90a3' }}>库为空或接口不可达（可左侧手输 URL）</div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {libModels.map((m) => {
            const fmt = (m.format || '').toLowerCase();
            const active = url === m.model_url;
            return (
              <button
                key={m.id}
                onClick={() => { setUrl(m.model_url); void loadModel(m.model_url); }}
                style={{
                  textAlign: 'left', padding: 0, overflow: 'hidden', borderRadius: 8,
                  border: active ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                  background: '#161927', color: '#dfe3ee', cursor: 'pointer', position: 'relative',
                }}
              >
                <div style={{ height: 64, background: '#0f1119', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                  {m.thumbnail_url ? (
                    <img src={m.thumbnail_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <span style={{ fontSize: 20, fontWeight: 700, color: FORMAT_COLORS[fmt] ?? '#8a90a3' }}>
                      {(fmt || '?').toUpperCase()}
                    </span>
                  )}
                </div>
                <div style={{ padding: '6px 8px' }}>
                  <div style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={m.name}>
                    {m.name}
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 3, alignItems: 'center' }}>
                    <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 3, background: 'rgba(91,124,250,.16)', color: FORMAT_COLORS[fmt] ?? '#8a90a3' }}>
                      {fmt || '?'}
                    </span>
                    <span style={{ fontSize: 9, color: '#8a90a3' }}>
                      {m.file_size > 0 ? `${(m.file_size / 1048576).toFixed(m.file_size >= 1048576 ? 0 : 1)}M` : ''}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
