/**
 * 高保真编辑器 UI 设计稿 · 验收探针
 * ==================================
 * 目标文件：docs/05-商业化设计/编辑器UI高保真设计-v1.0/index.html
 * 断言的是「真实可用」，不是「看起来像」：
 *   A 加载与素材（真机截图/真实海报必须真的解码成功）
 *   B 两种视口下无横向溢出、画布尺寸达标
 *   C 顶/左/右/底/工具胶囊 五处收缩 → 画布实测变大，展开后回到原值
 *   D 模板库：分类筛选 / 搜索 / 点击引入 / 撤销回退
 *   E 3D ⇄ 2D 一键切换：2D 栅格块数 = 可见内容块数；切回 3D 世界坐标不变
 *   F 检查器：改坐标数值 → 画布元素实时跟随；切挂载 → 世界位置保持
 *   G gizmo 形态随工具切换（平移箭头 / 旋转圆环 / 缩放方块）
 *   H 画布拖拽落位 + 「点选再点取消」
 *   I 右栏四个 tab 均有内容；J 主题/密度偏好生效并持久化
 * 用法：node tests/_hifi_ui_verify.mjs            （headless，几何断言与通道无关）
 *       PROBE_HEADED=1 node tests/_hifi_ui_verify.mjs  （真窗口出图，供肉眼复核）
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { openProbePage, channelKind } from './_browser_channel.mjs';

const ROOT = path.resolve(process.cwd());
const FILE = path.join(ROOT, 'docs/05-商业化设计/编辑器UI高保真设计-v1.0/index.html');
const OUT = path.join(ROOT, 'tests/out/hifi-ui');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function run(page, W, H, tag) {
  await page.setViewportSize({ width: W, height: H });
  await page.waitForTimeout(260);
  // 每个视口都从「全部展开」起步，避免上一轮中途异常把收缩态带进来污染判定
  await page.evaluate(() => { S.collapsed = { top: false, tool: false, left: false, right: false, bottom: false }; S.view = '3d'; S.rightTab = 'props'; S.leftTab = 'library'; applyCollapse(); renderAll(); });
  await page.waitForTimeout(320);

  // ---------- B 无横向溢出 / 画布尺寸 ----------
  const geo = await page.evaluate(() => {
    const s = document.getElementById('stage').getBoundingClientRect();
    return {
      docW: document.documentElement.scrollWidth, winW: window.innerWidth,
      docH: document.documentElement.scrollHeight, winH: window.innerHeight,
      stageW: Math.round(s.width), stageH: Math.round(s.height),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      hud: document.querySelectorAll('#items .hud').length,
    };
  });
  ok(`B1[${tag}] 无横向溢出`, !geo.overflowX, `doc=${geo.docW} win=${geo.winW}`);
  ok(`B2[${tag}] 画布尺寸达标`, geo.stageW >= 360 && geo.stageH >= 260, `stage=${geo.stageW}×${geo.stageH}`);
  ok(`B3[${tag}] 画布 HUD 全部渲染`, geo.hud >= 9, `hud=${geo.hud}`);
  // ★ 悬浮件互相抢位是这类「胶囊 + 角标」布局最容易犯的错（本轮实测抓到两个胶囊重叠挡住按钮）
  const lay = await page.evaluate(() => {
    const R = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect() : null; };
    const area = (a, b) => (!a || !b ? 0 : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
    const d = R('#dock'), v = R('#viewPills'), st = R('#status'), tr = R('.tray'), tl = R('.chrome-tl'), sg = R('#stage');
    return { dockVsPills: Math.round(area(d, v)), dockVsTray: Math.round(area(d, tr)), dockVsStatus: Math.round(area(d, st)), tlVsPills: Math.round(area(tl, v)), dockW: Math.round(d.width), stageW: Math.round(sg.width) };
  });
  ok(`B4[${tag}] 悬浮件互不抢位且不溢出画布`, lay.dockVsPills === 0 && lay.dockVsTray === 0 && lay.dockVsStatus === 0 && lay.tlVsPills === 0 && lay.dockW <= lay.stageW - 12, JSON.stringify(lay));
  // ★ 默认态可读性：浮层卡片不该因为「被挡时=淡显」策略被永久压暗；gizmo 必须对准中心而不是左上角
  const vis = await page.evaluate(() => {
    const ov = Array.from(document.querySelectorAll('.hud--overlay')).filter((e) => !e.classList.contains('is-hidden')).map((e) => getComputedStyle(e).opacity);
    const it = byId(S.items.find((i) => i.mode === 'surface').id);
    S.sel = it.id; renderStage();
    const h = document.querySelector(`.hud[data-id="${it.id}"]`);
    const hr = h.getBoundingClientRect();
    const gz = h.querySelector('.gz');
    const gr = gz ? gz.getBoundingClientRect() : null;
    return { minOv: Math.min(...ov.map(Number)), hudC: [hr.x + hr.width / 2, hr.y + hr.height / 2], gzC: gr ? [gr.x + gr.width / 2, gr.y + gr.height / 2] : null };
  });
  ok(`B5[${tag}] 浮层卡片默认可读（不透明）`, vis.minOv >= 0.95, `最低不透明度=${vis.minOv}`);
  ok(`B6[${tag}] gizmo 对准内容块中心`, vis.gzC && Math.abs(vis.gzC[0] - vis.hudC[0]) <= 3 && Math.abs(vis.gzC[1] - vis.hudC[1]) <= 3,
    vis.gzC ? `偏差 ${Math.round(vis.gzC[0] - vis.hudC[0])}, ${Math.round(vis.gzC[1] - vis.hudC[1])}px` : 'gizmo 未渲染');
  // ★ 3D 面片必须真的画出模板画面（本轮实测抓到「米当像素」导致大屏只有一条选中框、里面 6px 图）
  const surf = await page.evaluate(() => {
    const list = Array.from(document.querySelectorAll('.hud--surface')).map((h) => {
      const body = h.querySelector('.hud__body'), img = h.querySelector('img');
      const rb = body.getBoundingClientRect();
      return { w: Math.round(rb.width), h: Math.round(rb.height), iw: img ? Math.round(img.getBoundingClientRect().width) : 0, nat: img ? img.naturalWidth : 0 };
    });
    return { n: list.length, minImgW: Math.min(...list.map((x) => x.iw)), minNat: Math.min(...list.map((x) => x.nat)), sample: list[0] };
  });
  ok(`B7[${tag}] 3D 面片真的画出模板画面`, surf.n >= 4 && surf.minImgW >= 60 && surf.minNat >= 400, JSON.stringify(surf));
  // ★ 顶栏挤成一坨是这类「品牌+元信息+胶囊+按钮」布局的通病，用真实矩形量
  const tb = await page.evaluate(() => {
    const kids = Array.from(document.querySelectorAll('.top__main > *')).map((e) => e.getBoundingClientRect());
    let bad = 0;
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const a = kids[i], b = kids[j];
      const ov = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      if (ov > 0.5) bad++;
    }
    return { bad, n: kids.length };
  });
  ok(`B8[${tag}] 顶栏元素互不重叠`, tb.bad === 0, `重叠对=${tb.bad}/${tb.n}`);

  // ---------- C 四区收缩：画布实测变大 ----------
  const stageBox = () => page.evaluate(() => {
    const s = document.getElementById('stage').getBoundingClientRect();
    return { w: Math.round(s.width), h: Math.round(s.height) };
  });
  const base = await stageBox();
  const hitDiag = await page.evaluate(() => {
    const out = {};
    for (const sel of ['.pane--left .rail__btn[data-act="collapse"]', '.pane--right .rail__btn[data-act="collapse"]', '.dock [data-act="collapse"]']) {
      const b = document.querySelector(sel); if (!b) { out[sel] = 'MISSING'; continue; }
      const r = b.getBoundingClientRect();
      const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      out[sel] = `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} → ${e ? e.tagName + '#' + (e.id || '') + '.' + (e.getAttribute('class') || '').split(' ')[0] : 'null'}`;
    }
    return out;
  });
  console.log(`  [${tag}] 命中诊断 ${JSON.stringify(hitDiag, null, 1)}`);
  const regions = [
    { key: 'top', sel: '.top .top__main [data-act="collapse"][data-region="top"]', axis: 'h', label: '顶栏' },
    { key: 'left', sel: '.pane--left .rail__btn[data-act="collapse"]', axis: 'w', label: '左栏' },
    { key: 'right', sel: '.pane--right .rail__btn[data-act="collapse"]', axis: 'w', label: '右栏' },
    { key: 'bottom', sel: '[data-act="collapse"][data-region="bottom"]', axis: 'h', label: '底部托盘' },
    { key: 'tool', sel: '.dock [data-act="collapse"][data-region="tool"]', axis: 'none', label: '工具胶囊' },
  ];
  for (const rg of regions) {
    const btn = page.locator(rg.sel).first();
    if (!(await btn.count())) { ok(`C[${tag}] ${rg.label}有收起按钮`, false, '选择器未命中'); continue; }
    await btn.click();
    await page.waitForTimeout(360);
    const mid = await stageBox();
    const grew = rg.axis === 'w' ? mid.w > base.w : rg.axis === 'h' ? mid.h > base.h : true;
    const attr = await page.evaluate((k) => document.getElementById('app').dataset[k], rg.key === 'bottom' ? 'bc' : rg.key === 'top' ? 'tc' : rg.key === 'tool' ? 'sc' : rg.key === 'left' ? 'lc' : 'rc');
    ok(`C1[${tag}] ${rg.label}收起后画布变大`, grew && attr === '1', `${base.w}×${base.h} → ${mid.w}×${mid.h}`);
    // ★ 同类 bug 的守门：隐藏 grid 子项会让兄弟项挪位（状态栏塌成 1px、图标轨跑到 1fr 列都实测过）
    const intact = await page.evaluate(() => {
      const st = document.getElementById('status').getBoundingClientRect();
      const hits = ['.pane--left .rail__btn[data-act="collapse"]', '.pane--right .rail__btn[data-act="collapse"]', '#status .mini[data-act="collapse"]']
        .map((s) => { const e = document.querySelector(s); if (!e || getComputedStyle(e).display === 'none') return null; const r = e.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { s, bad: !(t && (t === e || e.contains(t))) }; })
        .filter(Boolean);
      return { stH: Math.round(st.height), stW: Math.round(st.width), bad: hits.filter((h) => h.bad).map((h) => h.s) };
    });
    ok(`C3[${tag}] ${rg.label}收起后布局骨架完好`, intact.stH >= 26 && intact.bad.length === 0, `status高=${intact.stH}px 被遮挡=${intact.bad.join(',') || '无'}`);
    // 展开回来：收起后「收起按钮」自己也被藏起来了，必须用常驻把手（顶栏把手 / 状态栏把手 / 画布小把手）
    const back = page.locator(rg.key === 'top' ? '.top__handle [data-act="collapse"]'
      : rg.key === 'bottom' ? '#status .mini[data-act="collapse"][data-region="bottom"]'
        : rg.key === 'tool' ? '.dockfloat [data-act="collapse"]' : rg.sel).first();
    if (!(await back.count())) { ok(`C2[${tag}] ${rg.label}有展开把手`, false, '选择器未命中'); continue; }
    await back.click();
    await page.waitForTimeout(360);
    const rest = await stageBox();
    ok(`C2[${tag}] ${rg.label}展开后回到原尺寸`, Math.abs(rest.w - base.w) <= 2 && Math.abs(rest.h - base.h) <= 2, `→ ${rest.w}×${rest.h}`);
  }

  // ---------- D 模板库 ----------
  await page.evaluate(() => { S.leftTab = 'library'; S.collapsed.left = false; applyCollapse(); renderLeft(); });
  await page.waitForTimeout(120);
  const allCards = await page.locator('.tpl').count();
  ok(`D1[${tag}] 模板库列出 22 项（10 大屏 + 12 模板包）`, allCards === 22, `count=${allCards}`);
  await page.locator('.fchip', { hasText: '展签' }).first().click();
  await page.waitForTimeout(120);
  const signCards = await page.locator('.tpl').count();
  ok(`D2[${tag}] 分类筛选「展签」生效`, signCards === 3, `count=${signCards}`);
  await page.locator('.fchip', { hasText: '全部' }).first().click();
  await page.locator('#libq').fill('温度');
  await page.waitForTimeout(140);
  const qCards = await page.locator('.tpl').count();
  ok(`D3[${tag}] 搜索「温度」命中`, qCards >= 1 && qCards <= 3, `count=${qCards}`);
  await page.locator('#libq').fill('');
  await page.waitForTimeout(140);
  const n0 = await page.evaluate(() => S.items.length);
  await page.locator('.tpl').first().click();
  await page.waitForTimeout(200);
  const n1 = await page.evaluate(() => S.items.length);
  ok(`D4[${tag}] 点击模板即引入场景`, n1 === n0 + 1, `${n0} → ${n1}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const n2 = await page.evaluate(() => S.items.length);
  ok(`D5[${tag}] 撤销可回退引入`, n2 === n0, `${n1} → ${n2}`);

  // ---------- E 3D ⇄ 2D ----------
  const before = await page.evaluate(() => S.items.map((i) => worldOf(i).join(',')).join('|'));
  await page.locator('.vbtn[data-v="2d"]').click();
  await page.waitForTimeout(260);
  const d2 = await page.evaluate(() => ({
    dashShown: !document.getElementById('dash').hidden,
    itemsHidden: document.getElementById('items').hidden,
    cells: document.querySelectorAll('.dcell').length,
    visible: S.items.filter((i) => i.visible).length,
    imgs: Array.from(document.querySelectorAll('.dcell img')).filter((i) => i.complete && i.naturalWidth > 0).length,
  }));
  ok(`E1[${tag}] 一键 2D：栅格视图接管`, d2.dashShown && d2.itemsHidden, `cells=${d2.cells} visible=${d2.visible}`);
  ok(`E2[${tag}] 2D 块数 = 可见内容块数`, d2.cells === d2.visible, `${d2.cells}/${d2.visible}`);
  ok(`E3[${tag}] 2D 大屏海报图全部真图加载`, d2.imgs >= 2, `loaded=${d2.imgs}`);
  await page.locator('.dcell').nth(1).click();
  await page.waitForTimeout(140);
  const selIn2d = await page.evaluate(() => !!S.sel && !!document.querySelector('.dcell.is-sel'));
  ok(`E4[${tag}] 2D 里点选生效（与 3D 共用选中态）`, selIn2d);
  await page.locator('.dash__hd select').selectOption('2560×1440');
  await page.waitForTimeout(200);
  const resTxt = await page.locator('.dash__m').textContent();
  ok(`E5[${tag}] 2D 分辨率可切换`, /2560/.test(resTxt || ''), (resTxt || '').trim());
  await page.locator('.vbtn[data-v="3d"]').click();
  await page.waitForTimeout(260);
  const after = await page.evaluate(() => S.items.map((i) => worldOf(i).join(',')).join('|'));
  ok(`E6[${tag}] 切回 3D：世界坐标一条没变`, before === after, before === after ? 'identical' : 'DIFF');

  // ---------- F 检查器数值 → 画布跟随；挂载 → 世界保持 ----------
  await page.evaluate(() => { S.rightTab = 'props'; renderRight(); });
  const target = await page.evaluate(() => { const it = S.items.find((i) => !i.mount && i.mode === 'surface'); S.sel = it.id; renderAll(); return { id: it.id, w: worldOf(it) }; });
  const xBefore = target.w[0];
  const inpX = page.locator('#rightScroll [data-patch="anchor.0"]');
  await inpX.fill(String(Number((xBefore + 3).toFixed(2))));
  await page.waitForTimeout(200);
  const moved = await page.evaluate((id) => {
    const it = byId(id); const el = document.querySelector(`.hud[data-id="${id}"]`);
    return { w: worldOf(it)[0], left: el ? Math.round(parseFloat(el.style.left)) : null };
  }, target.id);
  ok(`F1[${tag}] 改 X 数值 → 世界坐标 +3m`, Math.abs(moved.w - (xBefore + 3)) < 0.02, `${xBefore} → ${moved.w}`);
  ok(`F2[${tag}] 改数值 → 画布元素实时跟随`, moved.left != null, `left=${moved.left}px`);

  const mountTest = await page.evaluate(() => {
    const it = S.items.find((i) => i.kind === 'gauge' && i.mount);
    S.sel = it.id; renderAll();
    return { id: it.id, w: worldOf(it), mount: it.mount };
  });
  await page.waitForTimeout(120);
  const selMount = page.locator('#rightScroll [data-patch="mount"]');
  await selMount.selectOption('__scene__');
  await page.waitForTimeout(220);
  const afterScene = await page.evaluate((id) => worldOf(byId(id)), mountTest.id);
  const sameScene = Math.abs(afterScene[0] - mountTest.w[0]) < 0.02 && Math.abs(afterScene[2] - mountTest.w[2]) < 0.02;
  await selMount.selectOption(mountTest.mount);
  await page.waitForTimeout(220);
  const backMount = await page.evaluate((id) => ({ w: worldOf(byId(id)), local: byId(id).anchor }), mountTest.id);
  const sameBack = Math.abs(backMount.w[0] - mountTest.w[0]) < 0.02 && Math.abs(backMount.w[2] - mountTest.w[2]) < 0.02;
  ok(`F3[${tag}] 挂载→场景级：世界位置保持`, sameScene, `${mountTest.w} → ${afterScene}`);
  ok(`F4[${tag}] 场景级→挂设备：世界位置仍保持（局部坐标换算）`, sameBack, `→ ${backMount.w} local=${backMount.local}`);

  // ---------- G gizmo 随工具切换 ----------
  await page.evaluate(() => { S.tool = 'move'; renderDock(); renderStage(); });
  await page.waitForTimeout(140);
  const gMove = await page.locator('.hud.is-sel [data-gz="x"]').count();
  await page.evaluate(() => { S.tool = 'rot'; renderDock(); renderStage(); });
  await page.waitForTimeout(140);
  const gRot = await page.locator('.hud.is-sel [data-gz="ry"]').count();
  await page.evaluate(() => { S.tool = 'scale'; renderDock(); renderStage(); });
  await page.waitForTimeout(140);
  const gScale = await page.locator('.hud.is-sel [data-gz="sx"]').count();
  ok(`G1[${tag}] 移动工具 → 三轴箭头 gizmo`, gMove >= 1, `handles=${gMove}`);
  ok(`G2[${tag}] 环绕工具 → 三色圆环 gizmo`, gRot >= 1, `rings=${gRot}`);
  ok(`G3[${tag}] 缩放工具 → 方块 gizmo`, gScale >= 1, `handles=${gScale}`);

  // ---------- H 拖拽落位 + 点选再点取消 ----------
  await page.evaluate(() => { S.tool = 'select'; renderDock(); });
  const hudBox = await page.evaluate(() => {
    const it = byId(S.sel) || S.items[0];
    S.sel = it.id; renderStage();
    const el = document.querySelector(`.hud[data-id="${it.id}"]`);
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.x + r.width / 2), cy = Math.round(r.y + r.height / 2);
    const top = document.elementFromPoint(cx, cy);
    const th = top && top.closest ? top.closest('.hud') : null;
    return { id: it.id, x: cx, y: cy, topId: th ? th.dataset.id : null };
  });
  ok(`H0[${tag}] 选中项置顶：点它中心命中的就是它自己`, hudBox.topId === hudBox.id, `命中=${hudBox.topId} 期望=${hudBox.id}`);
  const w0 = await page.evaluate((id) => worldOf(byId(id)).join(','), hudBox.id);
  await page.mouse.move(hudBox.x, hudBox.y);
  await page.mouse.down();
  await page.mouse.move(hudBox.x + 70, hudBox.y - 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(220);
  const w1 = await page.evaluate((id) => worldOf(byId(id)).join(','), hudBox.id);
  ok(`H1[${tag}] 画布拖拽即落位（世界坐标变化）`, w0 !== w1, `${w0} → ${w1}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(140);
  const selA = await page.evaluate(() => S.sel);
  // 落点处到底压着哪个内容块，由真实命中决定（不假设）
  const hitId = await page.evaluate(([x, y]) => {
    const e = document.elementFromPoint(x, y);
    const h = e && e.closest ? e.closest('.hud') : null;
    return h ? h.dataset.id : null;
  }, [hudBox.x + 70, hudBox.y - 40]);
  await page.mouse.click(hudBox.x + 70, hudBox.y - 40);
  await page.waitForTimeout(160);
  const selB = await page.evaluate(() => S.sel);
  await page.mouse.click(hudBox.x + 70, hudBox.y - 40);
  await page.waitForTimeout(160);
  const selC = await page.evaluate(() => S.sel);
  ok(`H2[${tag}] 点选 → 再点取消（官方交互语义）`, selA === null && selB === hitId && hitId !== null && selC === null, `命中=${hitId} 选中=${selB} 再点=${selC}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);

  // ---------- I 右栏 tab 均有内容 ----------
  for (const t of ['props', 'data', 'show', 'space']) {
    await page.evaluate((tab) => { S.sel = S.items[1].id; S.rightTab = tab; renderRight(); }, t);
    await page.waitForTimeout(120);
    const len = await page.evaluate(() => document.getElementById('rightScroll').textContent.trim().length);
    ok(`I[${tag}] 右栏 ${t} 有内容`, len > 40, `chars=${len}`);
  }

  // ---------- J 主题 / 密度 ----------
  await page.evaluate(() => { S.theme = 'light'; S.density = 'compact'; applyTheme(); });
  await page.waitForTimeout(200);
  const th = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme, density: document.documentElement.dataset.density,
    bg: getComputedStyle(document.body).backgroundColor, stored: !!localStorage.getItem('sc-hifi-prefs'),
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
  ok(`J1[${tag}] 浅色主题生效`, th.theme === 'light' && th.density === 'compact' && th.stored, `bg=${th.bg}`);
  ok(`J2[${tag}] 浅色 + 紧凑下仍无横向溢出`, !th.overflow);
  // ★ 浅色对比度：卡片文字必须跟着主题翻深，否则「62.4℃ / 注意 75」这类号在白底上糊成一片（实测踩过）
  const con = await page.evaluate(() => {
    const pick = (s) => { const e = document.querySelector(s); return e ? { c: getComputedStyle(e).color, bg: getComputedStyle(e.closest('.w') || document.body).backgroundColor } : null; };
    return {
      signRow: pick('.hud--overlay .sign__l'),
      signTitle: pick('.hud--overlay .sign__t'),
      gaugeSub: pick('.hud--overlay .gauge__sub'),
      tableCell: pick('.hud--overlay .trow .c'),
      pillOk: pick('.hud--overlay .pill--ok'),
      kpiDelta: pick('.hud--overlay .kpi__d'),
    };
  });
  const lum = (rgb) => { const m = String(rgb).match(/\d+/g); if (!m) return -1; const [r, g, b] = m.map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  const darkEnough = Object.entries(con).filter(([, v]) => v).map(([k, v]) => ({ k, l: +lum(v.c).toFixed(2) })).filter((x) => x.l > 0.62);
  ok(`J3[${tag}] 浅色下卡片文字对比度达标`, Object.keys(con).length >= 5 && darkEnough.length === 0, darkEnough.length ? `过浅=${darkEnough.map((d) => `${d.k}:${d.l}`).join(',')}` : `取样=${Object.keys(con).length}`);
  await page.evaluate(() => { S.theme = 'dark'; S.density = 'cosy'; applyTheme(); });
  await page.waitForTimeout(160);
}

const main = async () => {
  const { page, logs, close } = await openProbePage({ viewport: { width: 1440, height: 900 } });
  console.log(`通道=${channelKind()}  文件=${pathToFileURL(FILE).href}`);
  await page.goto(pathToFileURL(FILE).href, { waitUntil: 'load', timeout: 60000 });
  page.setDefaultTimeout(8000);
  await page.waitForTimeout(700);

  // ---------- A 加载与素材 ----------
  const boot = await page.evaluate(() => ({
    hud: document.querySelectorAll('#items .hud').length,
    stageImg: (() => { const i = document.getElementById('stageBg'); return i.complete && i.naturalWidth > 0 ? i.naturalWidth : 0; })(),
    posters: Array.from(document.images).filter((i) => i.complete && i.naturalWidth > 0).length,
    totalImgs: document.images.length,
    tplCount: typeof SCREENS !== 'undefined' ? SCREENS.length : 0,
    dockBtns: document.querySelectorAll('.dock__b').length,
    rails: document.querySelectorAll('.rail__btn').length,
  }));
  ok('A1 视口截图真实解码', boot.stageImg >= 900, `naturalWidth=${boot.stageImg}`);
  ok('A2 全部图片加载成功', boot.posters === boot.totalImgs, `${boot.posters}/${boot.totalImgs}`);
  ok('A3 后台模板库 10 套全部登记', boot.tplCount === 10, `SCREENS=${boot.tplCount}`);
  ok('A4 工具胶囊 + 图标轨渲染', boot.dockBtns >= 10 && boot.rails >= 8, `dock=${boot.dockBtns} rail=${boot.rails}`);

  for (const [W, H, tag] of [[1440, 900, '1440x900'], [1366, 768, '1366x768']]) {
    try { await run(page, W, H, tag); } catch (e) { ok(`X[${tag}] 探针中途异常`, false, String(e.message).split('\n')[0]); }
    await page.screenshot({ path: path.join(OUT, `${W}-default.png`) }).catch(() => {});
  }

  // 关键状态出图（供肉眼复核，不参与判定）——先回到「出厂默认态」，别把测试改过的现场拍进交付图
  await page.setViewportSize({ width: 1680, height: 980 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(700);
  await page.evaluate(() => { S.leftTab = 'library'; S.rightTab = 'props'; S.sel = S.items[0].id; S.tool = 'move'; renderAll(); });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '1680-library.png') });
  await page.evaluate(() => { S.view = '2d'; renderStage(); renderDock(); renderStatus(); });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '1680-2d.png') });
  await page.evaluate(() => { S.view = '3d'; S.collapsed = { top: true, tool: false, left: true, right: true, bottom: true }; applyCollapse(); renderStage(); });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, '1680-max-canvas.png') });
  await page.evaluate(() => { S.collapsed = { top: false, tool: false, left: false, right: false, bottom: false }; applyCollapse(); renderAll(); });
  await page.waitForTimeout(400);
  await page.evaluate(() => { S.theme = 'light'; applyTheme(); });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '1680-light.png') });
  await page.evaluate(() => { S.theme = 'dark'; applyTheme(); $('#drawer').dataset.open = '1'; });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '1680-doc.png') });

  const errs = logs.filter((l) => /pageerror|\[error\]/.test(l));
  ok('K0 无 JS 运行时错误', errs.length === 0, errs.slice(0, 4).join(' | ') || 'clean');

  const fails = results.filter((r) => !r.pass);
  fs.writeFileSync(path.join(OUT, 'verify.json'), JSON.stringify({ channel: channelKind(), at: new Date().toISOString(), results }, null, 2), 'utf8');
  console.log(`\n==== ${results.length - fails.length}/${results.length} 通过 ====`);
  if (fails.length) console.log('未通过：\n' + fails.map((f) => ` - ${f.name}  ${f.detail || ''}`).join('\n'));
  await close();
  process.exit(fails.length ? 1 : 0);
};
main().catch((e) => { console.error('探针异常：', e); process.exit(2); });
