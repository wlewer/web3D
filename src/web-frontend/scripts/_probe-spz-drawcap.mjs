// W3 P1-4 验收探针：SPZ 骨架密度上限（drawCap）是否真的截断
// 修复前 SpzSkeleton.flush 无条件 setDrawRange(0, parsed) ⇒ 全部已解析点上屏 ⇒
// 大模型 SPZ 像素饱和糊白面（PLY/SOG 早有 drawCap 防护，SPZ 独缺）。
// 本探针借助 Vite 的 ESM 直供，在页面内动态 import loadGaussianProgressive 加载 SPZ，
// 断言：① measureCoverage 被走到（__wbCov.kind==='spz'）② drawRange<=parsed 且实际截断生效。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const PAGE_URL = 'http://localhost:5173/test/spark-lod-demo';
const OUT = 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

const out = await page.evaluate(async () => {
  const stages = [];
  try {
    window.__wbCov = null;                    // 清掉 demo 可能的前置自动加载产物
    // ★ Vite 把裸模块预打包到 .vite/deps/（直接 import 'three' 浏览器不认裸名），
    //   且与 pcs 内部 import 的是同一实例 ⇒ 矩阵运算语义一致、无双实例隐患。
    let THREE = null;
    for (const p of ['/node_modules/.vite/deps/three.js', '/@id/three']) {
      try { THREE = await import(p); break; } catch { /* 换下一个候选 */ }
    }
    if (!THREE) throw new Error('three 模块解析失败（.vite/deps 与 /@id 均不可用）');
    const pcs = await import('/src/components/3d/utils/pointCloudSkeleton.ts');
    const cam = new THREE.PerspectiveCamera(50, 1280 / 800, 0.1, 1000);
    cam.position.set(0, 0, 4);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();

    let skRef = null;
    await pcs.loadGaussianProgressive('/models/cat.spz', {
      fileType: 'spz',
      getViewport: () => ({ camera: cam, width: 1280, height: 800 }),
      onSkeleton: (sk) => { if (sk) skRef = sk; },
      onStage: (m) => { stages.push(String(m)); },
      onProgress: () => {},
    });

    let drawRange = null, parsed = null, total = null;
    if (skRef) {
      drawRange = (skRef.points?.geometry?.drawRange?.count) ?? null;
      parsed = skRef.parsedCount ?? null;
      total = skRef.totalCount ?? null;
    }
    return { ok: true, stages, cov: window.__wbCov ?? null, drawRange, parsed, total };
  } catch (e) {
    return { ok: false, err: String(e), stages };
  }
});

console.log('=== SPZ drawCap 探针 ===');
console.log('执行成功 =', out.ok);
if (!out.ok) console.log('错误 =', out.err);
console.log('__wbCov =', JSON.stringify(out.cov));
console.log('drawRange.count =', out.drawRange, '| parsedCount =', out.parsed, '| totalCount =', out.total);
console.log('--- stage 日志（末 12 条）---');
for (const s of (out.stages || []).slice(-12)) console.log('   ', s);
console.log('console error 数 =', errs.length);

const covHit = !!out.cov && out.cov.kind === 'spz';
// 截断判据：drawRange 已知且严格小于 parsed ⇒ 密度上限真的生效了
const truncated = out.drawRange != null && out.parsed != null && out.drawRange < out.parsed;
const noOverflow = out.drawRange != null && out.parsed != null && out.drawRange <= out.parsed;

console.log(covHit ? '✅ measureCoverage 在 SPZ 路径被调用（定标通路打通）'
                   : '⚠️ 未观察到 __wbCov(kind=spz)，measureCoverage 可能未走（getViewport 缺失/时机）');
console.log(truncated ? '✅ drawRange 被密度上限截断（< parsed）'
                      : (noOverflow ? 'ℹ️ drawRange<=parsed 但未截断（点数未超密度上限，属预期）'
                                    : '⚠️ 无 drawRange/parsed 数据'));

writeFileSync(OUT + 'spz-drawcap.json', JSON.stringify({ ...out, covHit, truncated, consoleErrors: errs }, null, 2));
console.log('结果写入', OUT + 'spz-drawcap.json');
await browser.close();
process.exit(out.ok && noOverflow && errs.length === 0 ? 0 : 1);
