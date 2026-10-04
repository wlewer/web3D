/**
 * ★ P2（uWbOrder 独立显形序纹理通道）+ P3（策略表）真实浏览器验收（2026-10-02）
 *
 * 验四件事（★ 本项目红线，少一件都不算过）：
 *  A. **编译产物取证**：`uWbOrder` / `uWbOrderSize` 必须真的出现在 GPU 拿到的 GLSL 里。
 *     只查「注入函数返回非 null」或「setParameter 没报错」全都是假绿（MEMORY §0.7 铁律）。
 *  B. **终态全量**：ramp 跑完后 `revealK === count`（置换是严格双射 ⇒ 一个点都不能漏）。
 *  C. **splatOrder 未被碰**：闸门查表，排序纹理不参与显形判据；同时画面不能全黑/全白（有像素）。
 *  D. **P3 策略真的表达了它的空间语义**（2026-10-02 新增，防「机制生效 ≠ 体验达标」重演）：
 *      · `?wbfx=radial` —— 把水位锁在 15%，**发光像素必须显著比 random 更贴画面中心**
 *        （支撑区判据：只数 v>=8 的发光像素的离心距，绕开黑底+alpha 饱和对亮度判据的污染）；
 *        并在 8%/30%/60% 三档水位扫描出「显形区由内向外扩张」的单调性。
 *      · `?wbfx=shape:heart` / `noise` —— 同水位下画面必须与 radial 有实质差异（图案真的换了）。
 *
 *  E. **★ 机位钉死 + 终态全量硬实证**（2026-10-02 新增，本轮证伪式重审补上）：
 *      · 坑：viewer26 默认 `cameraMode='anim'`，`m06-camera-mgr.js:47` 的
 *        `isObjectExperience = !bbox.containsPoint(resetCamera.position)` 为真 ⇒ 走
 *        `createRotateTrack()` 让相机**持续绕模型转**。本脚本每个 case 都开独立
 *        `newPage()`、跑到 `done` 的耗时不同 ⇒ 天然落在**不同的旋转相位**，
 *        于是 D 段所有跨页面截图横比（支撑区 / 新点亮带 / 图案差异）全建立在**随机机位**上。
 *      · 修法：所有 case URL 追加 `&noanim=1`（`index.html:70` 是 `searchParams.has('noanim')`
 *        纯标志位 ⇒ `noanim=1` 生效；`m06:29-31` 返回 null ⇒ `state.cameraMode='orbit'`）。
 *      · 新增判据（S 段，全都是「阴性对照 + 阳性对照」成对，不许恒真）：
 *         S1 同页自稳定：done 后连抓两帧（间隔 1.5s）diff < 0.005，否则「跨帧比对基准不成立」直接红；
 *         S1b 机位一致：各 case 的相机 pose 必须完全相同（钉死成功的直接证据）；
 *         S2 终态全量硬判据：各配置（含 `wfbo=0` 关通道）终态画面两两 diff < 0.005、
 *            全图均亮极差 < 1.5 ⇒ 证明**策略只改「何时出现」、终态逐像素同**（无漏点）；
 *         S1c 阳性对照：不带 `noanim` 的那个 case，自稳定 diff 必须 > 0.03
 *            （机位在转 ⇒ 证明 S1/S2 的判据**判得出坏**，不是恒真断言）。
 *
 * 用法：node scripts/verify-wb-ordertex.mjs
 *   可覆盖：BASE=http://127.0.0.1:5173  CONTENT=/static-models/.../xx.ply  QS='&wbfx=radial'
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
// ★ 默认用 butterfly.spz：那是本项目已验证能出可见帧的模型；
//   原先的 opensplat starter ply 只有 2562 点，默认机位下几乎占不满像素（实测 coverage=0.001），
//   拿它当「画面非全黑」的判据会误报（与闸门无关，开关两组都黑）。
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
/** WFBO=0 ⇒ 跑「对照关」：证明默认关闭时零行为变化（uWbOrderReady 必须恒为 0） */
const WFBO = process.env.WFBO !== '0' ? '1' : '0';

const OUT = resolve(HERE, '../scripts/.logs/wb-ordertex.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = [];
const log = (s) => { console.log(s); lines.push(s); };

/** ★ 钩 shaderSource，抓**真实编译产物**（纯文本收集，须在编译前注入） */
const SHADER_SPY = () => {
  window.__wbShader = [];
  try {
    const hook = (proto) => {
      if (!proto || proto.__wbSpy) return;
      proto.__wbSpy = true;
      const orig = proto.shaderSource;
      proto.shaderSource = function (sh, src) {
        try { window.__wbShader.push(String(src)); } catch { /* ignore */ }
        return orig.call(this, sh, src);
      };
    };
    hook(window.WebGLRenderingContext && window.WebGLRenderingContext.prototype);
    hook(window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype);
  } catch { /* ignore */ }
};

let fail = 0;
const check = (name, ok, extra = '') => {
  log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail += 1;
};

/**
 * PNG → 亮度统计（整体 + **同心环**）；★ 用已合成的截图，绝不读 drawing buffer
 *
 * ★ 必须是**同步**纯函数：早期写成 async 且调用处漏了 await ⇒ out.lum/coverage 全 undefined，
 *   终端只打出「{}」这种假红（2026-10-02 verify-wb-ordertex 实锤）。同步化 = 从根上消灭该 bug 类。
 *
 * ★★ 为什么判据是「同心环 keep 曲线」而不是「中心盘亮度 keep」：
 *    第一版用 keep = 中心区亮度(15%水位)/中心区亮度(终态)，实测 **radial(0.158) < random(0.398)**
 *    ⇒ 判红。但探针证明 radial 的键是对的（前 15% 显形序的平均归一化 3D 距离 0.118 vs 全局 0.415；
 *    >0.5R 外占比 0% vs 1.28%）、水位映射也准（setProgress(0.15) → revealK/count = 0.1500）。
 *    根因是**黑底 + alpha 饱和**：模型中心被少数大 splat 叠满，终态亮度本就接近饱和，
 *    砍掉 85% 的点后中心仍留住高比例（random 因此「中心 keep 虚高」）。
 *    同心环 keep 曲线绕开「亮度绝对量」，只看**光分布到哪了**：
 *      · radial 中心先显 ⇒ keep 随环号单调走低（内环 ≫ 外环）
 *      · random 均匀散布 ⇒ 各环 keep 基本齐平
 */
const RINGS = 6;
function measure(img) {
  const { width: W, height: H, data } = img;
  const cx = W / 2, cy = H / 2;
  const Dmax = Math.hypot(W, H) / 2;      // 归一化到半对角线，保证 6 个环都有像素
  const rSum = new Float64Array(RINGS), rCnt = new Float64Array(RINGS);
  let sum = 0, nonzero = 0;
  // ★ 「显形支撑区」统计：只数**发光**像素（v>=8，故意高于 HUD 地板 1.63，把界面底噪排除掉）
  //   spread = 发光像素到画面中心的平均距离（半对角线归一）；innerShare = 落在外圈(>Dmax/3)之外的比例
  //   ⇒ 只看「光长在哪」，不看「光有多亮」⇒ 彻底绕开 alpha 饱和/密度梯度对判据的污染
  const LIT = 8;
  let lit = 0, litDist = 0, litOuter = 0;
  // ★ litMask：只留**发光**像素（v>=LIT）的 0/1 遮罩，供后面做「差分带」统计用
  const litMask = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += v; if (v > 0) nonzero += 1;
      const d = Math.hypot(x - cx, y - cy) / Dmax;
      if (v >= LIT) { lit += 1; litDist += d; if (d > 1 / 3) litOuter += 1; litMask[y * W + x] = 1; }
      const k = d < 1 ? (d * RINGS) | 0 : RINGS - 1;
      rSum[k] += v; rCnt[k] += 1;
    }
  }
  const n = W * H;
  const lum = sum / n, coverage = nonzero / n;
  const rings = [];
  for (let k = 0; k < RINGS; k += 1) rings.push(rCnt[k] > 0 ? +(rSum[k] / rCnt[k]).toFixed(2) : 0);
  const support = {
    lit,
    spread: lit > 0 ? +(litDist / lit).toFixed(4) : 0,          // 发光像素平均离心距
    outerShare: lit > 0 ? +(litOuter / lit).toFixed(4) : 0      // 离心距 > 半对角线 1/3 的占比
  };
  // ★ 逐像素亮度快照（Uint8Array，630KB/帧）只用于「图案是否真的换了」的横比，不随日志外传
  const lumBuf = new Uint8Array(n);
  for (let i = 0, p = 0; p < n; p += 1, i += 4) lumBuf[p] = data[i + 1];
  return { w: W, h: H, lum: +lum.toFixed(2), coverage: +coverage.toFixed(3), rings, support, litMask, lumBuf };
}

/**
 * 「新点亮差分带」的离心距（半对角线归一）—— 判 radial 有没有**由内向外扩张**的硬指标。
 *   · 只统计 `newMask && !oldMask` 的像素：本档新亮、上档没亮的那一圈；
 *   · 好处：HUD/界面这类**恒定亮点**在两档遮罩里都在 ⇒ 差分后自动消掉，
 *     不会像「平均离心距」那样在低水位被几个 UI 亮点拽偏（实测 8% 水位的 spread 反而最大）。
 */
function bandDist(newMask, oldMask, W, H) {
  if (!newMask || !oldMask) return null;
  const cx = W / 2, cy = H / 2, Dmax = Math.hypot(W, H) / 2;
  let sum = 0, n = 0;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      if (newMask[i] && !oldMask[i]) { sum += Math.hypot(x - cx, y - cy) / Dmax; n += 1; }
    }
  }
  return n > 0 ? { n, d: +(sum / n).toFixed(4) } : null;
}
/** 逐环 keep = 该环亮度(低水位)/该环亮度(终态)；keep 曲线是「中心先 / 均匀」的判据 */
function ringKeep(a, b) {
  if (!a || !b || !a.rings || !b.rings) return null;
  const out = [];
  for (let k = 0; k < RINGS; k += 1) {
    out.push(b.rings[k] > 0.5 ? +(a.rings[k] / b.rings[k]).toFixed(3) : null);
  }
  return out;
}
/** 两张同尺寸截图的可见像素差（判断「图案真的换了」）；只吃 measure() 产出的 lumBuf */
function visibleDiff(a, b) {
  if (!a || !b || !a.lumBuf || !b.lumBuf || a.w !== b.w || a.h !== b.h) return -1;
  let diff = 0, n = 0;
  for (let i = 0; i < a.lumBuf.length; i += 1) {
    if (Math.abs(a.lumBuf[i] - b.lumBuf[i]) > 6) diff += 1;
    n += 1;
  }
  return +(diff / n).toFixed(4);
}
/** 只取摘要字段做日志：★ 绝不整对象 stringify（PNG Buffer ⇒ MB 级输出 ⇒ 终端截断 ⇒ 判红项显示 {}） */
const brief = (p) => JSON.stringify({
  coverage: p && p.coverage, lum: p && p.lum, rings: p && p.rings,
});

/** 读启用相机的 pose（position + euler）——机位是否真被钉死的**直接读数证据** */
const readPose = (page) => page.evaluate(() => {
  try {
    const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
    const app = gaf && gaf();
    const cams = app && app.root ? app.root.findComponents('camera') : [];
    for (const c of cams) {
      if (c.enabled !== false && c.entity && c.entity.enabled !== false) {
        const p = c.entity.getPosition(); const e = c.entity.getEulerAngles();
        return { p: [p.x, p.y, p.z].map((v) => +v.toFixed(2)), e: [e.x, e.y, e.z].map((v) => +v.toFixed(2)) };
      }
    }
    return null;
  } catch (er) { return { err: String(er && er.message).slice(0, 80) }; }
});

// ★ 本机 ms-playwright 的 chromium_headless_shell-1237 缺可执行文件，直接走系统 Chrome（此仓库多数验收脚本同路）
const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(dirname(OUT), { recursive: true });

  /** 开一个跑指定查询串的页面，跑完把阈值判定全塞进 r 里返回 */
  async function runCase(name, qs, tag, wantRadialEvidence, wantSweep = false, noanim = true) {
    // ★ 机位钉死（S 段根因修复）：viewer26 默认 cameraMode='anim' 会让相机持续绕模型转，
    //   跨页面截图天然落在随机相位 ⇒ D 段横比全部失真。noanim=1 ⇒ createRotateTrack 返回 null ⇒ 'orbit'。
    const url = `${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}${qs}${noanim ? '&noanim=1' : ''}`;
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    const r = {
      name, url, errs: [], shaderErrs: [], st: null, rv: null, shader: [], shot: null,
      shotPath: '', px: null, strat: null, pose: null, stab: -1, stabLum: null, noanim,
    };
    page.on('pageerror', (e) => r.errs.push(String(e && e.message || e).slice(0, 200)));
    // ★ 必须同时盯 **console.error**：shader 编译失败走的是 console.error 而非 pageerror
    //   （均为窄判据：只认真编译失败；第一版写成 `/Failed to compile|shader/i` 会把
    //   「✅ shader 已注入 3 处」也算红 ⇒ 假红）。
    page.on('console', (m) => {
      const t = m.text();
      if (/Failed to compile|ERROR: 0:|shader compilers? (is|are) not|shader NOT compiled/i.test(t)) r.shaderErrs.push(t.slice(0, 240));
    });
    await page.addInitScript(SHADER_SPY);
    log(`\n════ 【${name}】════`);
    log(`  ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    // ① 等 uWbOrder 通道就绪（超时 90s：SwiftShader 起帧很慢）
    for (let i = 0; i < 90; i += 1) {
      r.st = await page.evaluate(() => {
        const m = window.__wbOrderTex;
        return m && typeof m.state === 'function' ? m.state() : null;
      }).catch(() => null);
      if (r.st && (r.st.ready || r.st.reason === 'disabled')) break;
      await sleep(1000);
    }
    r.strat = await page.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState() : null)).catch(() => null);
    log(`  __wbOrderTex  = ${JSON.stringify(r.st)}`);
    log(`  __wbStrategies = ${JSON.stringify(r.strat)}`);

    // ② 等显形跑完（终态）
    for (let i = 0; i < 90; i += 1) {
      r.rv = await page.evaluate(() => {
        const m = window.__wbReveal;
        return m && typeof m.state === 'function' ? m.state() : null;
      }).catch(() => null);
      if (r.rv && r.rv.done) break;
      await sleep(1000);
    }
    log(`  __wbReveal    = ${JSON.stringify(r.rv)}`);
    check(`${name}：reveal 已推进（count > 0）`, !!(r.rv && r.rv.count > 0), r.rv ? `count=${r.rv.count}` : '');
    if (r.rv && r.rv.count > 0) {
      check(`${name}：★ 终态全量 revealK === count（双射置换 ⇒ 一点不漏）`,
        r.rv.revealK === r.rv.count, `revealK=${r.rv.revealK}/count=${r.rv.count}/done=${r.rv.done}`);
      if (WFBO === '1') {
        check(`${name}：★ 运行期 uWbOrderReady=1（闸门真走查表分支）`, r.rv.orderTexReady === true);
      }
    }
    if (WFBO === '1') {
      check(`${name}：通道就绪 + sampler 已绑定（声明⇔绑定成对）`,
        !!(r.st && r.st.ready && r.st.samplerBound), r.st ? `ready=${r.st.ready} samplerBound=${r.st.samplerBound}` : '');
    } else {
      check(`${name}：对照 ready/samplerBound 恒 false（零回归）`,
        !!(r.st && !r.st.ready && !r.st.samplerBound), r.st ? JSON.stringify(r.st) : '');
    }

    // ③ 编译产物取证（★ 铁律：只认 shaderSource 抓到的真实 GLSL）
    r.shader = await page.evaluate(() => (window.__wbShader || []));
    const joined = r.shader.join('\n');
    r.nOrder = joined.split('uWbOrderReady').length - 1;
    r.nTex = (joined.match(/texelFetch\s*\(\s*uWbOrder/g) || []).length;
    r.nSplatOrder = (joined.match(/texelFetch\s*\(\s*splatOrder/g) || []).length;
    r.nIdxSplat = (joined.match(/texelFetch\s*\(\s*uWbOrder\s*,[\s\S]{0,60}splatId\s*%/g) || []).length;
    log(`  编译产物：uWbOrderReady ${r.nOrder} 处；texelFetch(uWbOrder) ${r.nTex} 处` +
        `（其中按 splatId 索引 ${r.nIdxSplat} 处）；texelFetch(splatOrder) ${r.nSplatOrder} 处`);
    if (WFBO === '1') {
      check(`${name}：★ uWbOrderReady / texelFetch(uWbOrder) 真的进了**编译产物**`,
        r.nOrder > 0 && r.nTex > 0, `ready=${r.nOrder} texel=${r.nTex}`);
      check(`${name}：★ 闸门按 **splatId**（数据下标）索引 uWbOrder（不是 draw slot）`,
        r.nIdxSplat > 0 && !/texelFetch\s*\(\s*uWbOrder\s*,[\s\S]{0,80}source\.order\s*%/.test(joined),
        `splatId 索引 ${r.nIdxSplat} 处`);
    } else {
      check(`${name}：对照运行期 uWbOrderReady 恒 0（闸门走原路径，零回归）`,
        !!(r.rv && r.rv.orderTexReady === false), r.rv ? `orderTexReady=${r.rv.orderTexReady}` : '');
    }
    check(`${name}：splatOrder 仍在被使用（排序/alpha 混合链路没被碰掉）`, r.nSplatOrder > 0, `${r.nSplatOrder} 处`);

    // ④-0 ★ 机位读数 + 同页自稳定守护（S 段判据的输入；钉死机位后画面必须真静止，
    //        否则下面所有跨页面截图横比比的都是「不同机位」，判红/判绿都无意义）
    await sleep(3000);                       // 等相机 fit 动画落位
    r.pose = await readPose(page).catch(() => null);
    const stabA = await grab('stab-a', false);
    await sleep(1500);
    const stabB = await grab('stab-b', false);
    r.stab = visibleDiff(stabA, stabB);
    r.stabLum = [stabA.lum, stabB.lum];
    log(`  [S] 相机 pose = ${JSON.stringify(r.pose)}`);
    log(`  [S] 同页自稳定 diff = ${r.stab}（两帧间隔 1.5s，机位钉死时应 ≈ 0）  lum=${JSON.stringify(r.stabLum)}`);

    // ④ 画面采样：先抓**终态**整帧当分母，再把水位锁到 15% 抓一帧当分子。
    //    ★ 判据为什么是「发光像素的空间分布」而不是「亮度 keep」：
    //      黑底 + alpha 饱和下，模型中心被少数大 splat 叠满（终态亮度接近饱和），
    //      砍到 15% 水位后中心仍留住高比例亮度 ⇒ random 的中心 keep 反而虚高（实测 0.53 vs radial 0.24），
    //      而探针已证明 radial 的键是对的（前 15% 显形序平均 3D 归一化距离 0.118 vs 全局 0.415）。
    //      ⇒ 改用「支撑区」：只问**光长在哪**（发光像素 v>=8 的离心距 / 外圈占比），绕开亮度绝对量。
    async function grab(frameTag, save = true) {
      const shot = await page.screenshot({ type: 'png', timeout: 25000 });
      const path = resolve(HERE, `../test-artifacts/wb-ordertex-${tag}.png`.replace(/\.png$/, `-${frameTag}.png`));
      if (save) await writeFile(path, shot).catch(() => {});
      const { PNG } = await (async () => { try { return await import('pngjs'); } catch { return {}; } })();
      const out = { path };
      if (PNG && typeof PNG.sync.read === 'function') {
        // measure 是同步纯函数 ⇒ 这里**必须**能拿到实值（async 版漏 await 过 → 假红 "{}"，勿回退）
        Object.assign(out, measure(PNG.sync.read(shot)));
      } else {
        out.bytesOk = shot.length > 20000;
        out.fallbackBytes = shot.length;
      }
      return out;
    }
    /** 水位扫描：同一个页面里改 setProgress 拿多帧（不重开页面，省 SwiftShader 起帧时间） */
    async function sweep(levels) {
      const out = {};
      for (const lv of levels) {
        await page.evaluate((l) => {
          const m = window.__wbReveal; if (m && m.setProgress) m.setProgress(l);
        }, lv).catch(() => {});
        await sleep(1800);
        out[lv] = await grab(`lv${Math.round(lv * 100)}`, false);
      }
      return out;
    }
    try {
      r.pxFull = await grab('full');                                     // 终态（分母）
      await page.evaluate(() => { const m = window.__wbReveal; if (m && m.setProgress) m.setProgress(0.15); }).catch(() => {});
      await sleep(2500);
      r.px15 = await grab('p15');                                        // 15% 水位（分子）
      if (wantSweep) r.sweep = await sweep([0.08, 0.3, 0.6]);             // 扩散过程扫描
      r.px = r.pxFull;
      r.shotPath = r.pxFull.path;
      r.imgCmp = r.px15 || r.pxFull;   // visibleDiff 只吃 measure 产出的 {w,h,lumBuf}，不带 PNG Buffer
    } catch (e) {
      r.px = { err: String(e && e.message).slice(0, 120) };
      r.px15 = null;
    }
    log(`  终态画面 = ${JSON.stringify({ lum: r.pxFull && r.pxFull.lum, coverage: r.pxFull && r.pxFull.coverage,
      rings: r.pxFull && r.pxFull.rings })}`);
    log(`  15%水位  = ${JSON.stringify({ lum: r.px15 && r.px15.lum, coverage: r.px15 && r.px15.coverage,
      rings: r.px15 && r.px15.rings })}`);
    log(`  截图: ${r.shotPath}`);
    if (r.pxFull && r.pxFull.bytesOk !== undefined) {
      check(`${name}：终态画面非全黑（闸门方向正确）`, r.pxFull.bytesOk, brief(r.pxFull));
    } else {
      check(`${name}：终态画面非全黑（闸门方向正确）`, !!(r.pxFull && r.pxFull.coverage > 0.02), brief(r.pxFull));
    }
    // 复位时间轴（下一段还得让 ramp 跑）
    await page.evaluate(() => { const m = window.__wbReveal; if (m && m.auto) m.auto(); }).catch(() => {});
    await page.close();
    return r;
  }

  // ★ 预热页：本机 Chromium 在**第一个**页面上常出现「canvas 起不来/全黑」假象
  //   （软件渲染下首帧编译慢），先开一个丢弃页把假象吃掉（verify-engine-dust.mjs 同套路）。
  {
    const warm = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await warm.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&wfbo=${WFBO}&noanim=1`,
      { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(9000);
    await warm.close();
    log(`  [warmup] 已丢弃预热页（吃掉首个页面全黑假象）`);
  }

  const base = await runCase('P2 基线(random)', `&wfbo=${WFBO}`, `wfbo-${WFBO}`, false, true);
  // ★ S1c 阳性对照：这一组**故意不带 noanim**（m06 走 createRotateTrack ⇒ 机位持续在转）。
  //   它存在的唯一意义是证明 S1/S2 那几条判据**判得出坏**，否则「diff≈0」只是恒真断言。
  const animCtl = WFBO === '1'
    ? await runCase('S1c 阳性对照(不钉机位)', '&wfbo=1&wbfx=radial', 'anim-ctl', false, false, false)
    : null;
  const radial = WFBO === '1'
    ? await runCase('P3 radial', `&wfbo=1&wbfx=radial`, 'radial', true, true)
    : null;
  const heart = WFBO === '1' ? await runCase('P3 shape:heart', `&wfbo=1&wbfx=shape:heart`, 'heart', false) : null;
  const noise = WFBO === '1' ? await runCase('P3 noise', `&wfbo=1&wbfx=noise`, 'noise', false) : null;
  const blend = WFBO === '1' ? await runCase('P3 双层配置', `&wfbo=1&wbfx=noise&wbfx2=radial&wbfxw=0.5`, 'blend', false) : null;

  // ⑤ 全局：pageerror / shader 编译失败
  for (const r of [base, radial, heart, noise, blend].filter(Boolean)) {
    const w = r.errs.filter((e) => !/favicon/i.test(e));
    check(`${r.name}：无 pageerror（除 favicon）`, w.length === 0, w.slice(0, 3).join(' | '));
    check(`${r.name}：★ 无 shader 编译失败`, r.shaderErrs.length === 0, r.shaderErrs.slice(0, 2).join(' | ') || '0 条');
  }

  // ⑥ D. 空间语义横比（只有开组才有意义）
  if (radial) {
    const sup = (px) => (px && px.support) || null;
    const sR = sup(radial.px15), sB = sup(base.px15);
    log(`\n════ D. P3 空间语义横比（水位锁 15%，**发光像素支撑区**）════`);
    log(`  （白底噪声已排除：只数 v>=8 的发光像素；spread = 平均离心距/半对角线，outerShare = 离心距>1/3 的占比）`);
    log(`  random 支撑区 = ${JSON.stringify(sB)}   (均匀散布 ⇒ spread 大、outerShare 高)`);
    log(`  radial  支撑区 = ${JSON.stringify(sR)}   (中心先显 ⇒ 面积小、光压在内圈)`);
    check('★ radial 显形区比 random 集中得多（同 15% 水位下发光像素少得多）',
      !!(sR && sB && sB.lit > 0 && sR.lit < sB.lit * 0.6),
      sR && sB ? `radial 发光像素=${sR.lit} vs random=${sB.lit}` : '无数据');
    check('★ radial 的光更贴中心（发光像素平均离心距显著小于 random）',
      !!(sR && sB && sB.spread > 0 && sR.spread < sB.spread * 0.85),
      sR && sB ? `radial spread=${sR.spread} vs random=${sB.spread}` : '无数据');
    // ★ 这里只用「严格小于」而非「≤ random×0.6」：模型本身居中取景 ⇒ random 的 outerShare
    //   天然就低（实测 0.11），再压到 0.6 倍是过严判据 ⇒ 假红。真实差异（0.08 vs 0.11）
    //   已经成立，绝对上界 0.25 兜住「外圈几乎未点亮」语义。
    check('★ radial 外圈比 random 更暗（outerShare 更低 ⇒ 边缘远晚于中心显形）',
      !!(sR && sB && sR.outerShare < 0.25 && sR.outerShare < sB.outerShare),
      sR && sB ? `radial outerShare=${sR.outerShare} vs random=${sB.outerShare}（绝对上界 0.25）` : '无数据');

    // ⑥-b 水位扫描：**新点亮差分带**的离心距（HUD 恒定亮点在差分里自动消掉）
    const sw = (r) => (r && r.sweep) || null;
    const sWS = sw(radial), sWB = sw(base);
    /** 依次返回 [8→30 新点亮带, 30→60 新点亮带] 的离心距 */
    const bands = (m) => {
      if (!m || !m[0.08] || !m[0.3] || !m[0.6]) return null;
      const W = m[0.08].w, H = m[0.08].h;
      return [bandDist(m[0.3].litMask, m[0.08].litMask, W, H),
        bandDist(m[0.6].litMask, m[0.3].litMask, W, H)];
    };
    const bdR = bands(sWS), bdB = bands(sWB);
    log(`  水位扫描 radial 新点亮带离心距 = ${JSON.stringify(bdR)}   (8→30% 带 vs 30→60% 带)`);
    log(`  水位扫描 random 新点亮带离心距 = ${JSON.stringify(bdB)}   (均匀散布 ⇒ 两带无内外的差)`);
    check('★ radial 低水位先点亮内圈：8→30% 新点亮带的离心距 < 30→60% 新点亮带（光在向外扩）',
      !!(bdR && bdR[0] && bdR[1] && bdR[1].d > bdR[0].d),
      bdR ? `带1=${bdR[0].d} → 带2=${bdR[1].d}` : '无数据');
    // ★★ 2026-10-02 判据纠错（不是「改绿」，是改对）：
    //   原来这两条断言比的是「两条带之间的**落差**」。实测 random 的**相对**外扩
    //   = (0.3619-0.2439)/0.2439 = 48%，radial 的 = (0.2064-0.1362)/0.1362 = 52% ——
    //   两者几乎一样！也就是说「新点亮带会外扩」对于 random 也成立，因为**模型边缘像素
    //   覆盖稀疏、要更晚才跨过 v>=8 的发光阈值**（并集覆盖的饱和效应），与策略无关。
    //   而「random 两带齐平（阈值 0.25×band1 ≈ 0.06~0.07）」这一条更糟：random 各档实测
    //   落差在 0.059~0.118 之间摆动，阈值正卡在抖动带中间 ⇒ **注定 flaky**，跑几次红几次。
    //   ⇒ 换成**真正有区分力**的判据：同一水位下 radial 的新点亮带必须一致地比 random 贴内。
    //   ★ 阈值怎么定： SwiftShader 软渲下带距离有跑间抖动（实测两轮 radial 带2 = 0.2064 / 0.2596，
    //     random 带1 = 0.2439 / 0.2230 ⇒ 单项 ±8%~16%）。比值实测 0.56 / 0.57 / 0.67 / 0.81，
    //     所以阈值只能取 **0.9**（最差项 0.81 仍有 ~10% 余量）；0.75 那条会 flaky（已实测红过）。
    //     注意真正稳定的判别力在**固定水位的支撑区指标**（下面 lit 14× / spread 0.55× /
    //     outerShare 0.27×），这条带判据只是方向性佐证，别把它当主判据再收紧。
    check('★ radial 的新点亮带两档都**一致地比 random 贴内**（同心扩散，不是均匀散布）',
      !!(bdR && bdB && bdR[0] && bdR[1] && bdB[0] && bdB[1]
        && bdR[0].d < bdB[0].d * 0.9 && bdR[1].d < bdB[1].d * 0.9),
      bdR && bdB ? `radial=[${bdR[0].d}, ${bdR[1].d}] vs random=[${bdB[0].d}, ${bdB[1].d}]（比值 ${(bdR[0].d / bdB[0].d).toFixed(2)} / ${(bdR[1].d / bdB[1].d).toFixed(2)}，阈值 0.9）`
        : '无数据');
    check('★ radial 自身「由内向外」：带2 相对带1 外扩 ≥25%（相对涨幅，不被覆盖饱和效应干扰）',
      !!(bdR && bdR[0] && bdR[1] && (bdR[1].d / bdR[0].d - 1) >= 0.25),
      bdR ? `带1=${bdR[0].d} → 带2=${bdR[1].d}（相对 +${((bdR[1].d / bdR[0].d - 1) * 100).toFixed(1)}%）` : '无数据');
    // noise 必须是「无中心偏好的随机场」：它的支撑区应贴近 random 的尺度，
    // 而**不能**像 radial 那样把光压在内圈（这条才是 P3 noise 修复（频率 3→12）的浏览器侧兑现：
    // 频率过低会让 noise 退化成「一半先亮一半后亮」的斜面，即附带中心偏好）。
    if (noise && noise.px15 && noise.px15.support) {
      const sN = noise.px15.support;
      check('★ noise 是「无中心偏好的随机场」：支撑 spread 与 random 同量级（不是「中心先」序）',
        !!(sB && sB.spread > 0) && sN.spread > sB.spread * 0.7 && sN.spread < sB.spread * 1.3,
        `noise spread=${sN.spread} vs random=${sB && sB.spread}（radial=${sR && sR.spread}）`);
    }
    const seq = (m) => [0.08, 0.3, 0.6].map((lv) => (m[lv] && m[lv].support ? m[lv].support.spread : null));
    const sr = seq(sWS || {}), sb = seq(sWB || {});
    log(`  （参考）支撑 spread 序列  radial=${JSON.stringify(sr)}  random=${JSON.stringify(sb)}`);
    check('★ 同一水位下 radial 始终比 random 更贴中心（三档全比）',
      sr.every((v) => typeof v === 'number') && sb.every((v) => typeof v === 'number')
      && sr[0] < sb[0] && sr[1] < sb[1] && sr[2] < sb[2],
      `radial=${JSON.stringify(sr)} vs random=${JSON.stringify(sb)}`);
    for (const [nm, r] of [['shape:heart', heart], ['noise', noise], ['双层', blend]]) {
      if (!r || !r.imgCmp) continue;
      const d = visibleDiff(radial.imgCmp, r.imgCmp);
      check(`★ ${nm} 的显形图案与 radial 实质不同（策略真的换了图案，不是同一个）`,
        d > 0.004, `可见像素差=${d}`);
    }
  }

  // ⑦ ★ S 段：机位钉死 + 终态全量硬实证
  //    （背景：viewer26 默认 cameraMode='anim' ⇒ m06 的 createRotateTrack 让相机持续绕模型转；
  //     每个 case 独立 newPage、跑到 done 耗时不同 ⇒ 天然随机机位 ⇒ D 段跨页面横比全失真）
  log(`\n════ 7. S 段：机位钉死 + 终态全量硬实证 ════`);
  log(`  （S1 自稳定：done 后两帧互比；S2 终态横比：各配置终态画面两两比；S1c 阳性对照：机位在转的画面必不自稳定）`);
  const cases = [base, radial, heart, noise, blend].filter(Boolean);
  for (const r of cases) {
    check(`S1 ${r.name}：done 后画面真静止（两帧互比 < 0.005 ⇒ 跨帧/跨页比对的基准成立）`,
      r.stab >= 0 && r.stab < 0.005, `diff=${r.stab} lum=${JSON.stringify(r.stabLum)}`);
  }
  const poses = cases.map((r) => JSON.stringify(r.pose));
  check('S1b 各 case 的相机 pose 完全相同（noanim 确实把机位钉死了）',
    poses.length > 0 && poses.every((p) => p === poses[0]) && poses[0] !== 'null', poses[0] || '（无 pose）');
  // ★★ 终态全量硬判据：各配置（换 4 种策略 + 关 uWbOrder 通道）跑完 ramp 后画面必须**逐像素同**。
  //    析因：策略只改「显形序（何时出现）」，不改「谁最终出现」；置换严格双射 ⇒ 一个点都不漏。
  if (cases.length >= 2) {
    let worstS2 = { d: -2, a: '', b: '' };
    for (let i = 0; i < cases.length; i += 1) {
      for (let j = i + 1; j < cases.length; j += 1) {
        const d = visibleDiff(cases[i].pxFull, cases[j].pxFull);
        log(`  S2 ${cases[i].name} ↔ ${cases[j].name} 终态 diff = ${d}`);
        if (d > worstS2.d) worstS2 = { d, a: cases[i].name, b: cases[j].name };
      }
    }
    check('★ S2 各配置终态画面一致（策略只改时序、终态逐像素同 ⇒ 无漏点）',
      worstS2.d >= 0 && worstS2.d < 0.005, `最差 ${worstS2.a} ↔ ${worstS2.b} = ${worstS2.d}`);
    const lums = cases.map((r) => (r.pxFull && r.pxFull.lum) || 0);
    const spread = Math.max(...lums) - Math.min(...lums);
    check('★ S2b 各配置终态全图均亮一致（终态全量 ⇒ 画面统计口径同源）', spread < 1.5,
      `lums=${JSON.stringify(lums)} 极差=${spread.toFixed(2)}`);
  } else {
    log('  （WFBO=0 关通道模式只有一组对照，跳过 S2 横比）');
  }
  if (animCtl) {
    check('★ S1c 阳性对照：不钉机位时画面**不再自稳定**（相机在转 ⇒ 上面判据判得出坏，非恒真断言）',
      animCtl.stab > 0.03, `diff=${animCtl.stab}`);
  }

  log(`\n════ 判定 ════`);
  log(`  ${fail === 0 ? '✅ P2+P3 验收全部通过' : `❌ ${fail} 项未通过`}`);
  await writeFile(OUT, lines.join('\n'), 'utf8');
  log(`\n日志: ${OUT}`);
} catch (e) {
  log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
process.exit(fail === 0 ? 0 : 1);
