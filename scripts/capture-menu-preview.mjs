/**
 * 后台菜单界面截图（供 Markdown 预览文档引用）
 * ------------------------------------------------------------------
 * 用途：把后台每个可见菜单页各截一张图，落到 docs/04-开发文档/assets/menu-preview/，
 * 再由 scripts/build-menu-preview-md.mjs 生成《后台菜单界面预览》提交到 Gitee，方便开发者预览界面效果。
 *
 * 用法（前置：后端 8000、前端 5173 已启动）
 *   node scripts/capture-menu-preview.mjs                      # 全量（无头，稳定）
 *   HEADED=1 ONLY=experimental/supersplat node scripts/capture-menu-preview.mjs
 *                                                              # 单页有头补截（内嵌 SuperSplat 需 GPU WebGL）
 *   ONLY=admin/ai node scripts/capture-menu-preview.mjs        # 只截某段（Git Bash 会把 /x 改写成路径，故不写前导斜杠）
 *
 * 口径：1440×900 视口、普通浏览器 UA（不会被心跳误判成自动化探针）、
 *       等 networkidle + 骨架屏消失；3D/编辑器页额外等 8s 让模型加载。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { DESC, DESC_EN, QUERY, fileName } from './menu-preview-meta.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://127.0.0.1:8000';
const OUT_DIR = path.resolve('docs/04-开发文档/assets/menu-preview');
const MANIFEST = path.resolve('outputs/_menu-preview.json');
const onlyRaw = process.env.ONLY || process.argv[2] || '';

async function settle(page, ms = 1500) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('.ant-spin-spinning, .ant-skeleton').length === 0,
    null, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

const main = async () => {
  const lr = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const token = (await lr.json())?.data?.access_token;
  if (!token) throw new Error('登录失败');

  // 菜单以服务端 nav_menus 为唯一真源（含中文名、父级链、可见性）
  const nr = await fetch(`${API}/api/v1/nav-menus?scope=admin&include_hidden=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const raw = (await nr.json())?.data || [];
  const flat = [];
  const walk = (nodes, parents) => nodes.forEach((n) => {
    const label = (n.label && (n.label.zh || n.label.en)) || n.page_title || n.route;
    const zh = (n.label && n.label.zh) || label;
    const en = (n.label && n.label.en) || '';
    if (n.menu_type === 1 && n.is_visible !== false && n.is_hidden !== true) {
      flat.push({ zh, en, label, route: n.route, parents, sort: n.sort_order ?? 0 });
    }
    if (n.children?.length) walk(n.children, [...parents, label]);
  });
  walk(raw, []);
  flat.forEach((m, i) => { m.idx = i + 1; });

  const onlyKey = String(onlyRaw).replace(/\\/g, '/').split('Git/').pop().replace(/^\/+/, '');
  const menus = flat.filter((m) => !onlyKey || m.route.includes(onlyKey));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 重跑时先清掉本目录旧 png（菜单会新增/改序，旧的 01~31 若残留会让人误以为"每张都截了"）
  for (const f of fs.readdirSync(OUT_DIR)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT_DIR, f));
  const browser = await chromium.launch({ headless: process.env.HEADED !== '1' });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.addInitScript(({ t }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
  }, { t: token });

  const results = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : [];
  const put = (rec) => {
    const i = results.findIndex((r) => r.route === rec.route);
    if (i >= 0) results[i] = rec; else results.push(rec);
  };

  for (const m of menus) {
    const file = fileName(m.idx, m.route);
    const abs = path.join(OUT_DIR, file);
    const errs = [];
    const onErr = (e) => errs.push(String(e.message).slice(0, 120));
    page.on('pageerror', onErr);
    let text = '';
    let toast = '';
    let fatal = { overlay: false, result404: false, blank: false, title: '' };
    try {
      await page.goto(BASE + m.route + (QUERY[m.route] || ''), { waitUntil: 'domcontentloaded', timeout: 45000 });
      const heavy = /composer|editor|generation|supersplat|img2threejs|orbit-capture|skeleton-motion|web4d/.test(m.route);
      await settle(page, heavy ? 8000 : 1500);
      // 流式加载测试页：2.7GB PLY 渐进上屏，必须等进度条走完再截，否则是黑屏+67% 的废图。
      // 以"进度条消失"为上屏信号（不是固定 sleep）；90s 仍没完成则按现状截，由 manifest 记录 hint。
      if (m.route === '/admin/settings/streaming-test') {
        await page.waitForFunction(() => {
          const t = document.body.innerText;
          return !/加载中|Loading|\d+%/.test(t.slice(0, 2000));
        }, null, { timeout: 90000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }
      // 等顶部错误 Toast 自然消失（旧截图里仪表盘顶着两条「服务器内部错误」红条，观感很差）。
      // ★ 只匹配真正的浮动通知容器：[role="alert"] 会误抓页面里常驻的静态说明 Alert，
      //   那些是正常功能文案（手机端 L1/L2 说明、AI 模型渠道说明等），不是错误提示。
      const TOAST_SEL = '.ant-message-notice, .ant-notification-notice';
      await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 0,
        TOAST_SEL, { timeout: 8000 }).catch(() => {});
      await page.mouse.move(1430, 890); // 鼠标移开，避免 hover 浮层入镜
      await page.waitForTimeout(400);
      toast = (await page.evaluate((sel) => [...document.querySelectorAll(sel)]
        .map((e) => e.textContent || '').join(' | '), TOAST_SEL)).slice(0, 160);
      // 页面级失败标志：Vite 编译覆盖层 / antd 404 Result / 路由兜底标题。
      // ★ 不能用全文正则搜 "404"：业务表格里合法存在「HTTP 403/404 — 模型不存在」这类状态说明，
      //   全文搜会把正常页面误判成故障（2026-12-08 实测 /admin/settings/supersplat 就是这样假红）。
      const fatal = await page.evaluate(() => ({
        overlay: !!document.querySelector('vite-error-overlay'),
        result404: !!document.querySelector('.ant-result-404'),
        blank: document.querySelector('#root')?.textContent?.trim().length === 0,
        title: document.title,
      }));
      text = (await page.evaluate(() => document.body.innerText)).slice(0, 400);
      // 大 PLY / WebGL 页持续渲染会让 Playwright 等"稳定帧"超时（实测 streaming-test 30s 超时）。
      // 仅放宽截图等待本身（60s + 禁用动画等待），不改变任何页面判据。
      await page.screenshot({ path: abs, fullPage: false, timeout: 60000, animations: 'disabled' });
    } catch (e) {
      put({ route: m.route, zh: m.zh, en: m.en, parents: m.parents, idx: m.idx, file, ok: false, error: String(e.message).slice(0, 160), fatal });
      page.off('pageerror', onErr);
      console.log(`!!  ${m.route} -> ${file} :: ${String(e.message).slice(0, 80)}`);
      continue;
    }
    page.off('pageerror', onErr);
    const size = fs.existsSync(abs) ? fs.statSync(abs).size : 0;
    const pageFatal = fatal.overlay || fatal.result404 || fatal.blank;
    const ok = size > 15000 && !pageFatal && !toast && errs.length === 0;
    put({
      route: m.route, zh: m.zh, en: m.en, parents: m.parents, idx: m.idx, file,
      ok, bytes: size, desc: DESC[m.route] || '', descEn: DESC_EN[m.route] || '',
      toast, fatal, pageErrors: errs.slice(0, 3), hint: text.slice(0, 120),
    });
    console.log(`${ok ? 'OK ' : '!! '} ${m.route} -> ${file} (${Math.round(size / 1024)}KB)${toast ? ' toast=' + toast.slice(0, 40) : ''}`);
  }

  await browser.close();
  results.sort((a, b) => a.idx - b.idx);
  fs.writeFileSync(MANIFEST, JSON.stringify(results, null, 1), 'utf8');
  const bad = results.filter((r) => !r.ok);
  console.log(`\n本次处理 ${menus.length} 页；清单共 ${results.length} 页，异常 ${bad.length}`);
  if (bad.length) console.log('异常：', bad.map((b) => `${b.route}${b.error ? ' :: ' + b.error : ''}`));
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
