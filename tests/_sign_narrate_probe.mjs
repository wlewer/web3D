/**
 * 展签「默认开启解读播放」端到端探针
 *   ① 模板开关：展签模板编辑器出现「默认开启解读播放」，缺省=开；关闭后落位不带自动讲解
 *   ② 落位：开启的模板 → 面板 autoRead=true（文档落库）
 *   ③ 发布清单：纯文本展签进 manifest（旧规则会整条丢掉），且带 autoRead
 *   ④ 语音：warm 端点不 500（提示级）
 *   ⑤ 视频模板：本地+链接的「来源列表」（UI 两行 + 主用 + 汇总标签）
 * ★ 全程用临时场景/临时模板包，结束全部删除；不碰用户数据。
 */
import { chromium } from 'playwright';
const SRC = process.env.SCENE || '8e41e270-9552-4304-899f-11aeb2f752ec';
const API = 'http://127.0.0.1:8000/api/v1';
let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const text = await r.text();
  try { return { status: r.status, body: text ? JSON.parse(text) : null }; } catch { return { status: r.status, body: text }; }
};
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
let tempScene = null; let packOn = null; let packOff = null; let packVideo = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  // ── 临时模板包：展签开/关、视频两来源 ──
  const base = { kind: 'sign', desc: '探针', assetUrl: '', thumbUrl: '', size: { w: 0.6, h: 0.36 }, text: '设备型号 YRS-2500，额定功率 450 千瓦', audioMode: 'near', enabled: true, sort: 9000, variant: 'plate' };
  packOn = (await api('/template-packs', { method: 'POST', body: JSON.stringify({ ...base, name: '探针-展签-开讲解', extra: { rows: [{ k: '型号', v: 'YRS-2500' }], autoNarrate: true } }) })).body;
  packOff = (await api('/template-packs', { method: 'POST', body: JSON.stringify({ ...base, name: '探针-展签-关讲解', extra: { rows: [{ k: '型号', v: 'X' }], autoNarrate: false } }) })).body;
  packVideo = (await api('/template-packs', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'video', name: '探针-视频-双来源', desc: '探针', assetUrl: '/app/scene-notes/local-probe.mp4', thumbUrl: '',
      size: { w: 3.2, h: 1.8 }, text: '', audioMode: 'muted', enabled: true, sort: 9001, variant: 'vod',
      extra: { sources: [{ type: 'local', url: '/app/scene-notes/local-probe.mp4' }, { type: 'link', url: 'https://example.com/probe.mp4' }] },
    }),
  })).body;
  assert('临时模板包创建（展签开/关 + 视频双来源）', !!(packOn?.id && packOff?.id && packVideo?.id));

  const listVideo = (await api('/template-packs?kind=video')).body?.data ?? [];
  const v = listVideo.find((x) => x.id === packVideo.id);
  assert('视频模板：来源列表落库（本地+链接）', Array.isArray(v?.extra?.sources) && v.extra.sources.length === 2 && v.extra.sources[1].type === 'link');
  assert('视频模板：主用来源同步到 assetUrl', v?.assetUrl === v?.extra?.sources?.[0]?.url, v?.assetUrl);

  // ── 临时场景（复制底模） ──
  const src = (await api(`/scenes/${SRC}`)).body.data;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-展签讲解' }) })).body;
  tempScene = (created.data || created).id;
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({ name: '探针-展签讲解', status: 'draft', room: src.room, instances: [], cruise: null, panels: [], coverUrl: null, panelCullM: null, data: {} }),
  });

  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v2 = window.__spViewer?.current; const s = v2?.getStats?.(); return !!(v2 && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(2000);

  const dropSign = async (name) => {
    await p.getByRole('tab', { name: /展签/ }).first().click();
    await p.waitForTimeout(500);
    const item = p.locator('.sp-lib__grid .sp-card', { hasText: name }).first();
    if (!(await item.count())) return false;
    await item.click();
    await p.waitForTimeout(300);
    const vp = await p.locator('.sp-viewport').boundingBox();
    await p.mouse.click(vp.x + vp.width * 0.58, vp.y + vp.height * 0.52);
    await p.waitForTimeout(1800);
    return true;
  };

  const readPanels = async () => ((await api(`/scenes/${tempScene}`)).body?.data?.panels) ?? [];
  const waitSaved = async (pred, ms = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const ps = await readPanels();
      if (pred(ps)) return ps;
      await p.waitForTimeout(1200);
    }
    return await readPanels();
  };

  // ① 模板「开」→ 落位 autoRead=true
  assert('组件库列出临时展签模板（开讲解）', await dropSign('探针-展签-开讲解'));
  let panels = await waitSaved((ps) => ps.length >= 1);
  const sign = panels.find((x) => x.component === 'sign');
  assert('展签模板落位成功', !!sign, sign ? 'text=' + String(sign.text || '').slice(0, 24) : '无');
  assert('落位后面板 autoRead=true', sign?.autoRead === true, JSON.stringify(sign?.autoRead));

  // ③ 清单：纯文本展签必须进 manifest
  const mf = (await api(`/scenes/${tempScene}/manifest`)).body;
  const mp = (mf?.data?.panels ?? []).find((x) => x.component === 'sign');
  assert('纯文本展签进入发布清单（旧规则会丢）', !!mp, mp ? 'title=' + mp.title : '缺失');
  assert('清单透出 autoRead', mp?.autoRead === true);

  // ④ warm 端点不阻断
  const warm = await api(`/scenes/${tempScene}/audio-guide/warm`, { method: 'POST' });
  assert('语音预热端点不报 5xx（合成失败也不阻断）', warm.status < 500, `HTTP ${warm.status}`);

  // ①b 模板「关」→ 落位不带 autoRead（先删掉上一块，避免定位混）
  await api(`/scenes/${tempScene}`, { method: 'PUT', body: JSON.stringify({ name: '探针-展签讲解', status: 'draft', room: src.room, instances: [], cruise: null, panels: [], coverUrl: null, panelCullM: null, data: {} }) });
  await p.reload({ waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v2 = window.__spViewer?.current; const s = v2?.getStats?.(); return !!(v2 && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(1500);
  assert('组件库列出临时展签模板（关讲解）', await dropSign('探针-展签-关讲解'));
  panels = await waitSaved((ps) => ps.length >= 1);
  const signOff = panels.find((x) => x.component === 'sign');
  assert('关闭讲解的模板落位后不带 autoRead', !!signOff && signOff.autoRead !== true, JSON.stringify(signOff?.autoRead));

  // ⑤ 模板库 UI：展签开关 + 视频来源列表
  await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  await p.getByRole('tab', { name: /展签/ }).first().click();
  await p.waitForTimeout(1200);
  const signCard = p.locator('.tpl-card', { hasText: '探针-展签-开讲解' }).first();
  await signCard.locator('.tpl-card__acts button').first().click(); // 编辑
  await p.waitForTimeout(900);
  const switchLabel = await p.getByText('默认开启解读播放').count();
  const switchOn = await p.locator('.ant-drawer-content .ant-switch-checked').count();
  assert('展签模板编辑器出现「默认开启解读播放」', switchLabel > 0);
  assert('开启态模板 → 开关为开', switchOn > 0, `checked switches=${switchOn}`);
  await p.screenshot({ path: 'tests/out/spatial/Z1-sign-autonarrate.png' });
  await p.getByRole('button', { name: '取 消' }).or(p.getByRole('button', { name: '取消' })).first().click().catch(() => {});
  await p.waitForTimeout(600);

  await p.getByRole('tab', { name: /视频/ }).first().click();
  await p.waitForTimeout(1200);
  const videoCard = p.locator('.tpl-card', { hasText: '探针-视频-双来源' }).first();
  await videoCard.locator('.tpl-card__acts button').first().click();
  await p.waitForTimeout(900);
  const rows = await p.locator('.ant-drawer-content input[placeholder*="scene-notes"], .ant-drawer-content input[placeholder*="intro.mp4"]').count();
  const tagLocal = await p.locator('.tpl-card', { hasText: '探针-视频-双来源' }).getByText(/本地\s*1/).count();
  assert('视频模板编辑器：来源列表两行（本地+链接）', rows >= 2, `inputs=${rows}`);
  assert('视频模板汇总标签显示「本地 1」', tagLocal > 0, `tags=${tagLocal}`);
  await p.screenshot({ path: 'tests/out/spatial/Z2-video-source-list.png' });
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  for (const pk of [packOn, packOff, packVideo]) { try { if (pk?.id) await api(`/template-packs/${pk.id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  console.log('cleanup done');
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
