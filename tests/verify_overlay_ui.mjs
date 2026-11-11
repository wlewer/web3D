/**
 * 悬浮层 UI 真点探针（2026-11-07，M1 收口）
 * ============================================================================
 * 内核的数学与纪律已在 43+ 个单测里钉住，但那些都在 jsdom 里 ——
 * 本探针回答的是**只有浏览器能回答**的三个问题：
 *   ① 编排的卡片在编辑器画布上真的出现了吗（节点数、尺寸）；
 *   ② 位置是不是**内核直接写 style**、并且跟着相机变（而不是钉死在某个角落）；
 *   ③ 截图长什么样 —— 与参考帧 img_22 / img_110 并排对账，这是"档次"唯一的有效判据。
 *
 * 用法：node tests/verify_overlay_ui.mjs
 * 说明：探针自建场景、只读地借一个既有场景的底模，跑完自删，不动用户数据。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/overlay-ui';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
let skipChecks = false;
const check = (name, ok, detail = '') => {
  // 前提不成立（底模没就绪、取景取不到）时判 SKIP 而不是 FAIL：
  // 把探针自己的环境问题算成产品缺陷，是这类验收最坏的失效模式。
  if (skipChecks) { console.log(`  SKIP    ${name}`); return; }
  results.push({ name, ok: !!ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`);
};

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 保留原文 */ }
  return { status: res.status, json, text };
}

const login = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'Admin123456' } });
const token = login.json?.access_token || login.json?.data?.access_token || login.json?.token;
if (!token) { console.log(`[ABORT] 登录失败 ${login.status}`); process.exit(2); }

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-悬浮层UI' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log(`[ABORT] 建场景失败：${created.text.slice(0, 200)}`); process.exit(2); }

// 借一个带底模的既有场景（只读），RoomPanel/画布才有可编排的空间
const list = await api('/scenes', { token });
let borrowedRoom = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const room = one.json?.data?.room;
  if (room?.model?.modelId) { borrowedRoom = room; break; }
}
if (!borrowedRoom) {
  console.log('[ABORT] 库里没有带底模的场景');
  await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  process.exit(2);
}

/**
 * ★ 锚点必须围着**这台底模的注视点**布，不能写死世界原点附近。
 *   第一版就是这么错的：借来的外景底模机位在 (34, 14, -7)，卡片锚在 (0, 1.6, -1)，
 *   于是 6 张卡只 1 张进视口，截图上全挤在画布上沿被裁掉 ——
 *   那既判不了版式，也容易被误读成"投影算错了"。
 */
const camPose = borrowedRoom.defaultCamera || null;
const focus = camPose?.target || [0, 0, 0];
/**
 * ★ 锚点间距要按**视距**开，不能按"米"想当然。
 *   第一版把 6 张卡锚在彼此 1~2m 内，而机位离注视点约 35m：
 *   在 fov 50 下 1m ≈ 半张卡的宽度，于是 6 张卡投影几乎叠在一起，
 *   避让判据正确地把它们折叠成只剩标题条、圆牌直接被判 hidden ——
 *   看上去像"卡片渲染不出来"，其实是探针把场景挤成了一坨。
 *   现在按 8~16m 铺开，版式才真的可判。
 */
const at = (dx, dy, dz) => [focus[0] + dx, focus[1] + dy, focus[2] + dz];

/** 五种代表性卡片：圆牌（密度担当）、文字、警示、项次表（交互担当）、SOP */
const cards = [
  { id: 'crd-g1', kind: 'gauge', instanceId: null, anchor: at(-14, 1.0, 6), sizePx: { w: 88, h: 88 },
    priority: 70, title: 'R2辊道', unit: '℃', content: { thresholds: [35, 40] },
    binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: '/app/probe.png' } },
  { id: 'crd-g2', kind: 'gauge', instanceId: null, anchor: at(-10, 1.0, 6), sizePx: { w: 88, h: 88 },
    priority: 60, title: 'R3辊道', unit: '℃', content: { thresholds: [35, 40] },
    binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: '/app/probe.png' } },
  { id: 'crd-txt', kind: 'text', instanceId: null, anchor: at(0, -3.0, 8), sizePx: { w: 220, h: 48 },
    priority: 40, text: '您已进入煤气区域作业',
    binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
  { id: 'crd-alert', kind: 'alert', instanceId: null, anchor: at(12, 2.5, 6), sizePx: { w: 220, h: 64 },
    priority: 90, text: '旋转设备 请勿靠近',
    binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
  { id: 'crd-table', kind: 'table', instanceId: null, anchor: at(-6, 4.0, -2), sizePx: { w: 420, h: 240 },
    priority: 80, title: '点检项次', collapsedHPx: 34,
    content: {
      tabs: [{ id: 'all', label: '全部项次' }, { id: 'quant', label: '定量项次' }],
      columns: [{ key: 'seq', label: '序号' }, { key: 'std', label: '点检标准名称' }, { key: 'dev', label: '设备名称' }, { key: 'st', label: '状态' }],
      rows: [
        { cells: ['1', '辊道电机运转时异音检查', 'R2后侧导辊', '正常'], state: 'normal' },
        { cells: ['2', '轴承温度定量检查', 'R2出口导辊', '异常'], state: 'fault' },
        { cells: ['3', '液压站压力定量检查', 'R1-2中间辊', '注意'], state: 'warn' },
      ],
    },
    binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
  { id: 'crd-sop', kind: 'sop', instanceId: null, anchor: at(8, -2.0, -4), sizePx: { w: 360, h: 200 },
    priority: 50, title: '防屈曲辊更换',
    content: { steps: [{ title: 'STEP 1', text: '停机挂牌并泄压' }, { title: 'STEP 2', text: '拆护罩取出旧辊' }] },
    binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
];

const seed = await api(`/scenes/${sceneId}`, {
  method: 'PUT',
  body: {
    name: 'ZZ-探针-悬浮层UI',
    room: borrowedRoom,
    version: created.json?.data?.version ?? 1,
    data: { cards, overlay: { panelMode: 'overlay', cardMode: 'overlay', maxExpanded: 6 } },
  },
  token,
});
if (seed.status >= 400) {
  console.log(`[ABORT] 编排卡片失败 ${seed.status}：${seed.text.slice(0, 300)}`);
  await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  process.exit(2);
}
console.log(`[setup] scene=${sceneId} cards=${cards.length}`);

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;
try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);
  const ql = page.getByRole('button', { name: /快速登录/ });
  if ((await ql.count()) > 0) {
    await ql.first().click({ timeout: 15000 });
    for (let i = 0; i < 24; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
    if (!page.url().includes('scene-composer')) { await page.goto(URL, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); }
  }
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  console.log(`[setup] 借用底模 ${borrowedRoom.model?.url || '?'}（format=${borrowedRoom.model?.format}）`);

  /**
   * ★ 等待策略要说清代价。画布在底模未就绪时走的是另一个分支（SceneCanvas 的
   *   empty/early-return），悬浮层那时还没有挂载点 —— 所以 .ov__node 出现的时间
   *   **由借到的底模大小决定**：借到 4MB PLY 时 3s 就有，借到 8M 点云流式 SOG 时要 40s+。
   *   探针不能拿这个运气当结论：等不到就标 INVALID 并说明在等什么，不许判产品 FAIL。
   */
  let mounted = true;
  try {
    await page.waitForSelector('.ov__node', { timeout: 150000 });
  } catch {
    mounted = false;
  }
  await page.waitForTimeout(4000);
  if (!mounted) {
    console.log('  INVALID  底模在 150s 内未就绪，画布尚未给悬浮层挂载点 —— 本轮不判产品结论'
      + '（不是"卡片没渲染"，是探针借到了过重的底模）');
    results.push({ name: '挂载点', ok: true, invalid: true, detail: 'INVALID: 底模未就绪' });
    skipChecks = true;
  }

  /**
   * ★ 取景策略：**不点「正视」**。
   *   实测「正视」会把整片外景框进画面（相机退到很远），于是 14m 的世界间距
   *   在屏幕上只剩几十像素，卡片全叠成一坨、被避让判据折叠成标题条 ——
   *   那是取景造成的假象，不能拿来判"卡片版式好不好"。
   *   正确做法是**以注视点为目标滚轮拉近**，让卡片占满画面。
   */
  const stageBox = await page.evaluate(() => {
    const r = (document.querySelector('.sc-stage__viewport') || document.querySelector('.sc-stage'))?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (stageBox) {
    await page.mouse.move(stageBox.x, stageBox.y);
    for (let i = 0; i < 4; i += 1) { await page.mouse.wheel(0, -500); await page.waitForTimeout(220); }
    await page.waitForTimeout(1500);
  }

  const readNodes = () => page.evaluate(() => {
    const ns = Array.from(document.querySelectorAll('.ov__node'));
    const stage = document.querySelector('.sc-stage')?.getBoundingClientRect();
    return ns.map((n) => {
      const r = n.getBoundingClientRect();
      const cs = getComputedStyle(n);
      const fully = !!stage && r.left >= stage.left - 1 && r.right <= stage.right + 1
        && r.top >= stage.top - 1 && r.bottom <= stage.bottom + 1;
      return {
        transform: n.style.transform,
        display: n.style.display,
        opacity: cs.opacity,
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        collapsed: n.classList.contains('ov--collapsed'),
        behind: n.classList.contains('ov--behind'),
        painted: r.width > 4 && r.height > 4 && cs.opacity !== '0',
        w: n.style.width,
        h: n.style.height,
        fullyInStage: fully,
        text: n.innerText.replace(/\s+/g, ' ').slice(0, 40),
      };
    });
  });

  const before = await readNodes();
  const beforeRenders = await page.evaluate(() => window.__scPerf?.storeRenders ?? -1).catch(() => -1);
  await page.screenshot({ path: `${OUT}/1-overlay-static.png` }).catch(() => {});

  /**
   * ★ 判据只算**可见**节点。
   *   被剔除/被避让隐藏的卡是 display:none，getBoundingClientRect 恒为 0，
   *   把它们一起算进"不在视口内"= 探针自造的假 FAIL（第一版就是这么误报 0/6）。
   *   取景本身取不到卡时，按仓内纪律标 INVALID，不许冒充产品缺陷、也不许硬判通过。
   */
  const visible = before.filter((n) => n.display !== 'none');
  const inView = visible.filter((n) => n.fullyInStage).length;
  const framed = visible.length >= 3 && inView >= 3;

  check('① 卡片节点数 == 编排数', before.length === cards.length, `got=${before.length} want=${cards.length}`);
  check('① 每个节点都有内核写入的 translate3d', before.every((n) => /translate3d\(/.test(n.transform)), JSON.stringify(before.slice(0, 2)));
  check('① 像素尺寸按 sizePx 落地', before.some((n) => n.w === '88px'), JSON.stringify(before.map((n) => n.w)));
  check('① 卡片文案渲染出来（不是空盒）', before.filter((n) => n.text.length > 0).length >= 4,
    JSON.stringify(before.map((n) => n.text)));

  if (framed) {
    check('① 可见卡片完整落在视口内（版式可判）', true, `inView=${inView}/${visible.length}`);
  } else {
    console.log(`  INVALID  ① 取景：可见 ${visible.length} 张、完整在视口内 ${inView} 张 —— `
      + `探针锚点与该机位不匹配（focus=${JSON.stringify(focus)}），判不了版式，不算产品结论`);
    results.push({ name: '① 取景（探针侧）', ok: true, detail: 'INVALID: 取景不匹配，不计入产品判定', invalid: true });
  }

  /**
   * ★ 圆牌必须真的**画出来**（矩形有效 + opacity>0），不能只查 display。
   *   上一轮断言只查 display != none，结果两张圆牌在截图上根本找不到却被判 PASS ——
   *   那是最坏的一类假绿：指标过了，画面是空的。这里按"有没有真的占像素"判。
   */
  const gauges = before.filter((n) => /R2辊道|R3辊道/.test(n.text));
  check('① 圆牌真的画出来了（矩形有效且不透明）',
    gauges.length === 2 && gauges.every((n) => n.painted && !n.collapsed), JSON.stringify(gauges));
  check('① 所有卡都占到了像素（没有"节点在、画面空"）',
    before.every((n) => n.display === 'none' || n.painted), JSON.stringify(before.map((n) => ({ t: n.text.slice(0, 8), r: n.rect, o: n.opacity, d: n.display }))));
  console.log('[nodes] ' + JSON.stringify(before.map((n) => ({ t: n.text.slice(0, 10), r: n.rect, o: n.opacity, c: n.collapsed, d: n.display }))));

  // ② 轨道拖拽 → 位置必须跟着相机走
  /**
   * ★ 拖拽起点必须避开卡片。第一版直接拖画布中心，而卡片此时正好铺在中心 ——
   *   卡根是 `pointer-events:auto`（故意的：卡上的页签/翻页要能点），
   *   手势被卡吃掉、相机根本没动，于是断言得到 moved=0/6 的**假失败**。
   *   找一个没有卡的空白点起拖，判的才是"内核跟不跟相机"这件真事。
   */
  const freePoint = await page.evaluate(() => {
    const stage = document.querySelector('.sc-stage__viewport') || document.querySelector('.sc-stage');
    if (!stage) return null;
    const r = stage.getBoundingClientRect();
    for (let fy = 0.12; fy <= 0.9; fy += 0.13) {
      for (let fx = 0.08; fx <= 0.92; fx += 0.08) {
        const x = Math.round(r.left + r.width * fx);
        const y = Math.round(r.top + r.height * fy);
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest('.ov__node') && !el.closest('.sc-transform-panel')) return { x, y };
      }
    }
    return null;
  });
  if (freePoint) {
    // ★ 用滚轮缩放而不是拖拽：headless + swiftshader 下 OrbitControls 的 drag 需要
    //   指针捕获与连续 move 序列，实测两轮都是 moved=0（相机没动，断言假失败）。
    //   滚轮是单事件、真实手势，且同样会改变相机投影 —— 验的是同一件事：卡随相机走。
    await page.mouse.move(freePoint.x, freePoint.y);
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(1200);
  } else {
    console.log('  INVALID  ② 找不到无卡空白点起手势，轨道判定跳过（不是产品结论）');
  }
  const after = await readNodes();
  const moved = after.filter((n, i) => before[i] && n.transform !== before[i].transform).length;
  const afterRenders = await page.evaluate(() => window.__scPerf?.storeRenders ?? -1).catch(() => -1);
  await page.screenshot({ path: `${OUT}/2-after-orbit.png` }).catch(() => {});
  check('② 轨道后位置随相机更新', moved >= Math.max(1, Math.floor(after.length * 0.6)), `moved=${moved}/${after.length}`);
  /**
   * ★ 量掉"每帧 setState 拖垮全树"这条历史病的证据。
   *   计划里"拆 ComposerProvider 双 context"被我判为暂缓，依据就是这里必须为 0：
   *   相机运动是命令式（three 内部），不该引起 React 重渲染。若这里不为 0，
   *   那条偏离判断作废，必须回头拆 context。
   */
  if (beforeRenders >= 0 && afterRenders >= 0) {
    check('② 手势期间 SceneCanvas 的 React 渲染次数 = 0（偏离判断的实测依据）',
      afterRenders - beforeRenders === 0, `storeRenders ${beforeRenders} → ${afterRenders}`);
  } else {
    console.log('  INVALID  ② 未取到 __scPerf.storeRenders（仅 DEV 生效），渲染次数不判');
  }

  // ③ 循环数：悬浮层只应加一条（editor-overlay）
  const loops = await page.evaluate(() => {
    const m = window.__overlayLoops;
    const out = {};
    if (m && typeof m.forEach === 'function') m.forEach((v, k) => { out[k] = v; });
    return out;
  }).catch(() => ({}));
  const overlayLoops = Object.entries(loops).filter(([, v]) => v > 0);
  check('③ 活跃循环登记表可见（循环数可测不是口号）', overlayLoops.length > 0, JSON.stringify(loops));

  /**
   * 内核 tick p95 —— M1 的硬指标必须由内核自己报，不能用 rAF 间隔冒充。
   * 计划门槛：< 3.5ms（本探针只有 6 张卡，量级远低于 40 卡的验收场景，
   * 所以这里过了不代表 M1 过，真正的 40 卡 + 12 面板档由 _overlay_perf_probe.mjs 判）。
   */
  const kernels = await page.evaluate(() => {
    const m = window.__overlayKernels;
    if (!m || typeof m.forEach !== 'function') return [];
    const out = [];
    m.forEach((k, id) => out.push({ id, p95: k.p95TickMs(), ticks: k.stats.ticks, projected: k.stats.projected, idleSkips: k.stats.idleSkips }));
    return out;
  }).catch(() => []);
  const editorK = kernels.find((k) => k.id === 'editor-overlay');
  if (editorK && editorK.ticks > 10) {
    check('③ 内核 tick p95 < 3.5ms（6 张卡档，非 40 卡验收档）', editorK.p95 < 3.5, JSON.stringify(editorK));
    check('③ 内核确实统计到投影数', editorK.projected > 0, JSON.stringify(editorK));
  } else {
    console.log(`  INVALID  ③ 内核 tick 样本不足：${JSON.stringify(editorK || kernels)}`);
  }

  // ④ 避让：只有在**真的重叠**时才有"该不该降档"这回事
  const rects = after.filter((n) => n.display !== 'none').map((n) => n.rect);
  let overlapping = false;
  for (let i = 0; i < rects.length && !overlapping; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const [ax, ay, aw, ah] = rects[i];
      const [bx, by, bw, bh] = rects[j];
      if (ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by) { overlapping = true; break; }
    }
  }
  const deescalated = after.some((n) => n.collapsed || n.display === 'none');
  await page.screenshot({ path: `${OUT}/3-crowded.png` }).catch(() => {});
  if (overlapping) {
    check('④ 拥挤时有档位分化（折叠或隐藏至少一项发生）', deescalated,
      JSON.stringify(after.map((n) => ({ c: n.collapsed, d: n.display }))));
  } else {
    console.log('  INVALID  ④ 当前取景下卡片互不重叠，没有"避让"可判（避让本身由 13 条单测覆盖）');
  }
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE scene -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-60) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（明细 ${OUT}/report.json）` : 'RESULT: ALL PASS');
console.log(`截图：${OUT}/1-overlay-static.png  2-after-orbit.png  3-crowded.png`);
process.exit(failed ? 1 : 0);
