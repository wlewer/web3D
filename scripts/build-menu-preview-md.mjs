/**
 * 生成《后台菜单界面预览》Markdown（截图 + 每页功能说明）—— 中英双份
 * ------------------------------------------------------------------
 * 输入：docs/04-开发文档/assets/menu-preview/*.png（由 capture-menu-preview.mjs 抓取）
 * 输出：
 *   - docs/04-开发文档/后台菜单界面预览-v1.0.md   （中文）
 *   - docs/04-开发文档/Admin-Menu-Preview-v1.0.md  （English）
 * 校验：任一菜单缺图/缺说明/文件过小 → 直接失败（不生成"看起来完整"的文档）
 *
 * ★ 2026-12-08：菜单显示名取服务端 nav_menus 的 label.zh / label.en 真源；
 *   功能说明取 menu-preview-meta.mjs 的 DESC / DESC_EN，中英一一对应。
 *
 * 用法：node scripts/build-menu-preview-md.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DESC, DESC_EN, NOTE, NOTE_EN, fileName } from './menu-preview-meta.mjs';

const API = process.env.API_URL || 'http://127.0.0.1:8000';
const IMG_DIR = path.resolve('docs/04-开发文档/assets/menu-preview');
const OUT_ZH = path.resolve('docs/04-开发文档/后台菜单界面预览-v1.0.md');
const OUT_EN = path.resolve('docs/04-开发文档/Admin-Menu-Preview-v1.0.md');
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
    const zh = (n.label && n.label.zh) || label;
    const en = (n.label && n.label.en) || label;
    if (n.menu_type === 1 && n.is_visible !== false && n.is_hidden !== true) {
      flat.push({ zh, en, route: n.route, parents });
    }
    if (n.children?.length) walk(n.children, [...parents, zh]);
  });
  walk(raw, []);
  flat.forEach((m, i) => { m.idx = i + 1; });

  const problems = [];
  for (const m of flat) {
    m.file = fileName(m.idx, m.route);
    const abs = path.join(IMG_DIR, m.file);
    m.bytes = fs.existsSync(abs) ? fs.statSync(abs).size : 0;
    m.desc = DESC[m.route] || '';
    m.descEn = DESC_EN[m.route] || '';
    if (!m.bytes) problems.push(`缺截图：${m.route} → ${m.file}`);
    else if (m.bytes < MIN_BYTES) problems.push(`截图过小（可能是空白页）：${m.route} ${Math.round(m.bytes / 1024)}KB`);
    if (!m.desc) problems.push(`缺中文说明：${m.route}（在 scripts/menu-preview-meta.mjs 的 DESC 补一行）`);
    if (!m.descEn) problems.push(`缺英文说明：${m.route}（在 DESC_EN 补一行）`);
    if (m.desc && [...m.desc].length > 40) problems.push(`中文说明过长：${m.route} 「${m.desc}」`);
  }
  if (problems.length) {
    console.error('❌ 校验未通过，未生成文档：\n - ' + problems.join('\n - '));
    process.exit(1);
  }

  // 按一级分组（顶层页面归到"总览"）
  const groups = new Map();
  for (const m of flat) {
    const g = m.parents.length ? m.parents[0] : (m.idx === 1 ? '总览' : m.parents[0] || '总览');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(m);
  }

  // 分组英文名：按中文组名映射，未命中则原样保留（新增组不会漏）
  const GROUP_EN = {
    '总览': 'Overview', '模型管理': 'Model Management', '引擎管理': 'Engine Management',
    '生成网格模型': 'Mesh Generation', '3D高斯生成': '3D Gaussian Generation',
    '模型工具': 'Model Tools', '手机端': 'Mobile', 'AI管理': 'AI Management',
    '任务管理': 'Task Management', '运维管理': 'Operations', '系统管理': 'System',
  };
  const totalKB = Math.round(flat.reduce((s, m) => s + m.bytes, 0) / 1024);

  // 隐藏菜单如实声明（隐藏的不需要截图）
  const excluded = [];
  const walkAll = (nodes, parents) => nodes.forEach((n) => {
    const label = (n.label && (n.label.zh || n.label.en)) || n.page_title || n.route;
    if (n.menu_type === 1 && (n.is_visible === false || n.is_hidden === true)) {
      excluded.push(`${parents.length ? parents.join('/') + '/' : ''}${label}（${n.route}）`);
    }
    if (n.children?.length) walkAll(n.children, [...parents, label]);
  });
  walkAll(raw, []);

  // ---------- 中文版 ----------
  const zh = [];
  zh.push('# 后台菜单界面预览 v1.0');
  zh.push('');
  zh.push(`> 用途：把后台**每个可见菜单页**截一张真实界面图，配一句话说明作用，方便开发者/新同事快速预览。`);
  zh.push(`> 共 **${flat.length}** 个菜单页、**${groups.size}** 个分组；截图 1440×900，实拍自本地环境（admin 登录）。`);
  zh.push(`> 由 \`scripts/capture-menu-preview.mjs\` 抓图、\`scripts/build-menu-preview-md.mjs\` 生成；改界面后重跑两条命令即可刷新。英文版见 [Admin Menu Preview](Admin-Menu-Preview-v1.0.md)。`);
  zh.push('');
  zh.push('| 项 | 说明 |');
  zh.push('|:--|:--|');
  zh.push('| 截图口径 | 1440×900 视口、普通浏览器 UA（不会被心跳误判为自动化探针） |');
  zh.push('| 等待策略 | `networkidle` + 骨架屏消失 + 错误 Toast 散去；3D/编辑器页额外等 8s |');
  zh.push('| 判据 | 页面级故障（Vite 覆盖层 / 404 / 空白 / 错误 Toast / pageerror）才算异常；表格里的业务状态文字不算 |');
  zh.push(`| 体积 | ${flat.length} 张 / 约 ${totalKB} KB |`);
  zh.push('');
  if (excluded.length) {
    zh.push(`> 未收录（后台里隐藏/不可见的菜单，按要求不截图）：${excluded.join('、')}。`);
    zh.push('');
  }
  zh.push('## 目录');
  zh.push('');
  const anchor = (m) => `#${m.idx}-${m.zh.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')}`;
  for (const [g, items] of groups) {
    zh.push(`- **${g}**：` + items.map((m) => `[${m.zh}](${anchor(m)})`).join(' · '));
  }
  zh.push('');
  zh.push('---');
  zh.push('');
  for (const [g, items] of groups) {
    zh.push(`## ${g}`);
    zh.push('');
    for (const m of items) {
      zh.push(`### ${m.idx}. ${m.zh}`);
      zh.push('');
      zh.push(`- **作用**：${m.desc}`);
      zh.push(`- **英文**：${m.descEn}`);
      zh.push(`- **路径**：\`${m.route}\``);
      if (NOTE[m.route]) zh.push(`- **备注**：${NOTE[m.route]}`);
      zh.push('');
      zh.push(`<img src="assets/menu-preview/${m.file}" alt="${m.zh}界面截图" width="100%" />`);
      zh.push('');
      zh.push(`<sub>截图：\`assets/menu-preview/${m.file}\`</sub>`);
      zh.push('');
    }
  }
  zh.push('---');
  zh.push('');
  zh.push('## 如何更新');
  zh.push('');
  zh.push('```bash');
  zh.push('node scripts/capture-menu-preview.mjs                 # 全量重截（无头）');
  zh.push('HEADED=1 ONLY=experimental/supersplat node scripts/capture-menu-preview.mjs   # 内嵌 SuperSplat 需有头补截');
  zh.push('node scripts/build-menu-preview-md.mjs                # 重新生成中英两份文档（缺图/缺说明直接失败）');
  zh.push('```');
  zh.push('');
  zh.push('> 新增菜单时：在 `scripts/menu-preview-meta.mjs` 的 `DESC` 与 `DESC_EN` 各补一句说明，再跑上面两条命令。');
  zh.push('');

  // ---------- English ----------
  const en = [];
  en.push('# Admin Menu Preview v1.0');
  en.push('');
  en.push(`> Purpose: one real screenshot of every **visible** admin menu page, with a one-line function description, for quick onboarding.`);
  en.push(`> **${flat.length}** pages across **${groups.size}** groups; 1440×900 captures from the local environment (admin login).`);
  en.push(`> Generated by \`scripts/capture-menu-preview.mjs\` + \`scripts/build-menu-preview-md.mjs\`. Chinese version: [后台菜单界面预览](后台菜单界面预览-v1.0.md).`);
  en.push('');
  en.push('| Item | Detail |');
  en.push('|:--|:--|');
  en.push('| Capture | 1440×900 viewport, normal browser UA (not flagged as an automation probe) |');
  en.push('| Wait | `networkidle` + spinner gone + toast cleared; 3D/editor pages wait 8s extra |');
  en.push('| Failure rule | Only page-level faults count (Vite overlay / 404 / blank / error toast / pageerror); business status text in tables does not |');
  en.push(`| Size | ${flat.length} images / ~${totalKB} KB |`);
  en.push('');
  if (excluded.length) {
    en.push(`> Not included (hidden/invisible admin menus, intentionally excluded): ${excluded.join(', ')}.`);
    en.push('');
  }
  en.push('## Contents');
  en.push('');
  const anchorEn = (m) => `#${m.idx}-${m.en.replace(/[^a-zA-Z0-9]+/g, '-')}`;
  for (const [g, items] of groups) {
    const ge = GROUP_EN[g] || g;
    en.push(`- **${ge}**: ` + items.map((m) => `[${m.en}](${anchorEn(m)})`).join(' · '));
  }
  en.push('');
  en.push('---');
  en.push('');
  for (const [g, items] of groups) {
    en.push(`## ${GROUP_EN[g] || g}`);
    en.push('');
    for (const m of items) {
      en.push(`### ${m.idx}. ${m.en}`);
      en.push('');
      en.push(`- **Function**: ${m.descEn}`);
      en.push(`- **中文**: ${m.desc}`);
      en.push(`- **Route**: \`${m.route}\``);
      if (NOTE_EN[m.route]) en.push(`- **Note**: ${NOTE_EN[m.route]}`);
      en.push('');
      en.push(`<img src="assets/menu-preview/${m.file}" alt="${m.en} screenshot" width="100%" />`);
      en.push('');
      en.push(`<sub>Screenshot: \`assets/menu-preview/${m.file}\`</sub>`);
      en.push('');
    }
  }
  en.push('---');
  en.push('');
  en.push('## How to refresh');
  en.push('');
  en.push('```bash');
  en.push('node scripts/capture-menu-preview.mjs                 # recapture all (headless)');
  en.push('HEADED=1 ONLY=experimental/supersplat node scripts/capture-menu-preview.mjs   # embedded SuperSplat needs GPU');
  en.push('node scripts/build-menu-preview-md.mjs                # regenerate both docs (fails on missing image/description)');
  en.push('```');
  en.push('');
  en.push('> New menu? Add one line to both `DESC` and `DESC_EN` in `scripts/menu-preview-meta.mjs`, then run the two commands above.');
  en.push('');

  fs.writeFileSync(OUT_ZH, zh.join('\n'), 'utf8');
  fs.writeFileSync(OUT_EN, en.join('\n'), 'utf8');
  console.log(`✅ 中文：${OUT_ZH}`);
  console.log(`✅ English: ${OUT_EN}`);
  console.log(`   菜单 ${flat.length} 个 / 分组 ${groups.size} 个 / 截图 ${totalKB} KB`);
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
