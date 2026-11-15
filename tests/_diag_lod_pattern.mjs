/**
 * _diag_lod_pattern.mjs —— 实锤 LOD「图案切换是否生效」的卡点（只读取证）
 *
 * ★ 两条候选根因：
 *   A. 终态归一：progress=1 时 reveal=1 ⇒ 所有 wbKey<1 全显 ⇒ 图案看不见；
 *      切图案时 m27 钉 progress=0.55 观察窗 8s（seamlessSwitch）才可见。
 *   B. 双材质驱动缺口：LOD 双材质渲染（gsplatVS 细瓦片 + gsplatHybridVS 另一路），
 *      pushUniforms 用 `renderer._material ? [renderer._material] : _fxMats` 只命中单一材质 ⇒
 *      另一条路径拿不到 wbFxMode ⇒ 整体像「切了没效果」。
 *
 * ★ 判据（来自 m27 暴露的诊断口 window.__wbOctreeFx）：
 *   verify().compiledWithFx > 0  ⇒ 顶点闸门代码确实编进 GPU（注入落地）
 *   verify().materials / count   ⇒ 已注册材质数 / 活动点数（count>0 才 active）
 *   lastPush().mats             ⇒ 上一帧实际推送到的材质数（<2 ⇒ 双材质缺口 B）
 *   lastPush().mode             ⇒ 推送的 effMode（切 ring 应=4）
 *   apply('ring') 返回值        ⇒ 是否成功切换
 *
 * 用法：node tests/_diag_lod_pattern.mjs ["模型名"] [等待秒数]
 */
import { chromium } from 'playwright';

const NAME = process.argv[2] || '叁月陶艺工作室';
const WAIT = Number(process.argv[3] || 16) * 1000;
const DIR = 'D:/HBuilderProjects/web3D/tests/out/webgpu';

const b = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });

const errs = [];
page.on('pageerror', (e) => errs.push('[pageerror] ' + String(e).split('\n')[0]));
page.on('console', (m) => { if (m.type() === 'error') errs.push('[console] ' + m.text().split('\n')[0]); });

const viewerUrl = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=' +
  encodeURIComponent('/static-models/converted/' + NAME + '/lod-meta.json') + '&webgpu=1';
console.log('[diag] viewer:', viewerUrl.slice(0, 110));
await page.goto(viewerUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(WAIT);

const apiReady = await page.evaluate(() => typeof window.__wbOctreeFx === 'object');
console.log('[diag] __wbOctreeFx 就绪:', apiReady);

const verify = await page.evaluate(() => window.__wbOctreeFx ? window.__wbOctreeFx.verify() : null);
const state = await page.evaluate(() => window.__wbOctreeFx ? window.__wbOctreeFx.state() : null);

// 切到 ring（同心环带，mode=4）——先确保终态，再 apply，轮询 progress 看 0.55 观察窗是否钉住
const applyRes = await page.evaluate(() => window.__wbOctreeFx ? window.__wbOctreeFx.apply('ring') : 'no-api');
const progSeries = [];
for (let i = 0; i < 5; i++) {
  const p = await page.evaluate(() => { const s = window.__wbOctreeFx && window.__wbOctreeFx.state(); return s ? s.progress : null; });
  progSeries.push(Number(p).toFixed(2));
  await page.waitForTimeout(1000);
}
console.log('=== progress 轮询(apply ring 后每 1s) ===');
console.log('apply 路径: ' + progSeries.join(' → '));

// 隔离测试：直接调用 setProgress(0.55) 绕过 seamlessSwitch，看 progress 是否钉住
const directRes = await page.evaluate(() => { try { return window.__wbOctreeFx.setProgress(0.55); } catch (e) { return 'err:' + e; } });
await page.waitForTimeout(200);
const directSeries = [];
for (let i = 0; i < 5; i++) {
  const p = await page.evaluate(() => { const s = window.__wbOctreeFx && window.__wbOctreeFx.state(); return s ? s.progress : null; });
  directSeries.push(Number(p).toFixed(2));
  await page.waitForTimeout(1000);
}
console.log('=== progress 轮询(直接 setProgress(0.55) 后每 1s) ===');
console.log('直接钉窗: ' + directSeries.join(' → '));
const pinned = directSeries.some((v) => Math.abs(Number(v) - 0.55) < 0.05);
console.log('[diag] 直接 setProgress(0.55) 是否钉住:', pinned);

// 在钉住区间抓帧
const dipIdx = directSeries.findIndex((v) => Math.abs(Number(v) - 0.55) < 0.05);
if (dipIdx >= 0) {
  await page.screenshot({ path: DIR + '/lod-pattern-ring.png' });
  console.log('[diag] 已在 0.55 窗口截帧:', DIR + '/lod-pattern-ring.png');
}

const lastPush = await page.evaluate(() => (typeof window.__wbOctreeFxLastPush === 'function') ? window.__wbOctreeFxLastPush() : null);
const matCount = await page.evaluate(() => (typeof window.__wbOctreeFxMaterials === 'function') ? window.__wbOctreeFxMaterials().length : -1);

console.log('=== verify() ===');
console.log(JSON.stringify(verify, null, 2));
console.log('=== state().progress(初) ===', state && state.progress, '| phase:', state && state.phase);
console.log('=== apply(\'ring\') ===', applyRes);
console.log('=== lastPush() ===');
console.log(JSON.stringify(lastPush, null, 2));
console.log('=== __wbOctreeFxMaterials().length ===', matCount);
console.log('=== 错误 ===');
console.log([...new Set(errs)].slice(0, 8).join('\n') || '（无）');

const compiledOk = verify && verify.compiledWithFx > 0;
const active = verify && verify.count > 0;
const dualGap = lastPush && lastPush.mats < 2;
const windowTriggered = progSeries.some((v) => Math.abs(Number(v) - 0.55) < 0.05);
console.log('\n=== 结论 ===');
console.log('注入落地(compiledWithFx>0):', compiledOk);
console.log('活动(count>0):', active);
console.log('双材质驱动缺口(mats<2):', dualGap, '(mats=' + (lastPush && lastPush.mats) + ')');
console.log('切 ring 后 mode(应=4):', lastPush && lastPush.mode);
console.log('0.55 观察窗触发:', windowTriggered, '(', dipIdx >= 0 ? '在 ' + dipIdx + 's 钉住' : '未钉住', ')');

await b.close();
