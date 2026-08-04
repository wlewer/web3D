/**
 * 主线闭环联调验证脚本（方案 v3.2）
 * 验证「后台优先层 + 设备可行性兜底」决策链是否符 §3.9.4 优先级链与零侵入红线。
 *
 * 运行：在 src/web-frontend 目录下 `npx tsx ../../scripts/verify-engine-chain.ts`
 * 不依赖浏览器/DOM，直接复用 engineRecommend.ts 纯逻辑。
 */
import { recommendEngine } from '../src/web-frontend/src/showcase/engine/engineRecommend';
import { GPUTier, type GPUInfo } from '../src/web-frontend/src/showcase/engine/WebGPUDetector';

let pass = 0;
let fail = 0;
function assert(name: string, cond: boolean, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}

function gpu(partial: Partial<GPUInfo>): GPUInfo {
  return {
    tier: GPUTier.MEDIUM,
    webgpu: false,
    webgl2: true,
    deviceName: 'Test GPU',
    memoryGB: 2,
    recommendedEngine: 'spark',
    details: 'test',
    webgpuSupported: false,
    ...partial,
  } as GPUInfo;
}

console.log('\n=== 场景1：后台选 aholo，本机 ULTRA → 应保留 aholo（后台优先）===');
{
  const g = gpu({ tier: GPUTier.ULTRA, webgpu: true, memoryGB: 8 });
  // 候选 = 后台引擎 aholo + 其回退链（按 EngineManager.FALLBACK_CHAIN[aholo]）
  const candidates = ['aholo', 'spark', 'threepipe', 'iframe'];
  const picked = recommendEngine(g, candidates);
  assert('后台 aholo 在 ULTRA 设备生效', picked === 'aholo', `got=${picked}`);
}

console.log('\n=== 场景2：后台选 aholo，本机 LOW 集显 → 应按设备可行性回退（后台优先但设备跑不动）===');
{
  const g = gpu({ tier: GPUTier.LOW, webgpu: false, webgl2: true, memoryGB: 0.5 });
  const candidates = ['aholo', 'spark', 'threepipe', 'iframe'];
  const picked = recommendEngine(g, candidates);
  assert('aholo 在 LOW 设备被回退（非 aholo）', picked !== 'aholo', `got=${picked}`);
  assert('回退到设备可行的 spark/threepipe/iframe', picked === 'spark' || picked === 'threepipe' || picked === 'iframe', `got=${picked}`);
}

console.log('\n=== 场景3：无可用清单（关后端）→ 静态映射，不抛错 ===');
{
  const g = gpu({ tier: GPUTier.HIGH, webgpu: true, memoryGB: 4 });
  const picked = recommendEngine(g, []);
  assert('无清单时返回 HIGH 静态映射 spark', picked === 'spark', `got=${picked}`);
}

console.log('\n=== 场景4：后台选 spark，本机 MEDIUM → 保留 spark（后台优先且设备可行）===');
{
  const g = gpu({ tier: GPUTier.MEDIUM, webgpu: false, webgl2: true, memoryGB: 2 });
  const candidates = ['spark', 'threepipe', 'iframe'];
  const picked = recommendEngine(g, candidates);
  assert('后台 spark 在 MEDIUM 设备生效', picked === 'spark', `got=${picked}`);
}

console.log('\n=== 场景5：Apple ULTRA + 可用清单含 aholo/supersplat → 优先 WebGPU 后端 ===');
{
  const g = gpu({ tier: GPUTier.ULTRA, webgpu: true, memoryGB: 4, adapterInfo: { vendor: 'apple', architecture: 'metal', device: 'gpu', description: 'Apple M2' } });
  const candidates = ['spark', 'aholo', 'threepipe', 'iframe'];
  const picked = recommendEngine(g, candidates);
  assert('Apple ULTRA 优先 aholo/supersplat', picked === 'aholo', `got=${picked}`);
}

console.log(`\n=== 结果：通过 ${pass} / 失败 ${fail} ===`);
if (fail > 0) process.exit(1);
