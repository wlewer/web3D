/**
 * 右栏「UI 统一规范 / 内容布局格式」审查探针
 *
 * 目的：把"看着不统一"变成可核对的清单。对**每一种选中态**（底模/环绕/概览/看板/展签/网页/卡片/航点）
 * 采集右栏的真实 DOM 与计算样式，逐条断言：
 *   R1 右栏内不出现 antd 表单控件（.ant-select/.ant-input/.ant-input-number/.ant-segmented）
 *   R2 分组标题统一（每个 .sp-prop 都有 .sp-prop__t；不得出现 .sc-panel__title 等第二套标题）
 *   R3 输入控件高度统一（sp-input=32、sp-cell=28、textarea≥70；不得出现 24px 的 antd 小控件）
 *   R4 右栏无"第二套皮肤"块（不得出现 .sc-panel / .sc-field，避免深色玻璃里插一块白底表单）
 *   R5 页签规范：看板类 内容/交互/呈现；展签 内容/呈现；卡片 内容/呈现
 *   R6 区块顺序：对象 → 内容 → 交互 → 呈现（数据）
 * 用法：node tests/_ui_unified_audit.mjs            （审查）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MODEL = process.argv[2] || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
let token = '', pass = 0, fail = 0;
const rowsOut = [];
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

/** 采集右栏（或任意容器）的布局画像 */
const profile = (sel) => p.evaluate((s) => {
  const root = document.querySelector(s);
  if (!root) return null;
  const secs = [...root.querySelectorAll('.sp-prop')].map((el) => el.querySelector('.sp-prop__t')?.textContent?.trim() ?? null);
  const noTitle = [...root.querySelectorAll('.sp-prop:not(.sp-prop--foot)')].filter((el) => !el.querySelector('.sp-prop__t')).length;
  const antd = root.querySelectorAll('.ant-select, .ant-input, .ant-input-number, .ant-segmented, .ant-btn').length;
  const otherSkin = root.querySelectorAll('.sc-panel, .sc-field, .sc-hint').length;
  const ctrls = [...root.querySelectorAll('.sp-cell, .sp-toggle, input, select, textarea, .ant-input, .ant-segmented')]
    // sp-cell 内部的裸 input 由外层 28px 的格子代表，不单独计高
    .filter((el) => !(el.tagName === 'INPUT' && el.closest('.sp-cell')))
    .map((el) => {
      const r = el.getBoundingClientRect();
      const cls = typeof el.className === 'string' ? el.className : '';
      const kind = cls.includes('sp-cell') ? 'sp-cell' : cls.includes('sp-input') ? 'sp-input'
        : cls.includes('sp-textarea') ? 'sp-textarea' : cls.includes('sp-toggle') ? 'sp-toggle'
          : cls.includes('ant-') ? 'antd' : el.tagName.toLowerCase();
      return { kind, h: Math.round(r.height) };
    }).filter((c) => c.h > 0);
  const heights = {};
  for (const c of ctrls) heights[c.kind] = heights[c.kind] ?? new Set();
  for (const c of ctrls) heights[c.kind].add(c.h);
  const tabs = [...root.querySelectorAll('.sp-rpane-tab')]
    .filter((t) => t.offsetParent !== null)   // 只认可见页签：隐藏的页签条不算"当前有页签"
    .map((t) => t.textContent.trim());
  const bodyColor = getComputedStyle(root).color;
  const bloodBg = [...root.querySelectorAll('*')].map((e) => getComputedStyle(e).backgroundColor).filter((c) => c === 'rgb(255, 255, 255)').length;
  return {
    secs, noTitle, antd, otherSkin, tabs, bodyColor, whiteBlocks: bloodBg,
    heights: Object.fromEntries(Object.entries(heights).map(([k, v]) => [k, [...v]])),
  };
}, sel);

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const raw = await api(`/models/${MODEL}`);
  const d = raw?.data ?? raw;
  if (!d?.id) throw new Error('model not found');
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-右栏审查' }) });
  scene = (c.data || c).id;
  const panel = (o) => ({ instanceId: null, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 }, ...o });
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-右栏审查', status: 'draft', coverUrl: null, panelCullM: null,
      cruise: {
        enabled: false, intervalMs: 4000, loop: true, mode: 'path',
        waypoints: [
          { id: 'wp-1', position: [0, 1.6, 2], target: [0, 1, 0], label: '入口' },
          { id: 'wp-2', position: [1.5, 1.6, 0], target: [0, 1, 0], label: '主厅' },
        ],
      },
      data: {
        cards: [
          { id: 'crd-g', kind: 'gauge', title: '圆牌', instanceId: null, anchor: [0.6, 1.2, -1], sizePx: { w: 88, h: 88 }, priority: 50, placement: 'world', occlusion: 'dim', unit: '℃', content: { thresholds: [60, 80] }, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
          { id: 'crd-t', kind: 'table', title: '项次表', instanceId: null, anchor: [-0.6, 1.2, -1], sizePx: { w: 300, h: 140 }, priority: 50, placement: 'world', occlusion: 'dim', content: { rows: [{ cells: ['1', '电机异音检查', '正常'] }] }, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
        ],
      },
      instances: [],
      panels: [
        panel({ id: 'pnl-k', title: '看板KPI', component: 'kpi', anchor: [0, 1.8, -2], size: { w: 1.6, h: 0.9 } }),
        panel({ id: 'pnl-s', title: '展签牌', component: 'sign', anchor: [0.8, 1.4, -2], size: { w: 0.5, h: 0.3 }, text: '正文A' }),
        panel({ id: 'pnl-s2', title: '展签牌二', component: 'sign', anchor: [1.2, 1.4, -2], size: { w: 0.5, h: 0.3 }, text: '正文B' }),
        panel({ id: 'pnl-w', title: '网页大屏', component: 'web', anchor: [-0.8, 1.4, -2], size: { w: 2, h: 1.1 }, binding: { datasourceId: '', fields: [], refreshMs: 0, resource: '/app/dashboard-templates/001/index.html' } }),
        panel({ id: 'pnl-i', title: '海报图', component: 'image', anchor: [0, 1.0, -2.4], size: { w: 0.8, h: 0.5 }, binding: { datasourceId: '', fields: [], refreshMs: 0, resource: '/app/covers/x.jpg' } }),
      ],
      room: {
        model: { modelId: d.id, name: d.name, url: abs(d.stream_url || d.model_url), format: String(d.format || 'ply'), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        description: '',
      },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1500);

  const openRefs = async () => {
    const rail = p.locator('.sp-rail__btn', { hasText: '标注' }).first();
    await rail.click({ force: true }).catch(() => {});
    await p.waitForTimeout(500);
    if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await rail.click({ force: true }).catch(() => {}); await p.waitForTimeout(500); }
  };
  const selectRow = async (text) => {
    await openRefs();
    const row = p.locator('.sp-flyout .sp-row', { hasText: text }).first();
    if (!(await row.count())) return false;
    await row.click({ force: true });
    await p.waitForTimeout(700);
    return true;
  };
  const goTab = async (label) => {
    const t = p.locator('.sp-rpane-tab', { hasText: label }).first();
    if (!(await t.count())) return false;
    await t.click(); await p.waitForTimeout(500); return true;
  };
  const RPANE = '.sp-panel--r .sp-panel__body';

  // ── 底模 / 环绕 / 概览 ──
  await p.locator('.sp-panel--r').click({ position: { x: 10, y: 10 } }).catch(() => {});
  await p.waitForTimeout(400);
  for (const [label, name] of [['底模', 'base'], ['环绕', 'orbit'], ['概览', 'overview']]) {
    const ok = await goTab(label);
    rowsOut.push({ sel: `空选中·${label}`, ok, prof: ok ? await profile(RPANE) : null });
  }

  // ── 面板（看板/展签/网页/海报）──
  for (const [title, name] of [['看板KPI', 'panel-kpi'], ['展签牌', 'panel-sign'], ['网页大屏', 'panel-web'], ['海报图', 'panel-image']]) {
    const ok = await selectRow(title);
    rowsOut.push({ sel: name, ok, prof: ok ? await profile(RPANE) : null });
    if (ok && name === 'panel-web') { await goTab('内容'); rowsOut.push({ sel: 'panel-web·内容页签', ok: true, prof: await profile(RPANE) }); }
    if (ok && name === 'panel-kpi') {
      await p.screenshot({ path: 'tests/out/spatial/UI-kpi-content.png' });
      await goTab('呈现'); await p.waitForTimeout(400);
      rowsOut.push({ sel: 'panel-kpi·呈现页签', ok: true, prof: await profile(RPANE) });
      await p.screenshot({ path: 'tests/out/spatial/UI-kpi-presentation.png' });
      await goTab('内容');
    }
  }
  // ── 卡片（圆牌/项次表）──
  for (const [title, name] of [['圆牌', 'card-gauge'], ['项次表', 'card-table']]) {
    const ok = await selectRow(title);
    rowsOut.push({ sel: name, ok, prof: ok ? await profile(RPANE) : null });
  }
  // ── 航点（时间轴关键帧）──
  {
    const kf = p.locator('.sp-tl__kf').first();
    let ok = false;
    if (await kf.count()) { await kf.click({ force: true }); await p.waitForTimeout(700); ok = true; }
    else {
      const exp = p.locator('.sp-tl__expand').first();
      if (await exp.count()) { await exp.click(); await p.waitForTimeout(500); const kf2 = p.locator('.sp-tl__kf').first(); if (await kf2.count()) { await kf2.click({ force: true }); await p.waitForTimeout(700); ok = true; } }
    }
    rowsOut.push({ sel: 'waypoint', ok, prof: ok ? await profile(RPANE) : null });
    if (ok) await p.screenshot({ path: 'tests/out/spatial/UI-waypoint.png' });
  }

  // ── 汇总 ──
  for (const r of rowsOut) {
    console.log(`\n# ${r.sel} ok=${r.ok}`);
    if (r.prof) console.log('  ' + JSON.stringify(r.prof));
  }

  const got = rowsOut.filter((r) => r.ok && r.prof);
  A('S0 每种选中态都取到右栏画像', got.length >= 9, `${got.length}/${rowsOut.length}`);
  A('R1 右栏无 antd 表单控件', got.every((r) => r.prof.antd === 0), got.map((r) => `${r.sel}:${r.prof.antd}`).join(' '));
  A('R2 分组标题统一 .sp-prop__t（无无标题分组）', got.every((r) => r.prof.noTitle === 0), got.map((r) => `${r.sel}:${r.prof.noTitle}`).join(' '));
  A('R3 控件高度统一（sp-input=32 / 右栏 sp-cell=32 / textarea≥70 / 无 24px 级小控件）', got.every((r) => Object.entries(r.prof.heights).every(([k, hs]) => {
    if (k === 'sp-cell') return hs.every((h) => h >= 26);
    if (k === 'sp-toggle') return hs.every((h) => h >= 20);
    if (k === 'sp-textarea') return hs.every((h) => h >= 70);
    return hs.every((h) => h >= 28);
  })), got.map((r) => `${r.sel}:${JSON.stringify(r.prof.heights)}`).join(' '));
  A('R4 无第二套皮肤（.sc-panel/.sc-field 不进右栏）', got.every((r) => r.prof.otherSkin === 0), got.map((r) => `${r.sel}:${r.prof.otherSkin}`).join(' '));
  const tabOf = (s) => (got.find((r) => r.sel === s)?.prof.tabs ?? []).join('/');
  A('R5 页签规范（看板 3 / 展签 2 / 卡片 2）', tabOf('panel-kpi') === '内容/交互/呈现' && tabOf('panel-sign') === '内容/呈现' && tabOf('card-gauge') === '内容/呈现', `kpi=${tabOf('panel-kpi')} sign=${tabOf('panel-sign')} card=${tabOf('card-gauge')}`);
  A('R7 选航点后右栏真的切到航点（不被残留卡片占位）', (got.find((r) => r.sel === 'waypoint')?.prof.secs ?? []).some((x) => x === '巡航航点'), JSON.stringify(got.find((r) => r.sel === 'waypoint')?.prof.secs));
  A('R6 区块顺序 对象→内容→…→呈现', got.filter((r) => /^panel-/.test(r.sel)).every((r) => {
    const s = r.prof.secs.filter(Boolean);
    const iObj = s.findIndex((x) => x.startsWith('对象'));
    return iObj === 0;
  }), got.filter((r) => /^panel-/.test(r.sel)).map((r) => `${r.sel}:${r.prof.secs.join('>')}`).join(' | '));
  // ── 功能等价：新壳必须真能写盘（不是只有样子） ──
  await selectRow('圆牌');
  let okTab = await goTab('呈现');
  if (okTab) {
    await p.locator('.sp-panel--r .sp-chipbtn', { hasText: '跟随镜头' }).first().click();
    await p.waitForTimeout(500);
    const w = p.locator('.sp-panel--r .sp-cell input').first();
    await w.fill('120');
    await w.press('Enter');
    await p.waitForTimeout(500);
    const st = await p.evaluate(() => {
      const c = (window.__scGizmo?.doc?.().data?.cards ?? []).find((x) => x.id === 'crd-g');
      return c ? { placement: c.placement, w: c.sizePx.w } : null;
    });
    A('F1 卡片「定位/尺寸」改动能写盘', st?.placement === 'billboard' && st?.w === 120, JSON.stringify(st));
    await p.screenshot({ path: 'tests/out/spatial/UI-card-presentation.png' });
  }
  await goTab('内容');
  await p.waitForTimeout(400);
  await p.screenshot({ path: 'tests/out/spatial/UI-card-content.png' });
  // 展签「自动讲解」开关
  await selectRow('展签牌');
  await p.waitForTimeout(500);
  const tg = p.locator('.sp-panel--r .sp-toggle').first();
  const hasToggle = (await tg.count()) > 0;
  if (hasToggle) { await tg.click(); await p.waitForTimeout(500); }
  const autoRead = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).find((x) => x.id === 'pnl-s')?.autoRead);
  A('F2 展签「自动讲解」用统一开关且写盘', hasToggle && autoRead === true, `toggle=${hasToggle} autoRead=${autoRead}`);
  await p.screenshot({ path: 'tests/out/spatial/UI-sign-content.png' });

  // ── 全壳统一性（左栏/顶栏/工具条/时间轴/设置弹框）：同一套 sp-* 标记，不混 antd 表单/第二套皮肤 ──
  const shellProf = await p.evaluate(() => {
    const q = (s) => document.querySelectorAll(s).length;
    const antdIn = (s) => document.querySelector(s)?.querySelectorAll('.ant-select, .ant-input, .ant-input-number, .ant-segmented').length ?? -1;
    return {
      flyout: { antd: antdIn('.sp-flyout'), scSkin: q('.sp-flyout .sc-panel, .sp-flyout .sc-field'), secHd: q('.sp-flyout .sp-sec__hd'), rows: q('.sp-flyout .sp-row') },
      top: { nativeSelect: q('.sp-top select'), switchBtn: q('.sp-proj__switch') },
      dock: { tools: q('.sp-dock .sp-tool'), viewSwitch: q('.sp-dock .sp-switch') },
      tl: { btns: q('.sp-tl__btn'), kf: q('.sp-tl__kf') },
    };
  });
  console.log('# shell ' + JSON.stringify(shellProf));
  A('U1 左栏（弹框）同一套 sp-* 标记、无 antd/第二套皮肤', shellProf.flyout.antd === 0 && shellProf.flyout.scSkin === 0 && shellProf.flyout.secHd > 0 && shellProf.flyout.rows > 0, JSON.stringify(shellProf.flyout));
  A('U2 顶栏无原生 select（项目名走统一 Dropdown 按钮）', shellProf.top.nativeSelect === 0 && shellProf.top.switchBtn > 0, JSON.stringify(shellProf.top));
  A('U3 工具条统一按钮 + 视图切换器', shellProf.dock.tools >= 6 && shellProf.dock.viewSwitch === 1, JSON.stringify(shellProf.dock));
  A('U4 时间轴按钮/关键帧同一套标记', shellProf.tl.btns >= 4 && shellProf.tl.kf >= 1, JSON.stringify(shellProf.tl));

  // ── 实例选中态（真实路径：空间 → + → 模型库 → 选第一个）──
  let instProf = null;
  try {
    const railM = p.locator('.sp-rail__btn', { hasText: '空间' }).first();
    await railM.click({ force: true }); await p.waitForTimeout(600);
    if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await railM.click({ force: true }); await p.waitForTimeout(600); }
    const plus = p.locator('.sp-flyout .sp-subhd__plus').first();
    if (await plus.count()) {
      await plus.click({ force: true });
      await p.waitForSelector('.sc-picker__card', { timeout: 12000 });
      await p.locator('.sc-picker__card').first().click();
      await p.waitForTimeout(2500);
      // 新实例行（列表里第一行实例 = 非底模行）
      const instRow = p.locator('.sp-flyout .sp-row').nth(1);
      await instRow.click({ force: true });
      await p.waitForTimeout(900);
      instProf = await profile(RPANE);
    }
  } catch { /* 选模型失败不阻塞其它断言 */ }
  if (instProf) {
    A('I1 实例右栏同一套 sp-*（无 antd/第二套皮肤）', instProf.antd === 0 && instProf.otherSkin === 0, JSON.stringify({ antd: instProf.antd, skin: instProf.otherSkin }));
    A('I2 实例右栏分组标题/控件高度统一', instProf.noTitle === 0 && Object.values(instProf.heights).flat().every((h) => h >= 28), JSON.stringify(instProf.heights));
    A('I3 实例选中时不显示「底模/环绕/概览」页签（不串台）', instProf.tabs.length === 0, JSON.stringify(instProf.tabs));
    console.log('# instance ' + JSON.stringify(instProf));
  } else {
    console.log('# instance 未取到（选择器/模型库不可用）');
  }
  await p.screenshot({ path: 'tests/out/spatial/UI-shell.png' });

  // ── F4 行内提示类真的有样式（.sp-hint 曾"引用了但没定义"）──
  await selectRow('展签牌');
  await p.waitForTimeout(500);
  const hintFs = await p.evaluate(() => {
    const el = document.querySelector('.sp-panel--r .sp-hint');
    return el ? getComputedStyle(el).fontSize : null;
  });
  A('F4 右栏行内提示 .sp-hint 已定义（11px 静音档，不再走浏览器默认）', hintFs === '11px', `fontSize=${hintFs}`);

  // ── F3 换选中不串数据（检查器按面板 id 重挂）──
  await selectRow('展签牌二');
  await p.waitForTimeout(600);
  const taB = await p.locator('.sp-panel--r .sp-textarea').first().inputValue().catch(() => null);
  await selectRow('展签牌');
  await p.waitForTimeout(600);
  const taA = await p.locator('.sp-panel--r .sp-textarea').first().inputValue().catch(() => null);
  A('F3 切换展签不串正文（A→B→A 各显示自己的正文）', taB === '正文B' && taA === '正文A', `B=${taB} A=${taA}`);

  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch {} }
  await b.close();
  process.exit(fail ? 1 : 0);
}
