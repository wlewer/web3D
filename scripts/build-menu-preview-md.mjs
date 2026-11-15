/**
 * 生成《后台菜单界面预览》Markdown（截图 + 每页 10 字左右作用说明）
 * ------------------------------------------------------------------
 * 输入：docs/04-开发文档/assets/menu-preview/*.png（由 capture-menu-preview.mjs 抓取）
 * 输出：docs/04-开发文档/后台菜单界面预览-v1.0.md
 * 校验：任一菜单缺图/缺说明/文件过小 → 直接失败（不生成"看起来完整"的文档）
 *
 * 用法：node scripts/build-menu-preview-md.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DESC, NOTE, fileName } from './menu-preview-meta.mjs';

const API = process.env.API_URL || 'http://127.0.0.1:8000';
const IMG_DIR = path.resolve('docs/04-开发文档/assets/menu-preview');
const OUT_MD = path.resolve('docs/04-开发文档/后台菜单界面预览-v1.0.md');
const MIN_BYTES = 15 * 1024;

const main = async () => {
  const lr = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const token = (await lr.json())?.data?.access_token;
  if (!token) throw new Error('登录失败（后端 8000 未启动？）');

  const nr = await fetch(`${API}/api/v1/nav-menus?scope=admin&include_hidden=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const raw = (await nr.json())?.data || [];
  const flat = [];
  const walk = (nodes, parents) => nodes.forEach((n) => {
    const label = (n.label && (n.label.zh || n.label.en)) || n.page_title || n.route;
    if (n.menu_type === 1 && n.is_visible !== false && n.is_hidden !== true) {
      flat.push({ zh: label, route: n.route, parents });
    }
    if (n.children?.length) walk(n.children, [...parents, label]);
  });
  walk(raw, []);
  flat.forEach((m, i) => { m.idx = i + 1; });

  const problems = [];
  for (const m of flat) {
    m.file = fileName(m.idx, m.route);
    const abs = path.join(IMG_DIR, m.file);
    m.bytes = fs.existsSync(abs) ? fs.statSync(abs).size : 0;
    m.desc = DESC[m.route] || '';
    if (!m.bytes) problems.push(`缺截图：${m.route} → ${m.file}`);
    else if (m.bytes < MIN_BYTES) problems.push(`截图过小（可能是空白页）：${m.route} ${Math.round(m.bytes / 1024)}KB`);
    if (!m.desc) problems.push(`缺说明：${m.route}（在 scripts/menu-preview-meta.mjs 的 DESC 补一行）`);
    if (m.desc && [...m.desc].length > 16) problems.push(`说明过长（>16 字）：${m.route} 「${m.desc}」`);
  }
  if (problems.length) {
    console.error('❌ 校验未通过，未生成文档：\n - ' + problems.join('\n - '));
    process.exit(1);
  }

  // 按一级分组（顶层页面归到"总览"）
  const groups = new Map();
  for (const m of flat) {
    const g = m.parents.length ? m.parents[0] : '总览';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(m);
  }

  const totalKB = Math.round(flat.reduce((s, m) => s + m.bytes, 0) / 1024);
  // 统计被排除的菜单（隐藏/不可见），在文档里如实说明，避免"以为漏了"
  const excluded = [];
  const walkAll = (nodes, parents) => nodes.forEach((n) => {
    const label = (n.label && (n.label.zh || n.label.en)) || n.page_title || n.route;
    if (n.menu_type === 1 && (n.is_visible === false || n.is_hidden === true)) {
      excluded.push(`${parents.length ? parents.join('/') + '/' : ''}${label}（${n.route}）`);
    }
    if (n.children?.length) walkAll(n.children, [...parents, label]);
  });
  walkAll(raw, []);
  const lines = [];
  lines.push('# 后台菜单界面预览 v1.0');
  lines.push('');
  lines.push(`> 用途：把后台**每个菜单页**截一张真实界面图，配一句话（10 字左右）说明作用，方便开发者/新同事快速预览效果。`);
  lines.push(`> 共 **${flat.length}** 个菜单页、**${groups.size}** 个分组；截图 1440×900，实拍自本地环境（admin 登录）。`);
  lines.push(`> 由 \`scripts/capture-menu-preview.mjs\` 抓图、\`scripts/build-menu-preview-md.mjs\` 生成；改界面后重跑两条命令即可刷新。`);
  lines.push('');
  lines.push('| 项 | 说明 |');
  lines.push('|:--|:--|');
  lines.push('| 截图口径 | 1440×900 视口、普通浏览器 UA（不会被心跳误判为自动化探针） |');
  lines.push('| 等待策略 | `networkidle` + 骨架屏消失；3D/编辑器页额外等 8s 让模型加载 |');
  lines.push(`| 体积 | ${flat.length} 张 / 约 ${totalKB} KB |`);
  lines.push('');
  if (excluded.length) {
    lines.push(`> 未收录（后台里隐藏/不可见的菜单，属正常）：${excluded.join('、')}。若需要，先在「导航菜单」里把它们设为可见，再重跑抓图脚本。`);
    lines.push('');
  }
  lines.push('## 目录');
  lines.push('');
  const anchor = (m) => `#${m.idx}-${m.zh.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')}`;
  for (const [g, items] of groups) {
    lines.push(`- **${g}**：` + items.map((m) => `[${m.zh}](${anchor(m)})`).join(' · '));
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const [g, items] of groups) {
    lines.push(`## ${g}`);
    lines.push('');
    for (const m of items) {
      lines.push(`### ${m.idx}. ${m.zh}`);
      lines.push('');
      lines.push(`- **作用**：${m.desc}`);
      lines.push(`- **路径**：\`${m.route}\``);
      if (NOTE[m.route]) lines.push(`- **备注**：${NOTE[m.route]}`);
      lines.push('');
      lines.push(`<img src="assets/menu-preview/${m.file}" alt="${m.zh}界面截图" width="100%" />`);
      lines.push('');
      lines.push(`<sub>截图：\`assets/menu-preview/${m.file}\`</sub>`);
      lines.push('');
    }
  }

  lines.push('---');
  lines.push('');
  lines.push('## 如何更新');
  lines.push('');
  lines.push('```bash');
  lines.push('node scripts/capture-menu-preview.mjs                 # 全量重截（无头）');
  lines.push('HEADED=1 ONLY=experimental/supersplat node scripts/capture-menu-preview.mjs   # 内嵌 SuperSplat 需有头补截');
  lines.push('node scripts/build-menu-preview-md.mjs                # 重新生成本文档（缺图/缺说明会直接失败）');
  lines.push('```');
  lines.push('');
  lines.push('> 新增菜单时：在 `scripts/menu-preview-meta.mjs` 的 `DESC` 里补一句 10 字左右说明，再跑上面两条命令。');
  lines.push('');

  fs.writeFileSync(OUT_MD, lines.join('\n'), 'utf8');
  console.log(`✅ 已生成 ${OUT_MD}`);
  console.log(`   菜单 ${flat.length} 个 / 分组 ${groups.size} 个 / 截图 ${totalKB} KB`);
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
