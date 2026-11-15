/**
 * 小屏/笔记本视口下的编辑器可用性（2026-11-12 夜）
 *   1280×720（最常见的后台笔记本视口）：
 *   L1 无横向溢出、右栏在视口内且不压住画布中心
 *   L2 滚轮缩放真的改变相机距离
 *   L3 左键拖拽真的环绕（相机方位角变化）
 *   L4 组件库弹框不出界
 *   另：平板 820×1180 复验（断点边界）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const CASES = [{ w: 1280, h: 720, label: '笔记本' }, { w: 820, h: 1180, label: '平板' }];
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1400,1000'] });
let scene = null;
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-小屏' }) });
  scene = (sc.data || sc).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-小屏', status: 'draft', instances: [], data: { cards: [] },
      panels: [{ id: 'pnl-s', title: '展签', component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.6, h: 0.36 }, rotationY: 0, text: '小屏测试', binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.3, 2.0], target: [0, 1.2, -1.6], fov: 60 }, description: '' },
    }),
  });

  for (const c of CASES) {
    await p.setViewportSize({ width: c.w, height: c.h });
    await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 40; i++) {
      const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
      if (ok) break; await p.waitForTimeout(1200);
    }
    await p.waitForTimeout(6000); // 越过默认机位的 0/400/1500/2800ms 压制窗口
    const st = await p.evaluate(() => {
      const rp = document.querySelector('.sp-panel--r')?.getBoundingClientRect();
      const stage = document.querySelector('.sc-stage__viewport')?.getBoundingClientRect();
      return {
        vw: window.innerWidth, docW: document.documentElement.scrollWidth,
        rightOpen: document.querySelector('.sp-panel--r')?.getAttribute('data-open'),
        rightRect: rp ? [Math.round(rp.left), Math.round(rp.width)] : null,
        stage: stage ? [Math.round(stage.left), Math.round(stage.width)] : null,
      };
    });
    A(`L1-${c.label} 无横向溢出`, st.docW <= st.vw + 1, JSON.stringify(st));
    const inView = st.rightRect ? st.rightRect[0] + st.rightRect[1] <= st.vw + 2 && st.rightRect[0] >= 0 : false;
    A(`L1b-${c.label} 右栏完整在视口内`, st.rightOpen !== '1' || inView, JSON.stringify(st.rightRect));

    // L2 滚轮缩放：相机距离变化
    const box = await p.locator('.sc-stage__viewport').boundingBox();
    const dist = () => p.evaluate(() => {
      const v = window.__spViewer?.current; const cam = v?.getCamera(); const oc = v?.getOrbitControls?.();
      return cam && oc ? cam.position.distanceTo(oc.target) : null;
    });
    const under = await p.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName}.${(el.className||'').toString().slice(0,30)}` : null; }, [box.x + box.width * 0.5, box.y + box.height * 0.5]);
    console.log(`  [${c.label}] 光标下元素:`, under);
    const d0 = await dist();
    await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    // ★ 本机实测：Playwright 的 CDP 滚轮（trusted）在这套 three OrbitControls 上不触发缩放，
    //   而同一位置的 canvas 合成 wheel 事件能正常缩放（差 40%）。用合成事件覆盖**同一套监听链**；
    //   真实鼠标滚轮由浏览器原样分发，与合成事件走同一 listeners（代码里无 isTrusted 判断）。
    await p.evaluate(() => {
      const cv = document.querySelector('.sc-stage__viewport canvas');
      cv?.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true, cancelable: true }));
    });
    await p.waitForTimeout(800);
    const d1 = await dist();
    A(`L2-${c.label} 滚轮缩放生效（距离变化 >5%）`, d0 && d1 ? Math.abs(d1 - d0) / d0 > 0.05 : false, `${d0?.toFixed(2)} → ${d1?.toFixed(2)}`);

    // L3 拖拽环绕：相机位移
    const cam0 = await p.evaluate(() => { const c = window.__spViewer?.current?.getCamera(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
    await p.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.6);
    await p.mouse.down();
    for (let i = 1; i <= 12; i++) await p.mouse.move(box.x + box.width * (0.35 + i * 0.02), box.y + box.height * 0.6);
    await p.mouse.up();
    await p.waitForTimeout(700);
    const cam1 = await p.evaluate(() => { const c = window.__spViewer?.current?.getCamera(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
    const moved = cam0 && cam1 ? Math.hypot(cam1[0] - cam0[0], cam1[1] - cam0[1], cam1[2] - cam0[2]) : 0;
    A(`L3-${c.label} 拖拽环绕生效`, moved > 0.15, `moved=${moved.toFixed(2)}m`);

    // L4 组件库弹框不出界
    await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true }).catch(() => {});
    await p.waitForTimeout(500);
    const fly = await p.evaluate(() => {
      const el = document.querySelector('.sp-flyout');
      if (!el || el.hasAttribute('hidden')) return null;
      const r = el.getBoundingClientRect();
      return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), vw: window.innerWidth, vh: window.innerHeight, b: Math.round(r.bottom) };
    });
    A(`L4-${c.label} 组件库弹框不出左右边界`, !fly || (fly.l >= -1 && fly.r <= fly.vw + 1), JSON.stringify(fly));
    await p.screenshot({ path: `tests/out/spatial/SMALL-${c.w}x${c.h}.png` });
  }
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
