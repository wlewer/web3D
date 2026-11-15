// 验证 engine-core.js（项目渲染技术移植）的逻辑正确性
require('d:/HBuilderProjects/web3D/mobile-apps/capacitor-app/www/engine-core.js');
const EC = globalThis.EngineCore;

let pass = 0, fail = 0;
function eq(actual, expected, msg) {
  if (actual === expected) { pass++; }
  else { fail++; console.log(`  ✗ ${msg}: got ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`); }
}

// ── detectModelFormat ──
eq(EC.detectModelFormat('a.spz'), 'spz', 'detect spz');
eq(EC.detectModelFormat('a.splat'), 'splat', 'detect splat');
eq(EC.detectModelFormat('a.ply'), 'ply', 'detect ply');
eq(EC.detectModelFormat('a.ksplat'), 'ksplat', 'detect ksplat');
eq(EC.detectModelFormat('a.glb'), 'glb', 'detect glb');
eq(EC.detectModelFormat('a.gltf'), 'gltf', 'detect gltf');
eq(EC.detectModelFormat('a.obj'), 'obj', 'detect obj');
eq(EC.detectModelFormat('a.stl'), 'stl', 'detect stl');
eq(EC.detectModelFormat('a.unknown'), 'unknown', 'detect unknown');

// ── selectBestEngine（与项目 formatDetector 一致） ──
eq(EC.selectBestEngine('spz', null, 'medium'), 'playcanvas', 'spz→playcanvas');
eq(EC.selectBestEngine('splat', null, 'medium'), 'playcanvas', 'splat→playcanvas');
eq(EC.selectBestEngine('ply', 10 * 1024 * 1024, 'medium'), 'spark', 'ply小→spark');
eq(EC.selectBestEngine('ply', 600 * 1024 * 1024, 'medium'), 'iframe', 'ply巨型→iframe');
eq(EC.selectBestEngine('glb', null, 'medium'), 'threepipe', 'glb→threepipe');
eq(EC.selectBestEngine('obj', null, 'medium'), 'threepipe', 'obj→threepipe');
eq(EC.selectBestEngine('stl', null, 'low'), 'iframe', 'stl低端→iframe');
eq(EC.selectBestEngine('ksplat', null, 'high'), 'mkkellogg', 'ksplat→mkkellogg');
eq(EC.selectBestEngine('unknown', null, 'medium'), 'iframe', 'unknown→iframe');

// ── pickOfflineViewer（离线路由） ──
eq(EC.pickOfflineViewer('spz'), 'viewer.html', 'spz→viewer.html');
eq(EC.pickOfflineViewer('ply'), 'viewer.html', 'ply→viewer.html');
eq(EC.pickOfflineViewer('glb'), 'mesh-viewer.html', 'glb→mesh-viewer.html');
eq(EC.pickOfflineViewer('obj'), 'mesh-viewer.html', 'obj→mesh-viewer.html');
eq(EC.pickOfflineViewer('stl'), 'mesh-viewer.html', 'stl→mesh-viewer.html');

// ── 格式标签/配色 ──
eq(EC.getFormatLabel('spz'), 'SPZ', 'label spz');
eq(EC.getFormatColor('glb'), 'rgba(249,115,22,0.9)', 'color glb');
eq(EC.isValidModelUrl('./models/burger.spz'), true, 'valid spz');
eq(EC.isValidModelUrl('./meta.json'), false, 'meta.json invalid');

// ── detectGPU（分级逻辑） ──
function setGlobals(nav, doc) {
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  globalThis.document = doc;
}
async function testGPU() {
  // Case A: 仅 WebGL2，无 WebGPU → medium
  setGlobals({}, {
    createElement() {
      return {
        getContext() {
          return {
            getExtension() { return { UNMASKED_RENDERER_WEBGL: 37446 }; },
            getParameter() { return 'Generic WebGL2 GPU'; },
          };
        },
      };
    },
  });
  let gpu = await EC.detectGPU();
  eq(gpu.tier, 'medium', 'GPU A tier=medium');
  eq(gpu.webgpu, false, 'GPU A webgpu=false');
  eq(gpu.webgl2, true, 'GPU A webgl2=true');
  eq(gpu.recommendedEngine, 'spark', 'GPU A engine=spark');

  // Case B: Apple Silicon + WebGPU + 大内存 → ultra
  setGlobals({
    gpu: {
      requestAdapter: async () => ({
        limits: { maxBufferSize: 4 * 1024 * 1024 * 1024 },
        requestAdapterInfo: async () => ({ vendor: 'Apple', architecture: 'M2' }),
      }),
    },
  }, {
    createElement() {
      return { getContext() { return { getExtension() { return { UNMASKED_RENDERER_WEBGL: 37446 }; }, getParameter() { return 'Apple M2'; } }; } };
    },
  });
  gpu = await EC.detectGPU();
  eq(gpu.tier, 'ultra', 'GPU B tier=ultra');
  eq(gpu.webgpu, true, 'GPU B webgpu=true');
  eq(gpu.recommendedEngine, 'aholo', 'GPU B engine=aholo');

  // Case C: WebGPU 普通设备 + 小内存 → high
  setGlobals({
    gpu: {
      requestAdapter: async () => ({
        limits: { maxBufferSize: 1 * 1024 * 1024 * 1024 },
        requestAdapterInfo: async () => ({ vendor: 'Qualcomm', architecture: 'Adreno' }),
      }),
    },
  }, {
    createElement() {
      return { getContext() { return { getExtension() { return { UNMASKED_RENDERER_WEBGL: 37446 }; }, getParameter() { return 'Adreno 730'; } }; } };
    },
  });
  gpu = await EC.detectGPU();
  eq(gpu.tier, 'high', 'GPU C tier=high');
  eq(gpu.recommendedEngine, 'supersplat', 'GPU C engine=supersplat');

  console.log(`\n结果：${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
testGPU();
