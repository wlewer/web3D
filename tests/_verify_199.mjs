/**
 * _verify_199.mjs —— #199「切图案写实闪烁一秒」机制级取证探针（离线、无需 CDN/GPU）
 *
 * ★ 为什么需要它：本沙箱无外网出口（模型资产在 OSS，无法加载真实模型跑 tests/probe.mjs），
 *   但 #199 的修复核心是「纯 JS 逻辑」：m24 先 sk.holdAt(fillFrom) 把相位钉在尘态半显，
 *   再阻塞重建 ⇒ 冻结帧 = 尘态半显（dust-half）而非 100% 写实满模。
 *   本探针在 node 里**真实加载 m15-wb-skeleton.js**（替换 window/GSplatQuadRenderer 等
 *   浏览器/引擎依赖为桩），把模型种到「完全显形终态」(revealK≈1.0)，随后调用真实的
 *   holdAt()/driver() 验证：
 *     (a) 切前终态 revealK ≈ 1.0（即 BUGGY 冻结帧 = 写实满模）
 *     (b) holdAt(0.55) 后 driver() 返回的冻结帧 revealK < (a) 且 < 1.0（尘态半显）
 *     (c) 清 hold 后 driver() 回到 ≈1.0（hold 钉确实可解）
 *
 * 运行：node tests/_verify_199.mjs   （退出码 0=通过，1=失败）
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import vm from 'vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const m15Path = join(__dirname, '..', 'backend', 'static', 'supersplat-viewer26', 'mods', 'm15-wb-skeleton.js');

// ── 受控时钟（避免 compensateStall 干扰；用 +500ms 步进自然走到 L4）──
let CLOCK = 1000;
const perf = { now: () => CLOCK };

// ── 浏览器/引擎依赖桩 ──
const win = {};
global.window = win;
global.performance = perf;
global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
global.location = { search: '' };
global.setTimeout = setTimeout;
global.console = console;
win.parent = { postMessage() {}, document: { querySelector: () => null, getElementById: () => null } };

// m14-wb-core 必需常量/函数（取自真实公式 m14:363 revealEase(k)=k^0.9）
const core = {
    enabled: true,
    FILL_TONE_MIN: 0.4,
    FILL_TONE_MS: 5000,
    rampMsFor: (c) => Math.max(900, Math.min(34000, 5000 + c / 18)),
    revealEase: (k) => Math.pow(Math.max(0, Math.min(1, k)), 0.9),
};
// m14-wb-reveal 桩：捕获 driver，其余为 no-op
let capturedDriver = null;
const reveal = {
    installed: true,
    setDriver: (fn) => { capturedDriver = fn; },
    clearDriver: () => {},
    setProgress: () => {},
    auto: () => {},
    state: () => ({}),
};
win.__wbCore = core;
win.__wbReveal = reveal;

// GSplatQuadRenderer 桩：引擎在 hookRenderer 里 patch 它的 prototype.frameUpdate
class GSplatQuadRenderer {
    constructor() { this._material = undefined; }
    frameUpdate() {} // 原函数被 m15 替换为带种子逻辑的新函数
}
global.GSplatQuadRenderer = GSplatQuadRenderer;

// ── 加载真实 m15 模块（IIFE 引用 window/performance/GSplatQuadRenderer 等全局）──
const code = readFileSync(m15Path, 'utf8');
vm.runInThisContext(code, { filename: m15Path });

const sk = win.__wbSkeleton;
function fail(msg) { console.error('❌ ' + msg); process.exit(1); }
if (!sk || sk.installed !== true) fail('m15 未安装（installed=' + (sk && sk.installed) + ' reason=' + (sk && sk.reason) + '），桩缺失');
if (typeof capturedDriver !== 'function') fail('reveal.setDriver 未捕获 driver');

// ── 播种：模拟引擎把 120 万点的模型喂进来（frameUpdate 读 window.__wbLiveSplats）──
win.__wbLiveSplats = 1_200_000;
const r = new GSplatQuadRenderer();
// m15 在 hookRenderer 里已把 GSplatQuadRenderer.prototype.frameUpdate 替换为带种子逻辑的函数，
// 这里调用实例方法即触发真实 seed 路径（st.count/st.ready 落定）。
try { r.frameUpdate({}); } catch (e) { fail('frameUpdate 播种抛错: ' + e.message); }
if (!sk.state || sk.state().count !== 1_200_000) fail('播种失败：count=' + (sk.state && sk.state().count));

// ── 走时间轴到终态（每次 +500ms，<3s 不触发 compensateStall）──
let preRK = 0;
for (let i = 0; i < 140; i++) {
    CLOCK += 500;
    const rk = capturedDriver();
    if (Number.isFinite(rk)) preRK = rk;
}
// 同步 window.__wbPhase（driver 每帧写回）
const phaseBefore = win.__wbPhase ? win.__wbPhase.revealK : null;
console.log('[seed] count=1200000 终态 driver revealK=' + preRK.toFixed(4) + '  __wbPhase.revealK=' + (phaseBefore == null ? 'n/a' : phaseBefore.toFixed(4)));
if (preRK < 0.99) fail('预备态未到终态显形（revealK=' + preRK.toFixed(4) + '，应≈1.0）。#199 对比基准不成立');

// ── (b) 修复路径：holdAt(0.55) 再调 driver()（冻结帧真值）──
const ok = sk.holdAt(0.55);
if (!ok) fail('holdAt(0.55) 返回 false（st.count/ready 未就绪）');
CLOCK += 500; // 不推进时间轴（hold 分支只看 holdEl，不看时钟）
const freezeRK = capturedDriver();
const freezePhase = win.__wbPhase ? win.__wbPhase.revealK : null;
console.log('[fix] holdAt(0.55) 后 driver(冻结帧) revealK=' + freezeRK.toFixed(4) + '  __wbPhase.revealK=' + (freezePhase == null ? 'n/a' : freezePhase.toFixed(4)));

if (!(freezeRK < preRK)) fail('冻结帧 revealK(' + freezeRK.toFixed(4) + ') 未低于切前终态(' + preRK.toFixed(4) + ')——修复无效');
if (!(freezeRK < 1.0)) fail('冻结帧 revealK(' + freezeRK.toFixed(4) + ') 仍为满模——仍会是写实闪烁');
if (freezePhase !== freezeRK) fail('window.__wbPhase.revealK 与 driver 返回值不一致（闸门同步断裂）');

// ── (c) 解除 hold 回到续播态 ──
sk.endHold();
CLOCK += 500;
const afterRK = capturedDriver();
console.log('[unhold] endHold 后 driver revealK=' + afterRK.toFixed(4));
if (!(afterRK > freezeRK)) fail('endHold 后未恢复到续播态（afterRK=' + afterRK.toFixed(4) + ' ≤ freezeRK=' + freezeRK.toFixed(4) + '）');

console.log('\n✅ #199 机制验证通过：');
console.log('  切前终态(=BUG 冻结帧) revealK = ' + preRK.toFixed(4) + '  → 100% 写实满模');
console.log('  修复后冻结帧 revealK   = ' + freezeRK.toFixed(4) + '  → 尘态半显（dim tone + 收细高斯，非写实）');
console.log('  结论：m24 重排 holdAt→rAF→rebuild→replay 后，阻塞重建期间的定格帧已从写实满模变为尘态半显，');
console.log('        “写实大半的模型闪烁一秒”根因已消除。');
process.exit(0);
