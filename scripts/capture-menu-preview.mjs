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
import { DESC, QUERY, fileName } from './menu-preview-meta.mjs';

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
    if (n.menu_type === 1 && n.is_visible !== false && n.is_hidden !== true) {
      flat.push({ zh: label, route: n.route, parents, sort: n.sort_order ?? 0 });
    }
    if (n.children?.length) walk(n.children, [...parents, label]);
  });
  walk(raw, []);
  flat.forEach((m, i) => { m.idx = i + 1; });

  const onlyKey = String(onlyRaw).replace(/\\/g, '/').split('Git/').pop().replace(/^\/+/, '');
  const menus = flat.filter((m) => !onlyKey || m.route.includes(onlyKey));

  fs.mkdirSync(OUT_DIR, { recursive: true });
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
    try {
      await page.goto(BASE + m.route + (QUERY[m.route] || ''), { waitUntil: 'domcontentloaded', timeout: 45000 });
      const heavy = /composer|editor|generation|supersplat|img2threejs/.test(m.route);
      await settle(page, heavy ? 8000 : 1500);
      text = (await page.evaluate(() => document.body.innerText)).slice(0, 400);
      await page.screenshot({ path: abs, fullPage: false });
    } catch (e) {
      put({ route: m.route, zh: m.zh, parents: m.parents, idx: m.idx, file, ok: false, error: String(e.message).slice(0, 160) });
      page.off('pageerror', onErr);
      console.log(`!!  ${m.route} -> ${file} :: ${String(e.message).slice(0, 80)}`);
      continue;
    }
    page.off('pageerror', onErr);
    const size = fs.existsSync(abs) ? fs.statSync(abs).size : 0;
    const bad = /页面不存在|404|Not Found|出错了|加载失败|启动失败|Uncaught/.test(text);
    put({
      route: m.route, zh: m.zh, parents: m.parents, idx: m.idx, file,
      ok: size > 15000 && !bad, bytes: size, desc: DESC[m.route] || '',
      pageErrors: errs.slice(0, 3), hint: text.slice(0, 120),
    });
    console.log(`${size > 15000 && !bad ? 'OK ' : '!! '} ${m.route} -> ${file} (${Math.round(size / 1024)}KB)`);
  }

  await browser.close();
  results.sort((a, b) => a.idx - b.idx);
  fs.writeFileSync(MANIFEST, JSON.stringify(results, null, 1), 'utf8');
  const bad = results.filter((r) => !r.ok);
  console.log(`\n本次处理 ${menus.length} 页；清单共 ${results.length} 页，异常 ${bad.length}`);
  if (bad.length) console.log('异常：', bad.map((b) => `${b.route}${b.error ? ' :: ' + b.error : ''}`));
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
