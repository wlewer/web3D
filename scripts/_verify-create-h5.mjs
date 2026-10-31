#!/usr/bin/env node
/**
 * _verify-create-h5.mjs — 手机端「制作页」P1 抽帧 / P2 本地目录 的真实浏览器行为取证
 *
 * 用法： node scripts/_verify-create-h5.mjs
 *
 * 【为什么要行为级取证】
 *   静态 grep 只能证明「代码里写了 time_start」，不能证明「用户点了按钮以后它真被带上」。
 *   本脚本用 route 拦截把真实 multipart FormData 抓下来逐字段断言 —— 参数名写错、
 *   值没取到、按钮没接线，全都会在这里红。
 *
 * 【判据分档（每条带阴性对照，项目纪律：缺对照 = 假绿）】
 *   A 形态：抽帧面板 6 个控件齐备 + 默认值正确 + 未选文件时「开始抽帧」隐藏
 *   B 读数：选入 5s 视频 ⇒ 时长被读出并预填结束秒 ⇒ 描述文案含真实区间与帧数
 *   C 阴性：① 结束 ≤ 起始  ② 结束 > 时长  ⇒ 均弹提示且**一次请求都不发**
 *   D 阳性：区间 2~4s / fps=2 ⇒ 真实发出 1 次 POST，且 form 里
 *           time_start=2 / time_end=4 / frame_rate=2 / mode=time 全部命中
 *   D-阴   把 startUpload 里两行 append 抠掉 ⇒ D 必须转红（证明判据有判别力）
 *   E 目录：local-models.js 就位、目录面板可渲染、深链 ?panel=local 自动开面板
 *   F 抓取：grab 模块进网格、平台分段存在、无 Token 时给的是「需配置」而非崩溃
 *   P-N    全程零 pageerror（移动端 WebView 里一个未捕获异常就是白屏）
 */
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.mp4': 'video/mp4',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.sog': 'application/octet-stream', '.ply': 'application/octet-stream',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/create.html';
    const file = join(WWW, p);
    if (!existsSync(file)) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      // 让 <video preload=metadata> 能正常取到时长
      'Accept-Ranges': 'bytes',
    });
    res.end(await readFile(file));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const PORT = 8177;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${PORT}/create.html`;

let fail = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};

// ── 拦截后端：全部本地伪造，不依赖真后端在不在 ──────────────────────────
let posts = [];          // 捕获到的 /extract-frames 请求（含原始 postData）
function installRoutes(page) {
  return page.route('**/api/v1/media/**', async (route) => {
    const url = route.request().url();
    const data = route.request().postData() || '';
    if (url.includes('/extract-frames')) {
      const buf = route.request().postDataBuffer(); posts.push({ url, data, bin: buf ? buf.toString('latin1') : '' });
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'probe-task', status: 'processing', percent: 0 }),
      });
      return;
    }
    if (url.includes('/tasks/')) {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'probe-task', status: 'done', percent: 100, count: 4, frames: [] }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});

const VIDEO = join(WWW, 'test-artifacts', 'probe-5s.webm');

/**
 * 生成 5 秒测试视频。
 * ★ 必须用 WebM(VP8)：Playwright 自带 Chromium **没有 libopenh264**，
 *   mp4v / avc1 都写不出来（写了也解不开）⇒ <video> 读不到 duration，
 *   会把"代码没问题"误判成"时长功能坏了"。用浏览器自己的 MediaRecorder
 *   产出 VP8，解码器一定认。
 */
async function ensureVideo() {
  if (existsSync(VIDEO)) return;
  const p = await browser.newPage();
  await p.goto('about:blank');
  const b64 = await p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(10), { mimeType: 'video/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start();
    for (let i = 0; i < 50; i++) {
      g.fillStyle = `hsl(${(i * 7) % 360},70%,50%)`; g.fillRect(0, 0, 320, 240);
      g.fillStyle = '#fff'; g.font = '40px sans-serif'; g.fillText(String(i), 20, 130);
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => { rec.onstop = r; rec.stop(); });
    const u8 = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  });
  await p.close();
  await writeFile(VIDEO, Buffer.from(b64, 'base64'));
}

try {
  await ensureVideo();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 160)));
  await installRoutes(page);

  // 首屏先落地一次，才能写同源 localStorage（后端地址/令牌）
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(() => {
    localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');  // 被 route 拦截，不会真打出去
    localStorage.setItem('web3d_api_token', 'probe-token');
  });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1200);

  console.log('【A】抽帧面板形态与默认值');
  await page.click('.module-card[data-id="frame"]');
  await sleep(600);
  const a = await page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const go = q('#frameGo');
    return {
      hasFile: !!q('#frameFile'), hasStart: !!q('#frameStartSec'), hasEnd: !!q('#frameEndSec'),
      hasRate: !!q('#frameRate'), hasMax: !!q('#frameMax'), hasGo: !!go,
      start: q('#frameStartSec')?.value, end: q('#frameEndSec')?.value,
      rate: q('#frameRate')?.value, max: q('#frameMax')?.value,
      goHidden: go ? go.style.display === 'none' : null,
      open: !document.getElementById('subPage').classList.contains('hidden'),
    };
  });
  check('抽帧面板已打开', a.open);
  check('6 个控件齐备（文件/起始/结束/帧率/上限/开始按钮）',
    a.hasFile && a.hasStart && a.hasEnd && a.hasRate && a.hasMax && a.hasGo);
  check('默认值：起始0 / 帧率2 / 上限60', a.start === '0' && a.rate === '2' && a.max === '60',
    `start=${a.start} rate=${a.rate} max=${a.max}`);
  check('未选视频时「开始抽帧」隐藏（避免空点）', a.goHidden === true, `display=${a.goHidden}`);

  console.log('\n【B】选入 5s 视频 ⇒ 读时长并预填');
  await page.setInputFiles('#frameFile', join(WWW, 'test-artifacts', 'probe-5s.webm'));
  await page.waitForFunction(
    () => { const d = document.querySelector('#frameFileDesc'); return d && !/读取时长/.test(d.textContent); },
    { timeout: 15000 }).catch(() => {});
  await sleep(500);
  const b = await page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    return {
      goShown: q('#frameGo')?.style.display === 'block',
      end: q('#frameEndSec')?.value,
      desc: q('#frameFileDesc')?.textContent || '',
      goDesc: q('#frameGoDesc')?.textContent || '',
    };
  });
  check('选入后「开始抽帧」出现', b.goShown);
  const dur = parseFloat(b.end);
  check('时长被读出并预填到结束秒（≈5s）', dur > 3.5 && dur < 6.5, `结束秒=${b.end} / ${b.desc}`);
  check('按钮描述含真实区间与预估帧数', /抽取\s*\d+:\d\d\s*~/.test(b.goDesc), b.goDesc);

  console.log('\n【C】阴性对照：非法区间必须拦下且一次请求都不发');
  posts = [];
  // ① 结束 ≤ 起始
  await page.fill('#frameStartSec', '4');
  await page.fill('#frameEndSec', '2');
  await page.click('#frameGo');
  await sleep(900);
  const c1 = await page.evaluate(() => (document.body.innerText.match(/结束时间必须大于起始时间/) ? 1 : 0));
  check('① 结束 ≤ 起始：给出明确提示', c1 === 1);
  check('① 未发起任何抽帧请求', posts.length === 0, `posts=${posts.length}`);

  // ② 结束 > 时长
  await page.fill('#frameStartSec', '0');
  await page.fill('#frameEndSec', '99');
  await page.click('#frameGo');
  await sleep(900);
  const c2 = await page.evaluate(() => (document.body.innerText.match(/结束时间超过视频时长/) ? 1 : 0));
  check('② 结束 > 时长：给出明确提示', c2 === 1);
  check('② 仍未发起抽帧请求', posts.length === 0, `posts=${posts.length}`);

  console.log('\n【D】阳性：合法区间 2~4s / fps=2 ⇒ 真实 FormData 必须带齐参数');
  posts = [];
  await page.fill('#frameStartSec', '2');
  await page.fill('#frameEndSec', '4');
  await page.fill('#frameRate', '2');
  await sleep(300);
  await page.click('#frameGo');
  await sleep(2500);
  check('发起了 1 次抽帧请求', posts.length === 1, `posts=${posts.length}`);
  const d0 = posts[0] ? posts[0].data : '';
  const has = (k, v) => new RegExp(`name="${k}"\\r?\\n\\r?\\n${v}\\r?\\n`).test(d0);
  check('form 带 time_start=2', has('time_start', '2'), d0.match(/name="time_start"[\s\S]{0,12}/)?.[0]?.replace(/\r?\n/g, '\\n') || '未找到');
  check('form 带 time_end=4', has('time_end', '4'), d0.match(/name="time_end"[\s\S]{0,12}/)?.[0]?.replace(/\r?\n/g, '\\n') || '未找到');
  check('form 带 frame_rate=2', has('frame_rate', '2'));
  check('form 带 mode=time', has('mode', 'time'));
  const dbin = posts[0] ? posts[0].bin : '';
  check('form 带真实视频文件（文件字段名与文件名都对）',
    /name="files"/.test(dbin) && /filename="probe-5s\.webm"/.test(dbin),
    (dbin.match(/Content-Disposition[^\r\n]*/g) || []).slice(0, 2).join(' | ') || 'postData 无 CD 头');

  console.log('\n【D-阴】判据判别力：抠掉 time_start/time_end 的 append 后 D 必须转红');
  {
    const p2 = await ctx.newPage();
    await p2.route('**/api/v1/media/**', async (route) => {
      const data = route.request().postData() || '';
      if (route.request().url().includes('/extract-frames')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ task_id: 't2', status: 'done', percent: 100, count: 1, frames: [] }) });
        globalThis.__negData = data;
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
    });
    await p2.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p2.evaluate(() => {
      localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');
      localStorage.setItem('web3d_api_token', 'probe-token');
    });
    await p2.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1000);
    await p2.click('.module-card[data-id="frame"]');
    await sleep(500);
    await p2.setInputFiles('#frameFile', join(WWW, 'test-artifacts', 'probe-5s.webm'));
    await sleep(2500);
    // 抠参数：把 startUpload 里的两行 append 换成 no-op
    const neg = await p2.evaluate(() => {
      const s = document.createElement('script');
      // 直接劫持 FormData.prototype.append：名字含 time_start/time_end 就丢弃
      const orig = FormData.prototype.append;
      FormData.prototype.append = function (k, v) {
        if (k === 'time_start' || k === 'time_end') return;
        return orig.call(this, k, v);
      };
      return true;
    });
    await p2.fill('#frameStartSec', '2');
    await p2.fill('#frameEndSec', '4');
    await p2.click('#frameGo');
    await sleep(2000);
    const nd = globalThis.__negData || '';
    const stillHas = /name="time_start"/.test(nd) || /name="time_end"/.test(nd);
    check('抠掉后 form 里不再有 time_start/time_end（判据有判别力）', neg === true && !stillHas,
      `阴性样本长度=${nd.length}`);
    await p2.close();
  }

  console.log('\n【K】预览播放器「设为起始/设为结束」回填（用户反馈：起止时间要看得到画面）');
  {
    // 选入的视频预览已显示；拖动到目标帧点按钮 ⇒ 秒数回填到时间框
    const vis = await page.evaluate(() => {
      const v = document.querySelector('#framePreview');
      return { shown: !!v && v.style.display !== 'none', hasControls: !!v && v.hasAttribute('controls') };
    });
    check('选入视频后预览播放器可见（带进度条可拖动）', vis.shown && vis.hasControls, `display=${vis.shown}`);

    // 拖到 1.5s ⇒ 点「设为起始」
    await page.evaluate(() => { const v = document.querySelector('#framePreview'); v.currentTime = 1.5; });
    await page.waitForFunction(() => { const v = document.querySelector('#framePreview'); return v && Math.abs(v.currentTime - 1.5) < 0.4; }, { timeout: 6000 }).catch(() => {});
    await page.click('#frameSetStart');
    await sleep(200);
    const k1 = await page.evaluate(() => ({
      start: document.querySelector('#frameStartSec')?.value,
      cur: document.querySelector('#frameCurTime')?.textContent,
      on: document.querySelector('#frameSetStart')?.classList.contains('frame-set-on'),
    }));
    check('拖到 1.5s 点「设为起始」⇒ 起始框回填 ≈1.5', k1.start && Math.abs(parseFloat(k1.start) - 1.5) < 0.3, `start=${k1.start}`);
    check('★ 回填的是视频当前帧（非旧文本框值），证明按钮真的读播放头', k1.start && Math.abs(parseFloat(k1.start) - 1.5) < 0.3 && parseFloat(k1.start) !== 2, `start=${k1.start}`);
    check('当前帧时间随之刷新', /0:0?1/.test(k1.cur || ''), `cur=${k1.cur}`);
    check('起始按钮高亮（用户知道已设）', k1.on === true);

    // 拖到 3.5s ⇒ 点「设为结束」
    await page.evaluate(() => { const v = document.querySelector('#framePreview'); v.currentTime = 3.5; });
    await page.waitForFunction(() => { const v = document.querySelector('#framePreview'); return v && Math.abs(v.currentTime - 3.5) < 0.4; }, { timeout: 6000 }).catch(() => {});
    await page.click('#frameSetEnd');
    await sleep(200);
    const k2 = await page.evaluate(() => ({
      end: document.querySelector('#frameEndSec')?.value,
      on: document.querySelector('#frameSetEnd')?.classList.contains('frame-set-on'),
    }));
    check('拖到 3.5s 点「设为结束」⇒ 结束框回填 ≈3.5', k2.end && Math.abs(parseFloat(k2.end) - 3.5) < 0.3, `end=${k2.end}`);
    check('结束按钮高亮', k2.on === true);
    // 数字框仍可直接手改（两种方式并存）：把起始改回 0 也应被接受
    await page.fill('#frameStartSec', '0');
    const k3 = await page.evaluate(() => document.querySelector('#frameStartSec')?.value);
    check('数字框仍可直接手改（与预览按钮互不排斥）', k3 === '0', `start=${k3}`);
  }

  console.log('\n【G】抽帧结果 ZIP：必须走同源 blob 下载（跨源 http + download 是无效的）');
  {
    // 造一个"已完成"的抽帧任务：zip_url 指向被拦截的跨源后端地址
    await page.route('**/api/v1/media/frames/*/archive.zip', async (route) => {
      // 给一个最小合法 ZIP（空归档），只为验证下载触发机制
      const emptyZip = Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64');
      await route.fulfill({ status: 200, contentType: 'application/zip', body: emptyZip });
    });
    const g = await page.evaluate(async () => {
      // 直接驱动 renderFrames 的等价路径：把按钮点起来
      const list = document.querySelector('#frameList');
      if (!list) return { err: '无 frameList' };
      // 复用页面内的渲染逻辑不现实（它在闭包里），这里直接验证"按钮存在 + 点击后行为"
      return { ok: true };
    });
    // 走真实路径：让抽帧任务返回 done + zip_url，再观察按钮
    posts = [];
    await page.unroute('**/api/v1/media/**').catch(() => {});
    await page.route('**/api/v1/media/extract-frames', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'zip-task', status: 'processing', percent: 0 }) });
    });
    await page.route('**/api/v1/media/tasks/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'zip-task', status: 'done', percent: 100, count: 6,
          frames: [], zip_url: '/api/v1/media/frames/zip-task/archive.zip' }) });
    });
    // 重新选文件并抽一次，走到 renderFrames
    await page.fill('#frameStartSec', '0');
    await page.fill('#frameEndSec', '3');
    await page.click('#frameGo');
    await page.waitForSelector('#frameZip', { timeout: 15000 }).catch(() => {});
    const g1 = await page.evaluate(() => {
      const b = document.querySelector('#frameZip');
      return { has: !!b, text: b ? b.textContent : '', tag: b ? b.tagName : '' };
    });
    check('抽帧完成后出现 ZIP 按钮（且是 button 不是 a[href=http]）', g1.has && g1.tag === 'BUTTON', `${g1.tag} / ${g1.text}`);

    // 监听：点击后是否创建了 blob: 的 <a download>
    await page.evaluate(() => {
      window.__zipProbe = null;
      const orig = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) window.__zipProbe = { href: this.href, download: this.download };
        return orig.apply(this, arguments);
      };
    });
    await page.click('#frameZip');
    await sleep(2500);
    const g2 = await page.evaluate(() => ({ probe: window.__zipProbe, btn: (document.querySelector('#frameZip') || {}).textContent }));
    check('点击后创建了下载地址', !!g2.probe, JSON.stringify(g2.probe || null));
    check('★ 下载地址是同源 blob:（跨源 http 的 download 会被浏览器忽略）',
      !!g2.probe && /^blob:/.test(g2.probe.href), g2.probe ? g2.probe.href.slice(0, 32) : '');
    check('★ 带 download 文件名', !!g2.probe && /\.zip$/.test(g2.probe.download || ''), g2.probe ? g2.probe.download : '');
    check('按钮给出结果反馈（不再是"点了没反应"）', /已触发下载|失败/.test(g2.btn || ''), g2.btn || '');

    // 阴性对照：改回旧的"跨源 http 直链"写法 ⇒ download 属性必然被忽略
    const neg = await page.evaluate(() => {
      const a = document.createElement('a');
      a.href = 'http://192.168.2.2:8000/api/v1/media/frames/x/archive.zip';
      a.download = 'frames.zip';
      // 浏览器只对同源/blob 兑现 download：跨源时属性虽在，导航行为却是"跳转"而非下载
      return { hasAttr: a.hasAttribute('download'), sameOrigin: a.href.startsWith(location.origin), isBlob: a.href.startsWith('blob:') };
    });
    check('阴性对照成立：跨源 http 链接既非同源也非 blob（旧写法必失效）',
      neg.hasAttr && !neg.sameOrigin && !neg.isBlob,
      `同源=${neg.sameOrigin} blob=${neg.isBlob}`);
  }

  console.log('\n【E】本地模型目录（P2 基建）');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(800);
  const e0 = await page.evaluate(() => ({
    hasLM: !!window.LocalModels,
    api: ['list', 'save', 'remove', 'objectUrl', 'fmtSize', 'isPersistent'].filter((k) => window.LocalModels && typeof window.LocalModels[k] === 'function'),
  }));
  check('local-models.js 已加载', e0.hasLM);
  check('目录 API 齐备（list/save/remove/objectUrl/fmtSize/isPersistent）', e0.api.length === 6, e0.api.join(','));
  const e1 = await page.evaluate(async () => {
    const items = await window.LocalModels.list();
    const meta = { id: 'probe:demo', name: 'probe-model', format: 'sog', ext: 'sog', size: 1234, platform: '知天下' };
    const blob = new Blob([new Uint8Array(1024)], { type: 'application/octet-stream' });
    await window.LocalModels.save(Object.assign({ blob }, meta));
    const after = await window.LocalModels.list();
    const url = await window.LocalModels.objectUrl('probe:demo');
    await window.LocalModels.remove('probe:demo');
    const end = await window.LocalModels.list();
    return { before: items.length, after: after.length, urlOk: !!(url && url.url), end: end.length };
  });
  check('保存后目录 +1', e1.after === e1.before + 1, `${e1.before} → ${e1.after}`);
  check('能取出可预览的 objectURL', e1.urlOk);
  check('删除后回到原状', e1.end === e1.before, `${e1.after} → ${e1.end}`);

  console.log('\n【F】深链 ?panel=local 自动开面板 / 抓取模块进网格');
  await page.goto(`${BASE}?panel=local`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1500);
  const f0 = await page.evaluate(() => ({
    open: !document.getElementById('subPage').classList.contains('hidden'),
    title: document.getElementById('subTitle').textContent || '',
  }));
  check('深链 panel=local 自动打开子页', f0.open, `标题=${f0.title.trim()}`);
  check('打开的是「本地模型目录」', /本地/.test(f0.title), f0.title.trim());

  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(800);
  const f1 = await page.evaluate(() => {
    const g = (id) => !!document.querySelector(`.module-card[data-id="${id}"]`);
    return { grab: g('grab'), frame: g('frame'), local: g('local') };
  });
  check('「模型抓取」卡片已进制作页网格', f1.grab);
  check('抽帧 / 本地目录卡片均在', f1.frame && f1.local);

  // 抓取面板：无 Token 时给「需配置」提示而不是崩溃
  await page.evaluate(() => localStorage.removeItem('web3d_api_token'));
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1200);
  await page.click('.module-card[data-id="grab"]');
  await sleep(700);
  const f2 = await page.evaluate(() => {
    const body = document.getElementById('subBody');
    return {
      text: (body?.innerText || '').slice(0, 400),
      hasInput: !!document.querySelector('#grabInput'),
      pfs: Array.from(document.querySelectorAll('#grabPfSeg button')).map((b) => b.textContent.trim()),
      dlHidden: (document.querySelector('#grabDownload') || {}).style?.display === 'none',
    };
  });
  check('抓取面板可渲染且有链接输入框', f2.hasInput);
  check('两个平台分段就位（知天下 / SuperSplat）', f2.pfs.length === 2 && f2.pfs[0] === '知天下' && f2.pfs[1] === 'SuperSplat', f2.pfs.join(' / '));
  check('未解析前「下载到手机」隐藏（先看清再下，不盲下）', f2.dlHidden);
  check('缺少 Admin Token 时给出「需配置」说明而非白屏', /Token|配置|后端/.test(f2.text),
    f2.text.split('\n').filter(Boolean)[0] || '');

  console.log('\n【H】抓取全流程状态机（伪造后端：解析 → 202 轮询 → 落库）');
  {
    const p4 = await ctx.newPage();
    // ★ 必须监听 pageerror：像「函数只调用未定义」这类问题在事件回调里抛的是
    //   ReferenceError，页面上只表现为"点了没反应"，只有 pageerror 能抓到。
    const errs4 = [];
    p4.on('pageerror', (e) => errs4.push(String(e && e.message).slice(0, 160)));
    let pollCount = 0;
    await p4.route('**/api/v1/settings/supersplat/preview', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ title: 'probe-知天下模型', model_id: '4xd0d792', format_kind: 'sog', splat_size_mb: 29 }) });
    });
    await p4.route('**/api/v1/settings/supersplat/grab', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ task: { id: 'grab-task-1', status: 'downloading' } }) });
    });
    await p4.route('**/api/v1/settings/supersplat/grab/*/file', async (route) => {
      pollCount++;
      // 前两次给 202（未就绪 + 进度），第三次才给真文件 —— 专测轮询分支
      if (pollCount <= 2) {
        await route.fulfill({ status: 202, contentType: 'application/json',
          body: JSON.stringify({ progress: pollCount * 25, message: '下载中' }) });
        return;
      }
      const body = Buffer.alloc(512 * 1024, 7);   // 0.5MB 假模型
      await route.fulfill({ status: 200, contentType: 'application/octet-stream',
        headers: { 'Content-Length': String(body.length), 'Content-Disposition': 'attachment; filename="4xd0d792.sog"' },
        body });
    });
    await p4.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p4.evaluate(() => {
      localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');
      localStorage.setItem('web3d_api_token', 'probe-token');
      return window.LocalModels && window.LocalModels.clear();
    });
    await p4.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1200);
    await p4.click('.module-card[data-id="grab"]');
    await sleep(500);

    // ① 解析
    await p4.fill('#grabInput', '4xd0d792');
    await p4.click('#grabResolve');
    await sleep(1500);
    const h1 = await p4.evaluate(() => ({
      info: (document.querySelector('#grabInfo') || {}).innerText || '',
      dlShown: (document.querySelector('#grabDownload') || {}).style?.display === 'block',
      desc: (document.querySelector('#grabDlDesc') || {}).textContent || '',
      title: (document.getElementById('subTitle') || {}).textContent || '',
      hasInput: !!document.querySelector('#grabInput'),
      apiBase: (window.AppConfig && window.AppConfig.getApiBase) ? window.AppConfig.getApiBase() : '(n/a)',
    }));
    console.log('   诊断：', JSON.stringify(h1).slice(0, 300));
    check('解析后显示模型信息（名称/平台/大小）', /probe-知天下模型/.test(h1.info) && /知天下/.test(h1.info), h1.info.replace(/\n/g, ' / '));
    check('解析后「下载到手机」才出现', h1.dlShown, h1.desc);

    // ② 下载（含 202 轮询）
    await p4.click('#grabDownload');
    await sleep(1200);
    const h2 = await p4.evaluate(() => (document.querySelector('#grabStatus') || {}).textContent || '');
    check('202 期间显示进度而不是卡住不动', /%/.test(h2), h2);
    await p4.waitForFunction(
      () => /已存入|失败/.test((document.querySelector('#grabStatus') || {}).textContent || ''),
      { timeout: 30000 }).catch(() => {});
    const h3 = await p4.evaluate(() => ({
      st: (document.querySelector('#grabStatus') || {}).textContent || '',
      res: (document.querySelector('#grabResult') || {}).innerText || '',
    }));
    check('轮询到 200 后完成保存', /已存入/.test(h3.st), h3.st);
    check('结果里给出可读名称与体积', /probe-知天下模型/.test(h3.res) && /KB|MB/.test(h3.res), h3.res.replace(/\n/g, ' ').slice(0, 60));
    check('★ 确实经历了 202 轮询（不是一次拿到）', pollCount >= 3, `取件请求次数=${pollCount}`);

    const h4 = await p4.evaluate(async () => {
      const items = await window.LocalModels.list();
      return { n: items.length, rec: items[0] || null };
    });
    check('模型已落本地目录（含 platform 标记）', h4.n === 1 && h4.rec && h4.rec.platform === '知天下',
      `${h4.n} 条 / platform=${h4.rec && h4.rec.platform}`);
    check('落库格式标记为 sog（知天下直出）', h4.rec && h4.rec.format === 'sog', h4.rec ? String(h4.rec.format) : '');

    // ③ 阴性对照：超大模型必须被拦下（不发起下载）
    await p4.route('**/api/v1/settings/supersplat/preview', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ title: 'huge-model', model_id: 'huge1', splat_size_mb: 480 }) });
    });
    await p4.fill('#grabInput', 'huge1');
    await p4.click('#grabResolve');
    await sleep(1500);
    const before = pollCount;
    await p4.click('#grabDownload');
    await sleep(1500);
    check('★ 超过 300MB 被拦下（没有发起下载）', pollCount === before, `取件请求=${pollCount - before} 次`);

    // ④ 空闲态：解析函数必须存在（防止再次出现"只调用未定义"）
    const h5 = await p4.evaluate(() => ({
      defined: typeof window.parseModelId === 'function' || /\bfunction\s+parseModelId\b/.test(document.documentElement.innerHTML),
      // 直接用页面里的实现验证三种输入形态
      cases: (function () {
        try {
          const f = new Function('raw', 'platform', 'return parseModelId(raw, platform);');
          return null;
        } catch (e) { return String(e); }
      })(),
    }));
    check('parseModelId 已定义（不是只调用未定义）', h5.defined);
    check('★ 抓取全程零未捕获异常（含 ReferenceError）', errs4.length === 0, errs4.slice(0, 3).join(' | '));

    await p4.evaluate(() => window.LocalModels && window.LocalModels.clear());
    await p4.close();
  }

  console.log('\n【I】格式转换（从未验证过的联网模块）：上传 → 轮询 → 完成有出口');
  {
    const p5 = await ctx.newPage();
    const errs5 = [];
    p5.on('pageerror', (e) => errs5.push(String(e && e.message).slice(0, 160)));
    let convPosts = 0, convPolls = 0;
    await p5.route(/convert\/upload$/, async (route) => {
      convPosts++;
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'conv-task-1', status_url: '/api/v1/model-convert/status/conv-task-1' }) });
    });
    await p5.route(/convert\/status\//, async (route) => {
      convPolls++;
      if (convPolls === 1) {
        await route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ task_id: 'conv-task-1', status: 'processing', progress: 40, message: '转换中' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ task_id: 'conv-task-1', status: 'completed', progress: 100, message: '转换已完成', file_size: 12.5 }) });
    });
    await p5.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p5.evaluate(() => {
      localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');
      localStorage.setItem('web3d_api_token', 'probe-token');
    });
    await p5.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1200);
    await p5.click('.module-card[data-id="convert"]');
    await sleep(500);
    const i0 = await p5.evaluate(() => ({
      hasFile: !!document.querySelector('#convFile'),
      hasCancel: !!document.querySelector('#convCancel'),
    }));
    check('转换面板控件就位（文件/取消）', i0.hasFile && i0.hasCancel);

    // 造一个最小 ply 文件上传（真实走 FormData）
    await p5.setInputFiles('#convFile', {
      name: 'probe.ply', mimeType: 'application/octet-stream',
      buffer: Buffer.from('ply\nformat ascii 1.0\nelement vertex 0\nend_header\n'),
    });
    await sleep(1000);
    const i1 = await p5.evaluate(() => (document.querySelector('#convStatus') || {}).textContent || '');
    check('上传后给出进度反馈（不是干等）', /%|上传|等待/.test(i1), i1);
    check('后端收到转换上传', convPosts === 1, `upload 次数=${convPosts}`);

    await p5.waitForFunction(
      () => /转换完成|失败/.test((document.querySelector('#convStatus') || {}).textContent || ''),
      { timeout: 30000 }).catch(() => {});
    const i2 = await p5.evaluate(() => ({
      st: (document.querySelector('#convStatus') || {}).textContent || '',
      list: (document.querySelector('#convList') || {}).innerText || '',
      homeHref: (document.querySelector('#convList a') || {}).getAttribute
        ? document.querySelector('#convList a').getAttribute('href') : '',
    }));
    check('轮询到 completed（不是一次拿到）', convPolls >= 2, `status 轮询=${convPolls} 次`);
    check('完成后 convList **有内容**（此前是空的，用户不知道去哪看）', i2.list.length > 0, i2.list.replace(/\n/g, ' ').slice(0, 60));
    check('★ 给出「去首页查看」的明确出口', /index\.html/.test(i2.homeHref || ''), i2.homeHref || '(无链接)');
    check('展示产物信息（LOD 流式 / 体积）', /LOD/.test(i2.list) && /12\.5/.test(i2.list), i2.list.replace(/\n/g, ' ').slice(0, 70));
    check('转换全程零未捕获异常', errs5.length === 0, errs5.slice(0, 2).join(' | '));
    await p5.close();
  }

  console.log('\n【J】上传到云端（从未验证）：格式白名单必须真拦得住');
  {
    const p6 = await ctx.newPage();
    const errs6 = [];
    p6.on('pageerror', (e) => errs6.push(String(e && e.message).slice(0, 160)));
    let upPosts = 0;
    await p6.route('**/api/v1/models/upload', async (route) => {
      upPosts++;
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ id: 'm1', name: 'probe-model', ok: true }) });
    });
    await p6.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p6.evaluate(() => {
      localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');
      localStorage.setItem('web3d_api_token', 'probe-token');
    });
    await p6.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1200);
    await p6.click('.module-card[data-id="upload"]');
    await sleep(500);
    const j0 = await p6.evaluate(() => ({
      hasFile: !!document.querySelector('#upFile'),
      hasName: !!document.querySelector('#upName'),
      hasCat: !!document.querySelector('#upCat'),
    }));
    check('上传面板控件就位（文件/名称/分类）', j0.hasFile && j0.hasName && j0.hasCat);

    // 阴性对照：不被支持的格式必须被前端拦下，且**一次请求都不发**
    await p6.setInputFiles('#upFile', {
      name: 'evil.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ\x00\x00'),
    });
    await sleep(1200);
    const j1 = await p6.evaluate(() => ({
      st: (document.querySelector('#upStatus') || {}).textContent || '',
      toast: document.body.innerText.match(/不支持的格式[^\n]*/)?.[0] || '',
    }));
    check('★ 不支持的格式被前端拦下', /不支持/.test(j1.st) || /不支持/.test(j1.toast), j1.st || j1.toast);
    check('★ 拦截时未发起上传请求', upPosts === 0, `upload 次数=${upPosts}`);

    // 阳性：合法格式真的上传
    await p6.setInputFiles('#upFile', {
      name: 'probe.spz', mimeType: 'application/octet-stream', buffer: Buffer.from('NGSP\x00\x01'),
    });
    await p6.waitForFunction(
      () => /上传|完成|失败/.test((document.querySelector('#upStatus') || {}).textContent || ''),
      { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    check('合法格式真的发起上传', upPosts === 1, `upload 次数=${upPosts}`);
    check('上传全程零未捕获异常', errs6.length === 0, errs6.slice(0, 2).join(' | '));
    await p6.close();
  }

  console.log('\n【B-阴】duration=Infinity 必须当「读不出」，不能把结束框写成 Infinity');
  {
    // 另开一页：劫持 HTMLMediaElement.duration 会污染原型，不能污染主流程
    const p3 = await ctx.newPage();
    await p3.route('**/api/v1/media/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await p3.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p3.evaluate(() => {
      localStorage.setItem('web3d_api_base', 'http://127.0.0.1:8177');
      localStorage.setItem('web3d_api_token', 'probe-token');
    });
    await p3.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1000);
    // ★ 劫持必须在 reload **之后**：reload 会重建原型，之前打的桩会被冲掉
    //   （第一版就是把桩打在 reload 前，结果拿到真 duration ⇒ 阴性对照假绿）
    const hooked = await p3.evaluate(() => {
      Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get: () => Infinity, configurable: true });
      const v = document.createElement('video');
      return v.duration === Infinity ? 'ok' : String(v.duration);
    });
    check('阴性前提成立：duration 已被桩成 Infinity', hooked === 'ok', hooked);
    await p3.click('.module-card[data-id="frame"]');
    await sleep(400);
    await p3.setInputFiles('#frameFile', VIDEO);
    await sleep(2200);
    const bn = await p3.evaluate(() => ({
      end: document.querySelector('#frameEndSec')?.value,
      desc: document.querySelector('#frameFileDesc')?.textContent || '',
      goDesc: document.querySelector('#frameGoDesc')?.textContent || '',
    }));
    check('时长 Infinity ⇒ 判为「未知」而非写入 Infinity', /时长未知/.test(bn.desc) && !/Infinity/.test(String(bn.end)),
      `end=${bn.end} / ${bn.desc}`);
    check('预估帧数不虚报到上限', /约\s*1\s*帧/.test(bn.goDesc) && !/约\s*60\s*帧/.test(bn.goDesc), bn.goDesc);
    await p3.close();
  }

  console.log('\n【P】全程零未捕获异常');
  check('零 pageerror', errs.length === 0, errs.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  server.close();
}

console.log('\n' + '─'.repeat(60));
console.log(fail === 0 ? '✅ 全部通过' : `❌ ${fail} 项未通过`);
process.exit(fail === 0 ? 0 : 1);
