#!/usr/bin/env node
/**
 * _verify-local-open-h5.mjs — 「保存/抓取到手机的模型，到底能不能打开」端到端行为取证
 *
 * 用法： node scripts/_verify-local-open-h5.mjs
 *
 * ══ 为什么要单独验这一条 ══════════════════════════════════════════════
 *   前面几轮已经证明：模型**能存进** IndexedDB、目录**能列出来**、卡片**能出现**。
 *   但这三件事全绿，仍然不代表用户拿得到 —— 真正决定实用性的是最后一跳：
 *       点卡片 → 深链 → 取 blob URL → 交给 viewer → **真的渲染出来**
 *   而这一跳恰好踩着项目里两条最险的坑：
 *     · blob URL **不能跨页面导航存活** ⇒ 首页只能传稳定 localId，由 create.html 现取；
 *     · 引擎必须能 fetch `blob:` 开头的 content（有些加载器只认 http(s)）。
 *   任何一环断掉，表现都是「存了、看得见、点开一片黑」——最难自查的一类。
 *
 * ══ 判据（每条都锚"行为/状态"，不锚文案）══════════════════════════════
 *   A 注入：真实模型字节存进 IndexedDB（不是假 blob）
 *   B 首页：卡片出现，且 href 走 localId 深链（**不能**是 blob: 直传）
 *   C 跳转：点卡片进 create.html，local 面板自动打开、iframe 拿到 blob: src
 *   D 渲染：iframe 内 loader 收起 + canvas 建起来 + 无错误态（真渲染，不是空壳）
 *   E 阴性：把 objectUrl 换成坏字节 ⇒ D 必须转红（证明判据有判别力）
 *   P     : 全程零 pageerror
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODEL = 'models/butterfly.spz';   // 4MB 真实高斯泼溅（Spark 原生格式）

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.spz': 'application/octet-stream',
  '.ply': 'application/octet-stream', '.sog': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const file = join(WWW, p);
    if (!existsSync(file)) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes',
    });
    res.end(await readFile(file));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const PORT = 8188;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;

let fail = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 160)));

  console.log('【A】把真实模型字节存进本地目录（IndexedDB）');
  await page.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1500);
  const a = await page.evaluate(async (m) => {
    if (!window.LocalModels) return { err: 'LocalModels 未加载' };
    const r = await fetch('./' + m);
    const buf = await r.arrayBuffer();
    await window.LocalModels.save({
      id: 'probe:butterfly', name: 'probe-butterfly.spz',
      format: 'spz', ext: 'spz', size: buf.byteLength,
      blob: new Blob([buf], { type: 'application/octet-stream' }),
    });
    const items = await window.LocalModels.list();
    return { bytes: buf.byteLength, n: items.length, persistent: window.LocalModels.isPersistent() };
  }, MODEL);
  check('真实模型字节已落库', !a.err && a.bytes > 1000000, a.err || `${a.bytes} bytes`);
  check('存储可持久化（不是内存降级）', a.persistent === true, `persistent=${a.persistent}`);

  console.log('\n【B】首页网格出现卡片，且走 localId 深链（不能直传 blob:）');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  // ★ 网格懒加载（PAGE_SIZE=12）：本地模型排在 12 张兜底展示卡之后，必须滚动触发第 2 页渲染，
  //   否则只看到首屏 12 张、本地模型尚未进入 DOM（实测：滚动后 total 15 / lmCount 1）。
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(700);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
  const b = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const hit = cards.find((c) => /probe-butterfly/.test((c.querySelector('.card-ov-title') || {}).textContent || ''));
    return {
      total: cards.length,
      found: !!hit,
      href: hit ? hit.getAttribute('href') : '',
      size: hit ? (hit.querySelector('.card-ov-size') || {}).textContent : '',
    };
  });
  check('网格里能找到该模型卡片', b.found, `共 ${b.total} 张卡片`);
  check('卡片 href 走 create.html 深链', /create\.html\?panel=local&open=/.test(b.href || ''), b.href || '(无 href)');
  check('★ href 里不含 blob:（blob 跨页必失效）', !/blob:/.test(b.href || ''));

  console.log('\n【C】点卡片 → 深链 → 自动打开并取到 blob 预览地址');
  await page.click('.card-ov-title:has-text("probe-butterfly") , a[href*="panel=local"]').catch(async () => {
    await page.evaluate(() => {
      const c = Array.from(document.querySelectorAll('.card')).find((x) => /probe-butterfly/.test(x.textContent || ''));
      if (c) c.click();
    });
  });
  await page.waitForURL(/create\.html/, { timeout: 20000 }).catch(() => {});
  await sleep(2500);
  const c = await page.evaluate(() => {
    const f = document.getElementById('localFrame');
    return {
      url: location.href,
      panelOpen: !document.getElementById('localViewer').classList.contains('hidden'),
      src: f ? f.getAttribute('src') : '',
      title: (document.getElementById('subTitle') || {}).textContent || '',
    };
  });
  check('已跳到 create.html', /create\.html/.test(c.url), c.url.slice(-60));
  check('预览层已打开', c.panelOpen);
  check('iframe src 的 content 是 blob:（说明 localId 现取成功）', /content=blob%3A|content=blob:/.test(c.src || ''), (c.src || '').slice(0, 55));
  check('iframe src 带 webgl=1（移动端锁 WebGL，不掉 WGSL）', /webgl=1/.test(c.src || ''));

  console.log('\n【D】真的渲染出来（不是空壳）');
  const frame = page.frames().find((f) => /(spark-viewer|viewer)\.html/.test(f.url() || ''));
  check('拿到预览 iframe 的 frame 句柄', !!frame, frame ? 'ok' : '未找到 blob frame');
  let loaded = false, detail = '';
  if (frame) {
    try {
      await frame.waitForFunction(
        () => {
          const l = document.getElementById('loader');
          return !!l && l.classList.contains('hidden');
        },
        { timeout: 90000 },
      );
      loaded = true;
    } catch (e) { detail = String(e && e.message).slice(0, 120); }
    check('loader 已收起（模型加载完成）', loaded, detail || 'finish() 已执行');
    const d = await frame.evaluate(() => {
      const cv = document.querySelector('canvas');
      return {
        canvas: cv ? { w: cv.width, h: cv.height } : null,
        errText: (document.querySelector('.error, .err, #error') || {}).textContent || '',
        bodyText: (document.body.innerText || '').slice(0, 200),
      };
    }).catch(() => ({ canvas: null, errText: '', bodyText: '' }));
    check('canvas 已建立且尺寸正常', !!(d.canvas && d.canvas.w > 100 && d.canvas.h > 100),
      d.canvas ? `${d.canvas.w}x${d.canvas.h}` : '无 canvas');
    check('页面无错误提示', !/失败|error|Error|无法加载/.test(d.errText || d.bodyText || ''),
      (d.bodyText || '').split('\n').filter(Boolean)[0] || '');
  }

  console.log('\n【E】阴性对照：坏字节 ⇒ D 必须转红（判据有判别力）');
  {
    const p2 = await ctx.newPage();
    await p2.goto(`${ORIGIN}/create.html?panel=local`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1500);
    // 存一条**不是模型**的垃圾字节，走同一条打开链路
    await p2.evaluate(async () => {
      await window.LocalModels.save({
        id: 'probe:broken', name: 'probe-broken.spz', format: 'spz', ext: 'spz',
        size: 4096, blob: new Blob([new Uint8Array(4096)], { type: 'application/octet-stream' }),
      });
      await window.LocalModels.objectUrl('probe:broken');
    });
    await p2.goto(`${ORIGIN}/create.html?panel=local&open=probe%3Abroken`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(4000);
    const f2 = p2.frames().find((f) => /(spark-viewer|viewer)\.html/.test(f.url() || ''));
    let negOk = false;
    if (f2) {
      try {
        await f2.waitForFunction(() => {
          const l = document.getElementById('loader');
          return !!l && l.classList.contains('hidden');
        }, { timeout: 12000 });
        negOk = false;  // 垃圾字节居然也"加载完成" ⇒ 判据无判别力
      } catch (e) { negOk = true; }   // 超时 = 没渲染出来 = 判据确实能区分
    }
    check('坏字节不能被判成"加载完成"（判据有判别力）', negOk,
      negOk ? '坏字节 loader 未收起 ✓' : '⚠ 坏字节也被判成功，判据失效');
    await p2.evaluate(() => window.LocalModels && window.LocalModels.remove('probe:broken'));
    await p2.close();
  }

  console.log('\n【P】全程零未捕获异常');
  check('零 pageerror', errs.length === 0, errs.slice(0, 3).join(' | '));

  // 收尾：清掉注入的探针记录，别污染用户真实目录
  await page.goto(`${ORIGIN}/create.html?panel=local`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(() => window.LocalModels && window.LocalModels.remove('probe:butterfly'));
} finally {
  await browser.close();
  server.close();
}

console.log('\n' + '─'.repeat(60));
console.log(fail === 0 ? '✅ 全部通过' : `❌ ${fail} 项未通过`);
process.exit(fail === 0 ? 0 : 1);
