/**
 * 混合交互 soak（2026-11-13）：卡片 + 面板，复制/编辑/拖动/删除/撤销 连续 18 轮
 * 每轮：选中卡A → 复制 → 编辑副本正文 → 拖副本 → 删除副本 → 撤销恢复 → 再删除（保持基线）
 * 每 3 轮：复制展签 → 拖副本 → 删除 → 撤销恢复 → 再删除
 * 断言：每轮文档数回到基线、相机漂移 <0.2m、DOM 浮层节点数稳定、JS 堆增长受控、无脚本异常。
 * 全程不发布、不弹系统框（只有功能自身的就地编辑浮层）。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const CYCLES = Number(process.env.CYCLES || 18);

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
const counts = async () => {
  const d = await docOf();
  return { cards: (d?.data?.cards ?? []).length, panels: (d?.panels ?? []).length };
};
const domNodes = () => p.evaluate(() => document.querySelectorAll('*').length);
const heapMB = () => p.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1));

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-混合soak' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-混合soak', status: 'draft',
      instances: [{
        instanceId: 'inst-mx-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{ id: 'pnl-mx', component: 'sign', title: '混合展签', text: '底稿', instanceId: null, anchor: [-1.9, 1.2, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      data: { cards: [{
        id: 'crd-mx', kind: 'text', title: '混合卡', text: '底稿', instanceId: null,
        anchor: [1.0, 1.5, -1.5], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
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
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1500);

  const node = p.locator('[data-ov-id="crd-mx"]');
  const signNode = p.locator('[data-ov-id="pnl-mx"]');
  const base = { cards: 1, panels: 1 };
  A('M0 基线：1 卡 1 面板都在浮层', (await node.count()) === 1 && (await signNode.count()) === 1, JSON.stringify(await counts()));

  // ★ 2026-11-13：默认机位压制补丁跑 0/400/1500/2800ms；第 1 轮撞上会被算成"相机漂移"。
  //   先越过补丁窗口并复位数（只影响探针起点，不改产品行为）。
  await p.waitForTimeout(3600);
  await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [0, 1.5, 3.2], target: [0, 1, -1], zoom: 1 }));
  await p.waitForTimeout(300);
  const t0 = Date.now();
  // ★ 2026-11-13：soak 只验证"连点逻辑不出错"；操作条可能被副本节点压住/挤出视口，
  //   直接在 DOM 上触发 click（可点性由 `_card_actions_probe` C1/C2 单独保证）。
  const domPress = (sel) => p.evaluate((q) => {
    const el = document.querySelector(q);
    if (!el) return false;
    for (const t of ['pointerdown', 'pointerup']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 }));
    el.click();
    return true;
  }, sel);
  const domClickAct = (act) => p.evaluate((a) => {
    const btn = document.querySelector(`.ov-actions button[data-act="${a}"]`);
    if (!btn) return false;
    btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    btn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    btn.click();
    return true;
  }, act);
  const resetCam = () => p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [0, 1.5, 3.2], target: [0, 1, -1], zoom: 1 }));
  const nodes0 = await domNodes();
  const heap0 = await heapMB();
  let cycOk = 0;

  for (let cyc = 1; cyc <= CYCLES; cyc++) {
    await resetCam();                 // 每轮回到同一取景，避免副本把操作条挤出视口
    // ★ 复位是平滑过渡：等相机**停稳**再读基线，否则"复位还在飞"会被算成相机漂移
    {
      let prev = null, st = 0;
      const tWa = Date.now();
      while (Date.now() - tWa < 2500) {
        const c = await camOf();
        if (prev && c && dist(prev, c) < 0.01) { if (++st >= 3) break; } else st = 0;
        prev = c;
        await p.waitForTimeout(100);
      }
    }
    const camStart = await camOf();
    await p.evaluate(() => document.activeElement?.blur?.());
    let ok = true;

    // 1) 拖原卡（朝画面中部）
    await domPress('[data-ov-id="crd-mx"]');
    await p.waitForTimeout(280);
    const nb = await node.first().boundingBox();
    if (nb) {
      const sx = nb.x + nb.width / 2, sy = nb.y + Math.min(12, nb.height / 2);
      await p.mouse.move(sx, sy); await p.mouse.down();
      for (let i = 1; i <= 4; i++) await p.mouse.move(sx + (cyc % 2 ? -6 : 6) * i, sy + 3 * i);
      await p.mouse.up();
      await p.waitForTimeout(300);
    }

    // 2) 复制（副本自动选中）→ 编辑副本（直接点操作条，不点重叠的节点）
    await domClickAct('copy');
    await p.waitForTimeout(500);
    const afterCopy = await counts();
    const copySel = await p.evaluate(() => window.__spSel || null);
    const copyId = copySel?.cardId && copySel.cardId !== 'crd-mx' ? copySel.cardId : null;
    if (afterCopy.cards !== base.cards + 1) { ok = false; console.log('  ✗ copy', cyc, afterCopy); }

    let edited = false;
    if (copyId) {
      // ★ 复制件与原件相距 0.3m，操作条可能被新节点压住（float 层 z-order）——
      //   "可点性"由 `_card_actions_probe` C1/C2 保证；这里只验证"连点不出错"，故 force 点击。
      await domClickAct('edit');
      await p.waitForTimeout(450);
      const open = (await p.locator('.sp-inlineed').count()) > 0;
      if (open) {
        await p.locator('.sp-inlineed textarea').first().fill(`副本${cyc}`);
        await p.keyboard.press('Control+Enter');
        await p.waitForTimeout(400);
      }
      const txt = await p.evaluate((id) => (window.__scGizmo?.doc?.()?.data?.cards ?? []).find((c) => c.id === id)?.text, copyId);
      edited = open && txt === `副本${cyc}`;
      if (!edited) { ok = false; console.log('  ✗ edit', cyc, { open, txt }); }
    }

    // 3) 删除副本 → 撤销恢复 → 重做删除（不依赖点击重叠节点）
    // 同上：副本与原件相距 0.3m，操作条可能被新节点压住（可点性由 `_card_actions_probe` C1/C2 保证）
    await domClickAct('delete');
    await p.waitForTimeout(400);
    const afterDel = await counts();
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(400);
    const afterUndo = await counts();
    await p.keyboard.press('Control+Shift+z');
    await p.waitForTimeout(400);
    const afterRedo = await counts();
    if (afterDel.cards !== base.cards || afterUndo.cards !== base.cards + 1 || afterRedo.cards !== base.cards) {
      ok = false; console.log('  ✗ del/undo/redo', cyc, { afterDel, afterUndo, afterRedo });
    }

    // 4) 每 3 轮：面板同样一套（拖 → 复制 → 删除 → 撤销 → 重做）
    if (cyc % 3 === 0) {
      await domPress('[data-ov-id="pnl-mx"]');
      await p.waitForTimeout(280);
      const pb = await signNode.first().boundingBox();
      if (pb) {
        const sx = pb.x + pb.width / 2, sy = pb.y + Math.min(12, pb.height / 2);
        await p.mouse.move(sx, sy); await p.mouse.down();
        await p.mouse.move(sx + 20, sy + 8);
        await p.mouse.up();
        await p.waitForTimeout(300);
      }
      // 面板条可能位于节点上方、被相邻浮层压住 —— 用 DOM click 触发（只测"动作是否执行"，不测可见性）
      await p.evaluate(() => (document.querySelector('.ov-actions button[data-act="copy"]') )?.click?.());
      await p.waitForTimeout(500);
      const pc = await counts();
      if (pc.panels !== base.panels + 1) { ok = false; console.log('  ✗ panel copy', cyc, pc); }
      await p.evaluate(() => (document.querySelector('.ov-actions button[data-act="delete"]') )?.click?.());
      await p.waitForTimeout(400);
      const pd = await counts();
      await p.keyboard.press('Control+z');
      await p.waitForTimeout(400);
      const pu = await counts();
      await p.keyboard.press('Control+Shift+z');
      await p.waitForTimeout(400);
      const pr = await counts();
      if (pd.panels !== base.panels || pu.panels !== base.panels + 1 || pr.panels !== base.panels) {
        ok = false; console.log('  ✗ panel del/undo/redo', cyc, { pd, pu, pr });
      }
    }

    const camEnd = await camOf();
    const drift = camStart && camEnd ? dist(camStart, camEnd) : 99;
    const now = await counts();
    if (now.cards !== base.cards || now.panels !== base.panels) { ok = false; console.log('  ✗ baseline', cyc, now); }
    if (drift > 0.2) { ok = false; console.log('  ✗ camera', cyc, +drift.toFixed(3)); }
    if (ok) cycOk++;
    if (cyc % 6 === 0) console.log(`  …第 ${cyc} 轮（${((Date.now() - t0) / 1000).toFixed(0)}s，DOM ${await domNodes()}，堆 ${await heapMB()}MB）`);
  }

  const elapsed = (Date.now() - t0) / 1000;
  const nodes1 = await domNodes();
  const heap1 = await heapMB();
  const end = await counts();
  A('M1 18 轮混合操作全部通过', cycOk === CYCLES, `${cycOk}/${CYCLES} · 用时 ${elapsed.toFixed(0)}s`);
  A('M2 文档始终回到基线（1 卡 1 面板）', end.cards === base.cards && end.panels === base.panels, JSON.stringify(end));
  A('M3 DOM 节点数稳定（±60）', nodes0 > 0 && Math.abs(nodes1 - nodes0) <= 60, `before=${nodes0} after=${nodes1}`);
  A('M4 JS 堆增长受控（<80MB，Chrome 才可读）', heap0 < 0 || heap1 < 0 || heap1 - heap0 < 80, `before=${heap0}MB after=${heap1}MB`);
  A('M5 持续时长 ≥ 60s', elapsed >= 60, `${elapsed.toFixed(0)}s`);
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
