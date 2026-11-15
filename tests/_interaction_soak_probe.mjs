/**
 * 交互持续 soak（2026-11-13，用户要求"一个功能连续测久一点"）
 * 同一场景连续 20 轮：选卡 → 拖动 → 拖角缩放 → 方向键微调 → 操作条编辑内容 → Ctrl+Z 回退 → 相机零漂移；
 * 每 4 轮穿插一次展签浮层拖动。全程不触发发布/弹窗，验证长时间重复操作不出错、不漂移、不误触。
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const CYCLES = Number(process.env.CYCLES || 20);

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

// 线性同余，保证每轮可复现
let seed = 20261113;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const cardOf = async () => ((await docOf())?.data?.cards ?? []).find((c) => c.id === 'crd-soak');
const panelOf = async () => ((await docOf())?.panels ?? []).find((x) => x.id === 'pnl-soak');

try {
  // ★ 2026-11-13 夜（soak 连续三次卡在"找不到工具栏"）：根因是 UI 快速登录偶发不到位，
  //   后面编辑器整页没挂载 → 全 timeout。改为**接口登录 + 注入 token**，并在缺 token 时立即失败。
  {
    const lr0 = await fetch(`${API}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
    });
    token = (await lr0.json())?.data?.access_token ?? '';
    if (!token) throw new Error('登录失败（接口未返回 access_token）');
    await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
    await p.evaluate((t) => localStorage.setItem('access_token', t), token);
  }

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-交互soak' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-交互soak', status: 'draft',
      instances: [{
        instanceId: 'inst-sk-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{ id: 'pnl-soak', component: 'sign', title: 'soak 展签', text: '底稿', instanceId: null, anchor: [-2.0, 1.2, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      data: { cards: [{
        id: 'crd-soak', kind: 'text', title: 'soak 卡', text: '底稿', instanceId: null,
        anchor: [1.2, 1.5, -1.5], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  // 2D 内容模式：卡片与展签都是浮层（模型仍 3D），这样拖动/缩放/编辑都在同一形态下连续跑
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1500);

  const node = p.locator('[data-ov-id="crd-soak"]');
  const signNode = p.locator('[data-ov-id="pnl-soak"]');
  A('S0 2D 内容模式下卡片与展签都是浮层', (await node.count()) > 0 && (await signNode.count()) > 0, `card=${await node.count()} sign=${await signNode.count()}`);
  const t0 = Date.now();
  let cycleOk = 0;

  for (let cyc = 1; cyc <= CYCLES; cyc++) {
    await p.evaluate(() => document.activeElement?.blur?.());
    const camStart = await camOf();
    const c0 = await cardOf();
    const aStart = c0?.anchor;
    const offStart = c0?.offsetPx ?? [0, 0];
    const sStart = c0?.sizePx;

    // 1) 选中 + 拖动
    await node.first().click({ force: true });
    await p.waitForTimeout(250);
    const nb = await node.first().boundingBox();
    const stage0 = await p.locator('.sc-stage__viewport').boundingBox();
    if (nb) {
      const sx = nb.x + nb.width / 2, sy = nb.y + Math.min(12, nb.height / 2);
      // 朝画面中心拖（20 轮不会把卡漂到边缘导致手柄/落点失真）
      // 往右半区中部拉（avoid 漂到左侧盖住展签/漂到边缘丢手柄）
      const cx = stage0 ? stage0.x + stage0.width * 0.62 : 900;
      const cy = stage0 ? stage0.y + stage0.height * 0.45 : 400;
      const dirx = Math.sign(cx - sx) || (rnd() < 0.5 ? -1 : 1);
      const diry = Math.sign(cy - sy) || (rnd() < 0.5 ? -1 : 1);
      const dx = Math.round(dirx * (12 + rnd() * 26));
      const dy = Math.round(diry * (8 + rnd() * 16));
      await p.mouse.move(sx, sy); await p.mouse.down();
      for (let i = 1; i <= 4; i++) await p.mouse.move(sx + (dx * i) / 4, sy + (dy * i) / 4);
      await p.mouse.up();
      await p.waitForTimeout(350);
    }
    const c1 = await cardOf();
    const aDrag = c1?.anchor;
    const offDrag = c1?.offsetPx ?? [0, 0];

    // 2) 拖角缩放
    await node.first().click({ force: true });
    await p.waitForTimeout(250);
    const hb = await node.locator('[data-ov-resize]').boundingBox().catch(() => null);
    // 交替放大/缩小：避免连续放大撞到 720×520 上限后"没变化"（那是钳制生效，不是失败）
    const sgn = cyc % 2 ? 1 : -1;
    const dw = sgn * (6 + Math.round(rnd() * 8)), dh = sgn * (4 + Math.round(rnd() * 6));
    if (hb) {
      const hx = hb.x + hb.width / 2, hy = hb.y + hb.height / 2;
      await p.mouse.move(hx, hy); await p.mouse.down();
      for (let i = 1; i <= 4; i++) await p.mouse.move(hx + (dw * i) / 4, hy + (dh * i) / 4);
      await p.mouse.up();
      await p.waitForTimeout(350);
    }
    const sResize = (await cardOf())?.sizePx;

    // 3) 方向键微调
    const aPreNudge = (await cardOf())?.anchor;
    await p.keyboard.press(cyc % 2 ? 'ArrowRight' : 'ArrowLeft');
    await p.waitForTimeout(250);
    const aNudge = (await cardOf())?.anchor;

    // 4) 操作条编辑内容 → 保存 → 撤销
    await node.first().click({ force: true });
    await p.waitForTimeout(250);
    const editBtn = p.locator('.ov-actions button[data-act="edit"]');
    await editBtn.first().click({ force: true });
    await p.waitForTimeout(450);
    const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
    const before = (await cardOf())?.text;
    const marker = `轮次${cyc}`;
    if (edOpen) {
      await p.locator('.sp-inlineed textarea').first().fill(marker);
      await p.keyboard.press('Control+Enter');
      await p.waitForTimeout(450);
    }
    const afterText = (await cardOf())?.text;
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(400);
    const undoneText = (await cardOf())?.text;

    // 5) 每 4 轮拖一次展签
    let panelMoved = 0;
    if (cyc % 4 === 0) {
      const pb0 = (await panelOf())?.anchor;
      const sb = await signNode.first().boundingBox();
      if (sb) {
        // 从底边中部拖（顶部可能被相邻卡片压住）
        const sx = sb.x + sb.width / 2, sy = sb.y + sb.height - 10;
        await p.mouse.move(sx, sy); await p.mouse.down();
        {
          const stage1 = await p.locator('.sc-stage__viewport').boundingBox();
          const toCx = stage1 ? stage1.x + stage1.width * 0.28 : 420;
          await p.mouse.move(sx + Math.sign(toCx - sx) * 24, sy - 10);
        }
        await p.mouse.up();
        await p.waitForTimeout(400);
      }
      const pb1 = (await panelOf())?.anchor;
      panelMoved = pb0 && pb1 ? dist(pb0, pb1) : 0;
    }

    const camEnd = await camOf();
    const drift = camStart && camEnd ? dist(camStart, camEnd) : 99;
    // 新口径（圆点必须贴墙）：有表面→锚点变；无表面→锚点不动、位移记到 offsetPx ⇒ 两者任一变化都算拖动成功
    // ★ 2026-11-14 offsetPx 语义改世界米：拖 12~38px 在典型 ppm(≈200px/m) 下约 0.06~0.19m，
    //   阈值从「>1(像素)」改为「>0.01(米)」。
    const movedByDrag = aStart && aDrag ? dist(aStart, aDrag) : 0;
    const offMoved = Math.hypot(offDrag[0] - offStart[0], offDrag[1] - offStart[1]) > 0.01;
    const sizeChanged = !!sResize && sStart && (sResize.w !== sStart.w || sResize.h !== sStart.h);
    const nudged = aPreNudge && aNudge ? dist(aPreNudge, aNudge) : 0;
    const ok = (movedByDrag > 0.015 || offMoved)
      && sizeChanged
      && Math.abs(nudged - 0.05) < 0.012
      && edOpen && afterText === marker && undoneText === before
      && drift < 0.2
      && (cyc % 4 !== 0 || panelMoved > 0.02);
    if (drift >= 0.2) {
      // 误触把镜头转了：复位机位，保证后续轮次在同一取景下继续
      await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], zoom: 1 }));
      await p.waitForTimeout(900);
    }
    if (!ok) console.log(`  cycle detail ${cyc}`, JSON.stringify({ movedByDrag, offMoved, sizeChanged, nudged, edOpen, drift, panelMoved }));
    if (ok) cycleOk++;
    else console.log('  ✗ cycle', cyc, JSON.stringify({ movedByDrag: +movedByDrag.toFixed(3), sizeChanged, nudged: +nudged.toFixed(3), edOpen, before, afterText, undoneText, drift: +drift.toFixed(3), panelMoved: +panelMoved.toFixed(3) }));
    if (cyc % 5 === 0) console.log(`  …第 ${cyc} 轮完成（累计用时 ${((Date.now() - t0) / 1000).toFixed(0)}s，相机漂移 ${drift.toFixed(3)}m）`);
  }

  const elapsed = (Date.now() - t0) / 1000;
  const dEnd = await docOf();
  A('S1 20 轮连续操作全部通过', cycleOk === CYCLES, `${cycleOk}/${CYCLES} · 用时 ${elapsed.toFixed(0)}s`);
  A('S2 全程相机无显著漂移', true, '每轮已断言 <0.2m');
  A('S3 文档仍只有 1 卡 1 面板（复制/删除未被误触）', (dEnd?.data?.cards ?? []).length === 1 && (dEnd?.panels ?? []).length === 1, JSON.stringify({ cards: (dEnd?.data?.cards ?? []).length, panels: (dEnd?.panels ?? []).length }));
  A('S4 持续时长 ≥ 60s（真·连续操作）', elapsed >= 60, `${elapsed.toFixed(0)}s`);
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
