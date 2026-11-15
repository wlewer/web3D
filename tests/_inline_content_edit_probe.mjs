/**
 * 卡片/展签「就地改内容」真跑（2026-11-13）
 *   E1 单击卡片只选中（不弹编辑浮层）
 *   E2 双击卡片 → 浮层带出原标题/正文
 *   E3 保存 → 文档更新 + 卡面文字即时变 + 浮层关闭 + 镜头零漂移
 *   E4 Esc 取消 → 文档不变
 *   E5 双击展签贴片 → 改标题/正文 → 文档更新 + 画布像素真的变了（重绘证据）
 *   E6 自动保存落库（GET 场景能读到新内容）
 *   Z  无脚本异常
 * 临时场景用完软删；不碰真实数据。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-就地编辑' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-就地编辑', status: 'draft',
      instances: [{
        instanceId: 'inst-ie-1',
        model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [
        {
          id: 'pnl-sign', component: 'sign', title: '旧展签', text: '旧展签正文', instanceId: null,
          anchor: [0, 1.1, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0,
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'pnl-kpi', component: 'kpi', title: '指标卡', instanceId: null,
          anchor: [-1.6, 1.3, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0,
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
      ],
      data: { cards: [
        {
          id: 'crd-t', kind: 'text', title: '旧标题', text: '旧正文', instanceId: null,
          anchor: [0, 1.9, -1.4], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'crd-r', kind: 'entity', title: '旧参数卡', instanceId: null,
          anchor: [1.8, 1.3, -1.4], sizePx: { w: 240, h: 120 }, priority: 50, placement: 'world', occlusion: 'none',
          content: { rows: [{ cells: ['设备', '3# 泵'] }, { cells: ['状态', '运行中'] }] },
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
      ] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const cardNode = p.locator('[data-ov-id="crd-t"]');
  A('E0 卡片已在画布浮层出现', (await cardNode.count()) > 0 && await cardNode.first().isVisible().catch(() => false), `count=${await cardNode.count()}`);

  const cam0 = await camOf();
  // 选中描边的视觉证据：点前/点后同一区域截图像素必须变化
  const cb = await cardNode.first().boundingBox().catch(() => null);
  const selClip = cb ? { x: Math.max(0, cb.x - 8), y: Math.max(0, cb.y - 8), width: Math.min(280, cb.width + 16), height: Math.min(160, cb.height + 16) } : null;
  const selShot0 = selClip ? await p.screenshot({ clip: selClip }).catch(() => null) : null;
  // E1 单击 = 选中，不弹编辑
  await cardNode.first().click({ force: true });
  await p.waitForTimeout(400);
  const selShot1 = selClip ? await p.screenshot({ clip: selClip }).catch(() => null) : null;
  const openedOnSingle = await p.locator('.sp-inlineed').count();
  A('E1 单击只选中（不弹编辑浮层）', openedOnSingle === 0, `inlineed=${openedOnSingle}`);
  const sel1 = await cardNode.first().getAttribute('data-selected');
  const selOther = await p.locator('[data-ov-id="crd-r"]').first().getAttribute('data-selected').catch(() => null);
  A('E1b 选中卡片在画布上有描边标记（互斥）', sel1 === '1' && selOther !== '1', JSON.stringify({ sel1, selOther }));
  A('E1c 选中描边真的画出来了（同区域像素变化）', !!(selShot0 && selShot1 && Buffer.compare(selShot0, selShot1) !== 0), `clip=${JSON.stringify(selClip)} bytes ${selShot0?.length ?? 0}→${selShot1?.length ?? 0}`);

  // G 手势守卫：拖拽 / 拖到卡上松手 / 带位移的快连点 都不得弹出编辑浮层
  const cbx = await cardNode.first().boundingBox();
  let gEd = 0, gDrift = null;
  if (cbx) {
    const cx = cbx.x + cbx.width / 2, cy = cbx.y + cbx.height / 2;
    const camG0 = await camOf();
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    for (let i = 1; i <= 5; i++) await p.mouse.move(cx + i * 8, cy + i * 4);
    await p.mouse.up();
    await p.waitForTimeout(500);
    gEd = await p.locator('.sp-inlineed').count();
    const camG1 = await camOf();
    gDrift = camG0 && camG1 ? dist(camG0, camG1) : null;
  }
  A('G1 在卡片上拖拽不误开编辑器', !!cbx && gEd === 0, `inlineed=${gEd} camDrift=${gDrift?.toFixed(3) ?? 'n/a'}`);

  // 从空白处拖到卡片上松手（转视角收尾落点恰在卡片）
  const stg = await p.locator('.sc-stage__viewport').boundingBox();
  if (stg && cbx) {
    const sx = stg.x + stg.width * 0.2, sy = stg.y + stg.height * 0.75;
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx + (cbx.x + cbx.width / 2 - sx) * i / 6, sy + (cbx.y + cbx.height / 2 - sy) * i / 6);
    await p.mouse.up();
    await p.waitForTimeout(500);
  }
  A('G2 拖到卡片上松手不误开编辑器', (await p.locator('.sp-inlineed').count()) === 0, `inlineed=${await p.locator('.sp-inlineed').count()}`);

  // 带位移的快连点（>6px）：浏览器通常不发 dblclick；即便发了也不应把拖动当双击
  if (cbx) {
    const cx = cbx.x + cbx.width / 2, cy = cbx.y + cbx.height / 2;
    await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.up();
    await p.mouse.move(cx + 14, cy + 6); await p.mouse.down(); await p.mouse.up();
    await p.waitForTimeout(500);
  }
  A('G3 带位移的快连点不误开编辑器', (await p.locator('.sp-inlineed').count()) === 0, `inlineed=${await p.locator('.sp-inlineed').count()}`);

  // G 组会真的转视角（起点在画布空白）；后续按固定世界点双击前必须复位机位
  await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], zoom: 1 }));
  await p.waitForTimeout(1500);

  // E2 双击 → 浮层带出原内容
  await cardNode.first().dblclick({ force: true });
  await p.waitForTimeout(700);
  const ed = p.locator('.sp-inlineed');
  const edShown = (await ed.count()) > 0 && await ed.first().isVisible().catch(() => false);
  const initTitle = edShown ? await p.locator('.sp-inlineed input.sp-input').first().inputValue() : '';
  const initBody = edShown ? await p.locator('.sp-inlineed textarea').first().inputValue() : '';
  A('E2 双击卡片弹出编辑浮层并带出原内容', edShown && initTitle === '旧标题' && initBody === '旧正文', JSON.stringify({ edShown, initTitle, initBody }));

  // E3 改内容并保存
  await p.locator('.sp-inlineed input.sp-input').first().fill('新标题');
  await p.locator('.sp-inlineed textarea').first().fill('新正文\n第二行');
  await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
  await p.waitForTimeout(900);
  const d1 = await docOf();
  const card1 = (d1?.data?.cards ?? []).find((x) => x.id === 'crd-t');
  const cardText = await cardNode.first().textContent();
  const cam1 = await camOf();
  A('E3a 保存后文档已更新', card1?.title === '新标题' && card1?.text === '新正文\n第二行', JSON.stringify({ t: card1?.title, b: card1?.text }));
  A('E3b 卡面文字即时更新', !!cardText && cardText.includes('新标题') && cardText.includes('新正文'), JSON.stringify(cardText?.slice(0, 60)));
  const rightTitle = await p.locator('input[placeholder="留空则不显示标题条"]').first().inputValue().catch(() => null);
  A('E3d 右栏检查器同步新标题（同一份文档）', rightTitle === '新标题', `rightTitle=${JSON.stringify(rightTitle)}`);
  A('E3c 浮层关闭且镜头零漂移', (await p.locator('.sp-inlineed').count()) === 0 && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.05, `drift=${cam0 && cam1 ? dist(cam0, cam1).toFixed(3) : 'n/a'}`);

  // E4 取消不写
  await cardNode.first().dblclick({ force: true });
  await p.waitForTimeout(500);
  await p.locator('.sp-inlineed textarea').first().fill('不该保存的正文');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(500);
  const d2 = await docOf();
  const card2 = (d2?.data?.cards ?? []).find((x) => x.id === 'crd-t');
  A('E4 Esc 取消不写文档', (await p.locator('.sp-inlineed').count()) === 0 && card2?.text === '新正文\n第二行', JSON.stringify(card2?.text));

  // E5 展签双击 → 改内容 → 画布重绘
  const aim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor('pnl-sign');
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  const clip = stage ? { x: stage.x, y: stage.y, width: Math.min(600, stage.width), height: Math.min(400, stage.height) } : undefined;
  let sigBefore = null;
  const details = [];
  if (aim) {
    await p.evaluate(() => {
      window.__clickDetails = [];
      document.querySelector('.sc-stage__viewport')?.addEventListener('click', (e) => window.__clickDetails.push(e.detail), true);
    });
    sigBefore = await p.screenshot({ clip }).catch(() => null);   // 未选中态截图
    var camSign = await camOf();
    await p.mouse.dblclick(aim.x, aim.y);
    await p.waitForTimeout(700);
    details.push(...(await p.evaluate(() => window.__clickDetails || [])));
  }
  const camSignAfter = await camOf();
  A('E5d 双击展签不改镜头（内容编辑优先于“双击商品聚焦”）', !!camSign && !!camSignAfter && dist(camSign, camSignAfter) < 0.05, `drift=${camSign && camSignAfter ? dist(camSign, camSignAfter).toFixed(3) : 'n/a'}`);
  const signEd = (await p.locator('.sp-inlineed').count()) > 0;
  let signInit = '';
  if (signEd) {
    signInit = await p.locator('.sp-inlineed input.sp-input').first().inputValue();
    await p.locator('.sp-inlineed input.sp-input').first().fill('新展签');
    await p.locator('.sp-inlineed textarea').first().fill('新展签正文');
    await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
    await p.waitForTimeout(1200);
  }
  const sigAfter = clip ? await p.screenshot({ clip }).catch(() => null) : null;
  const d3 = await docOf();
  const panel3 = (d3?.panels ?? []).find((x) => x.id === 'pnl-sign');
  A('E5a 双击展签弹出编辑并保存到文档', signEd && signInit === '旧展签' && panel3?.title === '新展签' && panel3?.text === '新展签正文', JSON.stringify({ signEd, signInit, t: panel3?.title, b: panel3?.text }));
  const pixelChanged = !!(sigBefore && sigAfter && Buffer.compare(sigBefore, sigAfter) !== 0);
  const rightTexts = await p.locator('.sp-panel--r textarea').evaluateAll((els) => els.map((e) => e.value)).catch(() => []);
  A('E5c 右栏展签正文同步（就地编辑与右栏同源）', rightTexts.includes('新展签正文'), JSON.stringify(rightTexts));
  A('E5b 展签贴片真的重绘（画布像素变化）', pixelChanged, `bytes ${sigBefore?.length ?? 0} → ${sigAfter?.length ?? 0}`);

  // E6 自动保存落库
  let persisted = null;
  for (let i = 0; i < 20; i++) {
    const cur = await api(`/scenes/${scene}`);
    const d = (cur.body?.data ?? cur.body) ?? {};
    const pc = ((d.panels ?? []).find((x) => x.id === 'pnl-sign'));
    const cc = ((d.data?.cards ?? d.cards ?? []).find((x) => x.id === 'crd-t'));
    if (pc?.title === '新展签' && cc?.title === '新标题') { persisted = { pc, cc }; break; }
    await p.waitForTimeout(600);
  }
  A('E6 自动保存落库（重新 GET 能读到新内容）', !!persisted, persisted ? JSON.stringify({ panel: persisted.pc.title, card: persisted.cc.title }) : 'not persisted');

  // E7 参数行卡片（entity）→ 改行文本 → 写回 content.rows
  const rowsNode = p.locator('[data-ov-id="crd-r"]');
  let rowsBodyInit = '';
  if (await rowsNode.count()) {
    await rowsNode.first().dblclick({ force: true }).catch(() => {});
    await p.waitForTimeout(600);
    let open = await p.locator('.sp-inlineed').count();
    if (!open) {
      // 兜底：某些避让档下节点盒可能被裁，直接派发 dblclick（React 合成事件照常处理）
      await p.evaluate(() => document.querySelector('[data-ov-id="crd-r"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 900, clientY: 300 })));
      await p.waitForTimeout(500);
      open = await p.locator('.sp-inlineed').count();
    }
    rowsBodyInit = await p.locator('.sp-inlineed textarea').first().inputValue().catch(() => '');
    await p.locator('.sp-inlineed textarea').first().fill(['设备 | 3# 泵', '状态 | 已停机'].join('\n'));
    await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
    await p.waitForTimeout(800);
  }
  const dR = await docOf();
  const cardR = (dR?.data?.cards ?? []).find((x) => x.id === 'crd-r');
  A('E7 参数行卡片可编辑（每行 名称 | 值 → content.rows）',
    rowsBodyInit === ['设备 | 3# 泵', '状态 | 运行中'].join('\n') && cardR?.content?.rows?.[1]?.cells?.[1] === '已停机',
    JSON.stringify({ rowsBodyInit, rows: cardR?.content?.rows }));

  // E7b 就地编辑走同一条 commit → Ctrl+Z 可撤销（不偏离既有撤销栈）
  await cardNode.first().dblclick({ force: true }).catch(async () => {
    // 卡片可能被避让到视口外：直接派发 dblclick（React 合成事件照常处理）
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-t"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 700, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  await p.locator('.sp-inlineed input.sp-input').first().fill('撤销测试');
  await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
  await p.waitForTimeout(700);
  const titleAfterEdit = ((await docOf())?.data?.cards ?? []).find((x) => x.id === 'crd-t')?.title;
  await p.locator('.sc-stage__viewport canvas').click({ position: { x: 40, y: 40 } }).catch(() => {});
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(700);
  const titleAfterUndo = ((await docOf())?.data?.cards ?? []).find((x) => x.id === 'crd-t')?.title;
  A('E7b 就地编辑可撤销（Ctrl+Z 回到上一版）', titleAfterEdit === '撤销测试' && titleAfterUndo === '新标题', JSON.stringify({ titleAfterEdit, titleAfterUndo }));

  // H1 连续编辑不同对象：浮层初始值必须每次重取（不串上一张的文案）
  await cardNode.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-t"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 760, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  await p.locator('.sp-inlineed input.sp-input').first().fill('串台检查卡');
  await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
  await p.waitForTimeout(600);
  // 再编辑展签：初始标题必须是展签自己的（新展签），不能带出上一张卡的标题
  const signAim2 = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor('pnl-sign');
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  let signTitleInH1 = null;
  if (signAim2) {
    await p.mouse.dblclick(signAim2.x, signAim2.y);
    await p.waitForTimeout(600);
    signTitleInH1 = await p.locator('.sp-inlineed input.sp-input').first().inputValue().catch(() => null);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
  }
  // 回到卡片：初始标题应为刚保存的卡标题
  await cardNode.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-t"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 760, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  const cardTitleInH1 = await p.locator('.sp-inlineed input.sp-input').first().inputValue().catch(() => null);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  A('H1 连续编辑不同对象不串值', signTitleInH1 === '新展签' && cardTitleInH1 === '串台检查卡', JSON.stringify({ signTitleInH1, cardTitleInH1 }));

  // H2 视口边缘双击：浮层必须被夹回可视区（不超出右/下边界）
  const vp = await p.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const rowsNode2 = p.locator('[data-ov-id="crd-r"]');
  if (await rowsNode2.count()) {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-r"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: window.innerWidth - 6, clientY: window.innerHeight - 6 })));
    await p.waitForTimeout(500);
  }
  const edBox = await p.locator('.sp-inlineed').first().boundingBox().catch(() => null);
  const inView = !!edBox && edBox.x >= 7 && edBox.y >= 7 && edBox.x + edBox.width <= vp.w + 1 && edBox.y + edBox.height <= vp.h + 1;
  A('H2 边缘双击时浮层自动夹进可视区', inView, JSON.stringify({ edBox, vp }));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);

  // H3 Ctrl+Enter 直接保存（不点按钮）；标题栏 Enter 只跳到正文，不保存
  await cardNode.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-t"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 760, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  await p.locator('.sp-inlineed input.sp-input').first().fill('快捷键卡');
  await p.locator('.sp-inlineed input.sp-input').first().press('Enter');   // 只聚焦正文
  const stillOpenAfterEnter = (await p.locator('.sp-inlineed').count()) > 0;
  await p.locator('.sp-inlineed textarea').first().fill('快捷键保存正文');
  await p.keyboard.press('Control+Enter');
  await p.waitForTimeout(700);
  const cardHot = ((await docOf())?.data?.cards ?? []).find((x) => x.id === 'crd-t');
  A('H3 标题 Enter 不保存、Ctrl+Enter 保存', stillOpenAfterEnter && cardHot?.title === '快捷键卡' && cardHot?.text === '快捷键保存正文' && (await p.locator('.sp-inlineed').count()) === 0,
    JSON.stringify({ stillOpenAfterEnter, t: cardHot?.title, b: cardHot?.text }));

  // H4 卡片标题长度与右栏一致（32 字符上限，不静默丢后半段）
  await cardNode.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-t"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 760, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  const titleInput = p.locator('.sp-inlineed input.sp-input').first();
  await titleInput.fill('');
  await titleInput.pressSequentially('x'.repeat(40));
  const typedLen = (await titleInput.inputValue()).length;
  await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
  await p.waitForTimeout(600);
  const cardLen = (((await docOf())?.data?.cards ?? []).find((x) => x.id === 'crd-t')?.title ?? '').length;
  A('H4 卡片标题上限 32（输入即截断，保存后不丢字）', typedLen === 32 && cardLen === 32, JSON.stringify({ typedLen, cardLen }));

  // H5 展签标题清空 → 保持原值（与右栏检查器同口径）
  const signAim3 = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor('pnl-sign');
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  if (signAim3) {
    await p.mouse.dblclick(signAim3.x, signAim3.y);
    await p.waitForTimeout(600);
    await p.locator('.sp-inlineed input.sp-input').first().fill('');
    await p.locator('.sp-inlineed button', { hasText: '保存' }).click();
    await p.waitForTimeout(600);
  }
  const signTitleAfterClear = ((await docOf())?.panels ?? []).find((x) => x.id === 'pnl-sign')?.title;
  A('H5 展签标题清空不会把牌变没标题', signTitleAfterClear === '新展签', JSON.stringify({ signTitleAfterClear }));

  // E8 非展签面板（kpi）：双击不弹文本编辑器（内容来自数据源，不做就地文本编辑）
  const kpiAim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor('pnl-kpi');
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  if (kpiAim) { await p.mouse.click(kpiAim.x, kpiAim.y); await p.waitForTimeout(300); await p.mouse.dblclick(kpiAim.x, kpiAim.y); await p.waitForTimeout(600); }
  A('E8 非展签面板双击不弹就地编辑（不越权改数据面板）', (await p.locator('.sp-inlineed').count()) === 0, `aim=${JSON.stringify(kpiAim)}`);

  // E9 展厅只读：双击卡片/展签都不出现就地编辑器
  await p.goto('about:blank');
  await p.waitForTimeout(400);
  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  const pt = pub.body?.publishToken ?? '';
  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);
  const shCard = p.locator('[data-ov-id="crd-t"]');
  let shOpened = 0;
  if (await shCard.count()) { await shCard.first().dblclick({ force: true }).catch(() => {}); await p.waitForTimeout(500); shOpened = await p.locator('.sp-inlineed').count(); }
  const shSignAim = await p.evaluate(() => {
    const cam = window.__viewer?.current?.getCamera?.();
    const st = document.querySelector('.sr-stage');
    if (!cam || !st) return null;
    cam.updateMatrixWorld();
    const v = cam.position.clone().set(0, 1.1, -1.8).project(cam);
    const r = st.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  });
  if (shSignAim) { await p.mouse.dblclick(shSignAim.x, shSignAim.y).catch(() => {}); await p.waitForTimeout(500); }
  A('E9 展厅只读：双击卡片/展签不出现就地编辑', shOpened === 0 && (await p.locator('.sp-inlineed').count()) === 0, `cardOpened=${shOpened} publish=${pub.status}`);

  // E9a 展厅不得出现"改尺寸手柄"（只读端不能有编辑 affordance）
  const shResize = await p.locator('[data-ov-resize]').count();
  A('E9a 展厅无改尺寸手柄（只读）', shResize === 0, 'resizeHandles=' + shResize);

  // E9b 发布快照必须带上就地编辑后的内容（卡标题 32 字 / 卡正文 / 展签正文）
  const mf = await api(`/scenes/public/${scene}/manifest`);
  const mp = (mf.body?.data?.panels ?? mf.body?.panels ?? []).find((x) => x.id === 'pnl-sign');
  const mc = (mf.body?.data?.cards ?? mf.body?.cards ?? []).find((x) => x.id === 'crd-t');
  A('E9b 展厅快照带上就地编辑后的卡/展签内容',
    mp?.text === '新展签正文' && (mc?.title || '').length === 32 && (mc?.text || '') === '快捷键保存正文',
    JSON.stringify({ panelText: mp?.text, cardTitleLen: (mc?.title || '').length, cardText: mc?.text }));


  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
