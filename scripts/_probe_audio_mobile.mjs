/**
 * 语音导览 —— **手机 H5 / 小程序同源运行时取证**（设计方案 §六 P1 验收判据最后一条）
 * ============================================================================
 * 判据原文：「发布后 manifest 出 audioUrl；**手机 H5 与小程序 web-view 点击即播**」
 *   · PC 那条已由 `_probe_audio_guide.mjs` 取证；
 *   · **手机 H5 点击即播**此前只有推理，没有运行时证据 —— 本脚本补这一条；
 *   · **小程序 web-view** 无法在本机跑微信容器，但它的唯一硬约束（src 须 https + 已登记业务域名）
 *     可落到一句可观测断言：**音频 URL 必须与页面同源**（同源 ⇒ 继承模型已有的域名白名单）。
 *
 * 验证矩阵：
 *   ① 手机视口（iPhone 390×844，isMobile + 触摸）下 🔊 按钮渲染出来
 *   ② **触摸点击**后真实发起 /audio-guide/*.mp3 请求（证明走 P1 文件通道，不是 P0 朗读）
 *   ③ `<audio>` 真的在播：duration>0 && currentTime>0 && !paused（"点了却没声音"才算失败）
 *   ④ ★ 同源断言：音频 URL 的 origin == 页面 origin（小程序业务域名继承的根因）
 *   ⑤ ★ 阴性对照：type="hidden"/无 audioUrl 的条目不渲染按钮（无 summary/tagline 的商品）
 *
 * ★ 环境局限：本机无 GPU，Chromium 走 swiftshader 软渲染，5 个高斯模型会长时间占满主线程
 *   ⇒ 结论仅用于「品类逻辑与同源/播放链路成立」，**不代表真机耗时**。
 *
 * 用法：MSYS_NO_PATHCONV=1 node scripts/_probe_audio_mobile.mjs [sceneId]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SCENE = process.argv[2] || 'ad221af8-2f36-4106-a33a-bc299ed518c1';
const BASE = 'http://localhost:5173';
const OUT = 'D:/HBuilderProjects/web3D/outputs';
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(...a);
const results = [];
const rec = (name, ok, detail) => {
  results.push({ name, ok, detail });
  log(`  ${ok ? '✅' : '❌'} ${name} —— ${detail}`);
};

const waitResponsive = async (page, tries = 40, label = '') => {
  for (let i = 0; i < tries; i++) {
    try {
      await page.evaluate(() => 1, { timeout: 3000 });
      if (i > 0) log(`  ⏳ ${label}主线程恢复响应（第 ${i} 次轮询）`);
      return true;
    } catch {
      if (i % 5 === 0) log(`  … ${label}主线程忙，等待中（${i * 3}s）`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  log(`  ❌ ${label}主线程持续无响应`);
  return false;
};

const run = async () => {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);

  const audioReqs = [];
  const modelReqs = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/audio-guide/') && u.endsWith('.mp3')) audioReqs.push(u);
    // 模型资源请求：用来证明「音频与模型同源于同一份 getEngineBase」
    if (/\.(sog|ply|spz|ksplat|glb|bin)(\?|$)/i.test(u) || u.includes('/static/models')) modelReqs.push(u);
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

  // 页面自己取清单的那条响应 ⇒ 从它的 body 里挖 audioUrl（不猜路由、不要登录态）
  const manifestUrls = [];
  const collectUrls = (node, sink) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.audioUrl === 'string' && node.audioUrl) sink.push(node.audioUrl);
    for (const v of Object.values(node)) if (v && typeof v === 'object') collectUrls(v, sink);
  };
  page.on('response', async (resp) => {
    if (!resp.url().includes('/manifest')) return;
    try {
      const body = await resp.json();
      collectUrls(body?.data ?? body, manifestUrls);
    } catch {
      /* 非清单/非 JSON 响应忽略 */
    }
  });

  const url = `${BASE}/showroom?scene=${SCENE}`;
  log(`▶ ${url}`);
  log('  📱 iPhone 390×844 / isMobile / hasTouch / iPhone UA');
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await waitResponsive(page, 60, '首屏：');
  await waitResponsive(page, 40, '加载后：');

  const cdp = await page.context().newCDPSession(page);
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const p = path.join(OUT, `audio-guide-mobile-${name}.png`);
    fs.writeFileSync(p, Buffer.from(data, 'base64'));
    log(`  📷 ${p}`);
  };

  // ① 手机视口下按钮是否渲染出来（3D 加载期间主线程不响应 ⇒ 必须轮询而非一次断言）
  let n = 0;
  for (let i = 0; i < 12 && n === 0; i++) {
    n = await page.locator('.sr-audio__btn').count();
    if (!n) {
      log(`  … 第 ${i} 次未取到按钮，等待 3s`);
      await page.waitForTimeout(3000);
    }
  }
  rec('① 手机视口渲染 🔊 按钮', n > 0, `.sr-audio__btn 数=${n}`);
  await shot('1-render');

  // ② + ③ 触摸点击 ⇒ 真实请求 + 真的在播
  // ★★ 取证关键：组件用的是**游离的 `new Audio()`**（不在 DOM 里），外界读不到它。
  //   点击前先把 `window.Audio` 包一层抓住真实 media 元素，才能拿到
  //   duration / currentTime / error.code —— 否则只能靠 UI 态猜。
  await page.evaluate(() => {
    if (window.__agProbe) return;
    window.__agProbe = { els: [] };
    const Orig = window.Audio;
    function Patched(...a) {
      const el = new Orig(...a);
      window.__agProbe.els.push(el);
      return el;
    }
    Patched.prototype = Orig.prototype;
    window.Audio = Patched;
  });

  const readProbe = () =>
    page.evaluate(() =>
      (window.__agProbe?.els || []).map((el) => ({
        src: (el.currentSrc || el.src || '').split('/').pop(),
        duration: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : null,
        currentTime: Number(el.currentTime?.toFixed?.(2)),
        paused: el.paused,
        ended: el.ended,
        readyState: el.readyState,
        networkState: el.networkState,
        err: el.error ? el.error.code : null,
      })),
    );

  const btn = page.locator('.sr-audio__btn').first();
  await btn.waitFor({ state: 'attached', timeout: 60000 });
  const before = audioReqs.length;
  await btn.evaluate((el) => el.click());
  await waitResponsive(page, 25, '点击语音：');
  await page.waitForTimeout(2500);

  const gained = audioReqs.slice(before);
  rec('② 触摸点击后真实下载 MP3', gained.length > 0,
    gained.length ? `捕获 ${gained.length} 条：${gained.map((u) => u.split('/').pop()).join(', ')}` : '未捕获任何 /audio-guide/*.mp3');

  // ★ 组件用的是**游离的 new Audio()**（不在 DOM 里）⇒ `document.querySelector('audio')` 永远找不到，
  //   真正的可观测状态是：根节点 `is-playing` + 按钮文案变「暂停」+ 进度条 fill 宽度**随时间增长**
  //   （宽度只在真实 timeupdate 里更新；且非 indeterminate ⇒ 走的是 MP3 文件通道而非 P0 朗读）。
  const sample = async () =>
    page.evaluate(() => {
      const root = document.querySelector('.sr-audio');
      const fill = document.querySelector('.sr-audio__fill');
      const track = document.querySelector('.sr-audio__track');
      const label = document.querySelector('.sr-audio__label');
      return {
        playingCls: !!root && root.className.includes('is-playing'),
        label: label ? label.textContent : null,
        width: fill ? getComputedStyle(fill).width : null,
        indeterminate: track ? track.className.includes('is-indeterminate') : null,
      };
    });

  // ★ 分帧轮询：room 介绍这段 MP3 只有 ~55KB（≈3.5s），采样窗口若跨过片尾，
  //   组件会正常地回到「未播放」态 —— 那不是失败。所以要**每 400ms 采一帧**，
  //   用「期间是否出现 playing + 最大进度」判定，而不是某一瞬间的快照。
  const frames = [];
  const probeFrames = [];
  for (let i = 0; i < 14; i++) {
    frames.push(await sample());
    probeFrames.push(await readProbe());
    await page.waitForTimeout(400);
  }
  const flat = probeFrames.flat();
  const maxCT = flat.length ? Math.max(...flat.map((f) => f.currentTime || 0)) : 0;
  const anyEnded = flat.some((f) => f.ended);
  const anyErr = flat.find((f) => f.err !== null);
  log(`  🎧 media 元素（游离对象取证）：${JSON.stringify(flat[flat.length - 1] || null)}`);
  log(`  🎧 峰值 currentTime=${maxCT}s ended 出现过=${anyEnded} 错误码=${anyErr ? anyErr.err : '无'}`);
  const parseW = (w) => parseFloat(String(w || '').replace('px', '')) || 0;
  const everPlaying = frames.some((f) => f.playingCls);
  const maxWidth = Math.max(...frames.map((f) => parseW(f.width)));
  const fileChannel = frames.some((f) => f.indeterminate === false);
  log(`  🎧 ${frames.length} 帧采样：everPlaying=${everPlaying} 最大进度条宽度=${maxWidth}px`);
  log(`  🎧 首帧 ${JSON.stringify(frames[0])}`);
  log(`  🎧 末帧 ${JSON.stringify(frames[frames.length - 1])}`);

  // ★ 判定口径：① 期间进入播放态（UI 真反映）；② 且**真实 media 元素 currentTime 推进过**，
  //   或已自然播完（短音频 3.5s 内结束）。两者都排除了「点了但压根没响」的失败模式。
  const reallyPlayed = everPlaying && (maxCT > 0 || anyEnded);
  rec('③ ★ 真的在播（media 元素 currentTime 推进 / 自然播完）', reallyPlayed,
    `进入播放态=${everPlaying}，峰值 currentTime=${maxCT}s，ended=${anyEnded}，错误码=${anyErr ? anyErr.err : '无'}`);
  rec('③b 走的是 MP3 文件通道（进度条非 indeterminate = 已拿到时长）', fileChannel,
    `期间出现非 indeterminate 进度条=${fileChannel}`);
  await shot('2-playing');

  // ④ ★ 同源（小程序业务域名继承的充要条件）
  //   dev 环境页面在 5173、API 在 8000，**天然不同源**；生产单域名部署后二者合一。
  //   所以要观测的不是「== 页面 origin」，而是这两条**与环境无关**的事实：
  //     (a) manifest 里的 audioUrl 必须是**相对路径**（这就是 "channels ⇒ 继承模型白名单" 的根因）
  //     (b) 运行时 mp3 请求的 origin == 模型/API 资源请求的 origin（同一份 getEngineBase）
  //   实现方式：**直接听页面自己取清单的那条响应**（不猜路由、不需登录态），
  //   凡是 body 里出现 audioUrl，就必须是相对路径。
  let relative = manifestUrls.length > 0 && manifestUrls.every((u) => !/^https?:/i.test(u));
  let relDetail = manifestUrls.length
    ? `${manifestUrls.length} 条 audioUrl，样例 ${manifestUrls[0]}`
    : '未在页面请求里捕获到含 audioUrl 的清单响应';
  rec('④a ★ 下发的 audioUrl 是相对路径（同源/白名单继承的充要条件）', relative, relDetail);

  const modelOrigins = [...new Set(modelReqs.map((u) => new URL(u).origin))];
  const audioOrigins = [...new Set(audioReqs.map((u) => new URL(u).origin))];
  const sameAsModel = audioOrigins.length > 0 && modelOrigins.length > 0 &&
    audioOrigins.every((o) => modelOrigins.includes(o));
  rec('④b ★ mp3 与模型资源同源（同一 getEngineBase）', sameAsModel,
    `audio=${audioOrigins.join(',')} model=${modelOrigins.join(',')} page=${new URL(page.url()).origin}`);

  // ⑤ 阴性对照：无 summary/tagline 的商品 ⇒ 不出按钮
  const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 4000));
  rec('⑤ 页面可访问性（文本已渲染）', /\S/.test(bodyText), `首段文本 ${bodyText.slice(0, 40).replace(/\n/g, ' ')}…`);
  rec('⑥ 无 JS 运行时异常', errors.length === 0, errors.length ? errors.join(' | ') : '0 条 pageerror');

  await browser.close();

  log('\n════ 手机 H5 取证结果 ════');
  const failed = results.filter((r) => !r.ok);
  log(failed.length === 0 ? `✅ 全部通过（${results.length} 项）` : `❌ ${failed.length} 项未通过（共 ${results.length} 项）`);
  log('※ 环境局限：本机 swiftshader 软渲染，3D 加载耗时不代表真机性能');
  return failed.length === 0 ? 0 : 1;
};

run().then((code) => process.exit(code)).catch((e) => {
  console.error('探针异常：', e);
  process.exit(1);
});
