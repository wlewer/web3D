/**
 * 走近商品 → 自动弹提示卡 + 自动讲解（2026-11-13 用户定稿）
 *   N1 用户手势后、镜头靠近商品 → 触发一次（DEV 计数 +1、右侧展开该商品）
 *   N2 讲解真的开始播（speechSynthesis.speaking / 已合成音频）
 *   N3 拉远再走近 → 重新武装，可再触发一次（滞回）
 *   N4 无手势时不触发（浏览器策略）
 * 临时场景：建好 → 发布（展厅只读已发布清单）→ 用完软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const ALIAS = '自动讲解测试机';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 820 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const prox = () => p.evaluate(() => window.__srProx ?? null);
const rightText = () => p.evaluate(() => (document.querySelector('.sr-right')?.textContent ?? '').slice(0, 400));

async function wheel(times, dy) {
  const box = await p.locator('canvas').first().boundingBox();
  if (!box) return;
  // 右侧浮动被 N1 打开后面板会变窄：固定落在画布左侧 35% 处，避免滚轮落到面板上
  await p.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.5);
  for (let i = 0; i < times; i++) { await p.mouse.wheel(0, dy); await p.waitForTimeout(60); }
  await p.waitForTimeout(700);
}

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-走近讲解' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-走近讲解', status: 'draft', panels: [],
      instances: [{
        instanceId: 'inst-prox', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: ALIAS, transform: { position: [0, 0.4, -1.0], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [],
        info: { tagline: '走近就会自动讲解', summary: '这是一台用于自动讲解测试的设备，靠近它右侧会弹出提示卡并开始朗读。', category: '测试' },
        posterImage: null, shotCamera: null,
      }],
      data: { cards: [] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.6, 3.2], target: [0, 1.0, -1.0], fov: 62 }, description: '',
      },
    }),
  });
  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  A('P0 临时场景发布成功（展厅只读已发布清单）', pub.status === 200, `status=${pub.status}`);

  await p.goto(`${WEB}/showroom?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => !!document.querySelector('canvas'));
    if (ok) break; await p.waitForTimeout(1000);
  }
  await p.waitForTimeout(2500);

  // N4：还没有任何手势 → 计数必须仍是 0（哪怕镜头已经在范围内）
  const before = await prox();
  A('N4 无用户手势时不触发（浏览器自动播放策略）', !before || before.hits === 0, JSON.stringify(before));

  console.log('  dist0', JSON.stringify(await p.evaluate(() => window.__srProxD ?? null)));
  // 手势 + 拉近（滚轮向商品推进）
  await p.mouse.click(700, 300);
  await p.waitForTimeout(300);
  await wheel(18, -240);
  await p.waitForTimeout(1200);
  const n1 = await prox();
  const rt1 = await rightText();
  A('N1 走近后自动触发一次（弹卡）', !!n1 && n1.hits >= 1 && n1.key === 'inst-prox', JSON.stringify(n1));
  A('N1b 右侧自动展开该商品提示卡', rt1.includes(ALIAS) || rt1.includes('自动讲解'), rt1.slice(0, 80).replace(/\s+/g, ' '));
  A('N2 讲解真的开始播（有声音通道）', !!n1 && n1.spoke === true, `spoke=${n1?.spoke}`);

  // N3：拉远到滞回半径外，再走近 → 可再触发
  const h1 = n1?.hits ?? 0;
  await wheel(40, 420);
  console.log('  distFar', JSON.stringify(await p.evaluate(() => window.__srProxD ?? null)));
  await p.waitForTimeout(800);
  await wheel(30, -240);
  await p.waitForTimeout(1200);
  console.log('  distIn', JSON.stringify(await p.evaluate(() => window.__srProxD ?? null)));
  const n2 = await prox();
  A('N3 拉远再走近 → 重新武装、可再触发', !!n2 && n2.hits > h1, `hits ${h1} → ${n2?.hits}`);

  // ── N5/N6 触发半径可配：同一"远景机位"下，5m 不触发、25m 触发 ──
  const putScene = async (patchData, cam) => {
    const cur = await api(`/scenes/${scene}`);
    const sd = cur.body?.data ?? cur.body;
    const room = { ...(sd.room ?? {}) };
    if (cam) room.defaultCamera = { position: cam, target: [0, 1, 0], fov: 60 };
    await api(`/scenes/${scene}`, {
      method: 'PUT', body: JSON.stringify({
        name: sd.name, status: sd.status, panels: sd.panels ?? [], instances: sd.instances ?? [],
        data: { ...(sd.data ?? {}), ...patchData }, room,
      }),
    });
    await api(`/scenes/${scene}/publish`, { method: 'POST' });
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(2600);
    await p.mouse.click(700, 300);      // 手势解锁
    await p.waitForTimeout(2500);        // 给 5Hz 判定两轮
  };
  // A：远景 18m + 默认半径 5 → 不触发
  await putScene({ audioGuide: { radiusM: 5 } }, [0, 2.2, 18]);
  const dA = await p.evaluate(() => (window.__srProxD?.[0]?.d ?? 0));
  const nA = await prox();
  A('N5 远景 18m + 半径 5m：不触发', dA > 12 && (!nA || nA.hits === 0), `d=${dA.toFixed(1)}m hits=${nA?.hits ?? 0}`);

  // B：同一远景机位 + radiusM=25 → 触发
  await putScene({ audioGuide: { radiusM: 25 } }, [0, 2.2, 18]);
  const dB = await p.evaluate(() => (window.__srProxD?.[0]?.d ?? 0));
  const rB = await p.evaluate(() => (window.__srProxD?.[0]?.r ?? 0));
  const nB = await prox();
  A('N6 同一远景 + 半径 25m：触发（半径真的生效）',
    rB === 25 && dB > 12 && !!nB && nB.hits >= 1 && nB.key === 'inst-prox',
    `r=${rB} d=${dB.toFixed(1)}m hits=${nB?.hits ?? 0}`);

  await p.screenshot({ path: 'tests/out/spatial/proximity-narration.png' }).catch(() => {});
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 400));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
