/**
 * 2026-11-10「标签卡页签打通 + 自定义版式」端到端验收
 *  A. 模板库出现「标签卡」页签，且与编辑器组件库读同一份 template-packs(card)
 *  B. 标签卡/展签支持自定义版式（extra.layout）：后台可编辑、预览真吃令牌
 *  C. 落位后令牌写进场景（panel.layout / card.layout），编辑器浮层/贴片与展厅同一渲染器消费
 * 真实页面；临时模板包与临时场景结束后删除。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const API = 'http://127.0.0.1:8000/api/v1';
const WEB = 'http://localhost:5173';
const MODEL = 'fc70d0a8';
const OUT = 'tests/out/spatial';
mkdirSync(OUT, { recursive: true });

let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
let tempSign = null; let tempCard = null; let tempPoster = null; let tempPoster3d = null; let tempScene = null;

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1600); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  // ── A/B 后端：标签卡种子 + 自定义版式 ──
  const cards0 = (await api('/template-packs?kind=card')).body;
  assert('A1 后端提供标签卡清单（≥6 张内置）', (cards0?.total ?? 0) >= 6, `total=${cards0?.total}`);

  const signIn = {
    kind: 'sign', name: '探针-版式展签', desc: '版式测试', assetUrl: '', thumbUrl: '',
    size: { w: 0.62, h: 0.34 }, text: '自定义版式正文', audioMode: 'near', enabled: true, sort: 0,
    variant: 'plate',
    extra: { rows: [{ k: '温度', v: '62.4℃' }, { k: '状态', v: '运行中' }], layout: { accent: '#22d3ee', bg: '#101820', radius: 8, align: 'center', showRows: false, footer: '' } },
  };
  const cardIn = {
    kind: 'card', name: '探针-版式标签卡', desc: '版式测试', assetUrl: '', thumbUrl: '',
    size: { w: 0.26, h: 0.11 }, text: '', audioMode: 'near', enabled: true, sort: 0,
    variant: 'entity',
    extra: { cardKind: 'entity', sizePx: { w: 260, h: 110 }, rows: [{ k: '设备', v: '3# 泵' }, { k: '状态', v: '运行中' }], layout: { accent: '#22d3ee', bg: '#0f1b2d', radius: 14, align: 'left' } },
  };
  const s1 = (await api('/template-packs', { method: 'POST', body: JSON.stringify(signIn) })).body;
  const c1 = (await api('/template-packs', { method: 'POST', body: JSON.stringify(cardIn) })).body;
  tempSign = s1?.id; tempCard = c1?.id;
  assert('B1 展签模板包可新增（含 extra.layout）', !!tempSign && s1?.extra?.layout?.accent === '#22d3ee', JSON.stringify(s1?.extra?.layout));
  assert('B2 标签卡模板包可新增（含 sizePx + layout）', !!tempCard && c1?.extra?.sizePx?.w === 260 && c1?.extra?.layout?.bg === '#0f1b2d');

  // ── A 后台 UI：标签卡页签 + 版式设计器 ──
  await p.goto(`${WEB}/admin/dashboard-templates`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  await p.getByRole('tab', { name: /标签卡/ }).click();
  await p.waitForTimeout(1200);
  const adminCards = await p.locator('.tpl-packs[data-kind="card"] .tpl-card').count();
  assert('A2 模板库出现「标签卡」页签且能列出模板', adminCards >= 7, `cards=${adminCards}`);
  // 列表卡片本身也吃版式（改设计 = 直接替换列表效果）
  const listThemed = await p.evaluate(() => {
    const first = document.querySelector('.tpl-packs[data-kind="card"] .tpl-mini-card');
    if (!first) return null;
    const cs = getComputedStyle(first);
    return { accent: cs.getPropertyValue('--ov-accent').trim(), bg: cs.backgroundColor, radius: cs.borderTopLeftRadius };
  });
  assert('A2b 列表卡片直接体现自定义版式', listThemed?.accent === '#22d3ee' && listThemed?.bg === 'rgb(15, 27, 45)', JSON.stringify(listThemed));
  await p.screenshot({ path: `${OUT}/C1-card-tab.png` });

  // 打开临时标签卡（sort=0 排第一）→ 版式设计器存在，预览吃令牌
  await p.locator('.tpl-packs[data-kind="card"] .tpl-card').first().locator('.tpl-card__acts button').first().click();
  await p.waitForTimeout(900);
  await p.locator('.ant-drawer-content .tpl-drawer__tab', { hasText: '版式' }).click();
  await p.waitForTimeout(300);
  const lay = await p.evaluate(() => {
    const d = document.querySelector('.ant-drawer-content');
    if (!d) return null;
    const mini = d.querySelector('.tpl-mini-card');
    const style = mini ? getComputedStyle(mini) : null;
    return {
      hasEditor: !!d.querySelector('.tpl-layout'),
      accentVar: style?.getPropertyValue('--ov-accent')?.trim() || null,
      bg: style?.backgroundColor || null,
      radius: style?.borderTopLeftRadius || null,
      align: style?.textAlign || null,
    };
  });
  assert('B3 抽屉出现「版式设计」区', !!lay?.hasEditor);
  assert('B4 预览真吃版式令牌（强调色/底色/圆角/对齐）',
    lay?.accentVar === '#22d3ee' && lay?.bg === 'rgb(15, 27, 45)' && lay?.radius === '14px' && lay?.align === 'left',
    JSON.stringify(lay));
  await p.screenshot({ path: `${OUT}/C2-card-layout.png` });

  // 改预设 → 预览立即变化；**取消不保存**
  await p.locator('.ant-drawer-content .tpl-layout .tpl-chip', { hasText: '紧凑' }).click();
  await p.waitForTimeout(400);
  const after = await p.evaluate(() => {
    const mini = document.querySelector('.ant-drawer-content .tpl-mini-card');
    return mini ? getComputedStyle(mini).getPropertyValue('--ov-accent').trim() : null;
  });
  assert('B5 切预设后预览即时换色', after === '#7cc4ff', String(after));
  await p.locator('.ant-drawer-footer button').filter({ hasText: '取' }).first().click();
  await p.waitForTimeout(500);

  // 海报：版式叠字（标题条/页脚）在预览里真生效
  const posterIn = {
    kind: 'poster', name: '探针-版式海报', desc: '版式测试', assetUrl: '', thumbUrl: '',
    size: { w: 2.2, h: 2.8 }, text: '', audioMode: 'near', enabled: true, sort: 0, variant: 'portrait',
    extra: { layout: { accent: '#22d3ee', align: 'center', footer: '摄于 2026', showTitle: true } },
  };
  const po = (await api('/template-packs', { method: 'POST', body: JSON.stringify(posterIn) })).body;
  tempPoster = po?.id ?? null;
  await p.getByRole('tab', { name: /海报/ }).click();
  await p.waitForTimeout(1000);
  await p.locator('.tpl-packs[data-kind="poster"] .tpl-card').first().locator('.tpl-card__acts button').first().click();
  await p.waitForTimeout(900);
  await p.locator('.ant-drawer-content .tpl-drawer__tab', { hasText: '版式' }).click();
  await p.waitForTimeout(300);
  const cap = await p.evaluate(() => {
    const el = document.querySelector('.ant-drawer-content .tpl-poster-cap');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { accent: cs.getPropertyValue('--ov-accent').trim(), align: cs.textAlign, text: el.textContent || '' };
  });
  assert('B7 海报预览出现版式标题条/页脚且吃令牌', !!cap && cap.accent === '#22d3ee' && cap.align === 'center' && /摄于 2026/.test(cap.text), JSON.stringify(cap));
  await p.locator('.ant-drawer-footer button').filter({ hasText: '取' }).first().click();
  await p.waitForTimeout(400);

  // 展签页签：临时展签可用（版式在预览里由 drawSignPanel 消费）
  await p.getByRole('tab', { name: /展签/ }).click();
  await p.waitForTimeout(900);
  const signCards = await p.locator('.tpl-packs[data-kind="sign"] .tpl-card').count();
  assert('B6 展签页签仍正常', signCards > 0, `cards=${signCards}`);

  // ── C 编辑器：组件库标签卡来自后台 + 落位写入版式 ──
  const ml = (await api(`/models?page=1&page_size=500`)).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(MODEL));
  if (!m) throw new Error(`找不到模型 ${MODEL}`);
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  // 海报 3D 验收用的临时模板要在进入编辑器**之前**建好（组件库只在打开时拉一次清单）
  const posterIn3d = {
    kind: 'poster', name: '探针-版式海报3D', desc: '版式', assetUrl: abs(detail.thumbnail_url || detail.thumb_url || ''),
    thumbUrl: '', size: { w: 2.2, h: 2.8 }, text: '', audioMode: 'near', enabled: true, sort: 0, variant: 'portrait',
    extra: { layout: { accent: '#22d3ee', footer: '摄于 2026', showTitle: true } },
  };
  tempPoster3d = (await api('/template-packs', { method: 'POST', body: JSON.stringify(posterIn3d) })).body?.id ?? null;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-卡片版式' }) })).body;
  tempScene = (created.data || created).id;
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-卡片版式', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null,
      data: {},
      room: {
        model: {
          modelId: detail.id, name: detail.display_name || detail.name,
          url: abs(detail.stream_url || detail.model_url), format: String(detail.format || 'ply'), streaming: true,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category, fileSize: detail.file_size,
          modelTransform: detail.metadata_json?.renderConfig?.modelTransform, cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '',
      },
    }),
  });

  const url = `${WEB}/spatial-editor?scene=${tempScene}`;
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
    await p.waitForTimeout(1200);
  }

  // 左栏「组件」→ 标签卡
  await p.locator('.sp-rail__btn', { hasText: '组件' }).click();
  await p.waitForTimeout(400);
  await p.locator('.sp-flyout .sp-tab', { hasText: '标签卡' }).click();
  await p.waitForTimeout(900);
  const libTxt = await p.locator('.sp-flyout .sp-lib__src').innerText();
  const cardBtns = p.locator('.sp-flyout .sp-card');
  const libCount = await cardBtns.count();
  assert('C1 编辑器标签卡清单来自后台模板库', /后台「模板库 → 标签卡」/.test(libTxt), libTxt.slice(0, 60));
  assert('C2 含后台临时标签卡（7 个）', libCount >= 7, `count=${libCount}`);

  // 选临时卡 → 画布中心落位
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  await p.locator('.sp-flyout .sp-card', { hasText: '探针-版式标签卡' }).first().click();
  await p.waitForTimeout(300);
  await p.mouse.click(stage.x + stage.width * 0.45, stage.y + stage.height * 0.55);
  await p.waitForTimeout(1200);
  const themed = await p.evaluate(() => {
    const el = document.querySelector('.ov-card--themed');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { accent: cs.getPropertyValue('--ov-accent').trim(), bg: cs.backgroundColor, radius: cs.borderTopLeftRadius };
  });
  assert('C3 落位后的浮层卡带自定义版式（.ov-card--themed）', !!themed && themed.accent === '#22d3ee', JSON.stringify(themed));
  await p.screenshot({ path: `${OUT}/C3-card-in-scene.png` });

  // 展签落位 → 场景文档 panel.layout 写盘（同一渲染器消费）
  // 注意：落一张卡后左栏会自动切到「标注」页签（选中态跟随），要重新打开「组件」
  await p.locator('.sp-rail__btn', { hasText: '组件' }).click();
  await p.waitForTimeout(500);
  await p.locator('.sp-flyout .sp-tab', { hasText: '展签' }).click();
  await p.waitForTimeout(700);
  await p.locator('.sp-flyout .sp-card', { hasText: '探针-版式展签' }).first().click();
  await p.waitForTimeout(300);
  await p.mouse.click(stage.x + stage.width * 0.35, stage.y + stage.height * 0.6);
  await p.waitForTimeout(1500);

  let savedLayout = null; let savedPanelId = null;
  for (let i = 0; i < 8; i++) {
    await p.waitForTimeout(1000);
    const raw = (await api(`/scenes/${tempScene}`)).body;
    const row = raw?.data ?? raw;
    const panels = row?.panels ?? row?.data?.panels ?? [];
    const hit = Array.isArray(panels) ? panels.find((x) => x?.name === '探针-版式展签' || x?.title === '探针-版式展签') : null;
    savedLayout = hit?.layout ?? null;
    savedPanelId = hit?.id ?? null;
    if (savedLayout) break;
  }
  assert('C4 展签落位把版式写进场景文档', savedLayout?.accent === '#22d3ee' && savedLayout?.showRows === false, JSON.stringify(savedLayout));

  // C5：3D 贴片**纹理本身**吃了版式（不是只有文档字段）——直接读面板贴图表面的像素底色
  const px = savedPanelId ? await p.evaluate((pid) => {
    const mesh = window.__scGizmo?.getPanelObject?.(pid);
    const cv = mesh?.material?.map?.image;
    if (!cv || !cv.getContext) return null;
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(Math.round(cv.width * 0.06), Math.round(cv.height * 0.7), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, savedPanelId) : null;
  assert('C5 3D 展签贴图底色 = 自定义版式底色（真渲染，不是仅落库）',
    !!px && Math.abs(px[0] - 16) <= 12 && Math.abs(px[1] - 24) <= 12 && Math.abs(px[2] - 32) <= 12,
    JSON.stringify(px));

  // C6 海报：3D 贴片真叠标题条/页脚（用模型缩略图当真实图片源）
  if (tempPoster3d) {
    await p.locator('.sp-rail__btn', { hasText: '组件' }).click();
    await p.waitForTimeout(500);
    await p.locator('.sp-flyout .sp-tab', { hasText: '海报' }).click();
    await p.waitForTimeout(700);
    const has = await p.locator('.sp-flyout .sp-card', { hasText: '探针-版式海报3D' }).count();
    if (has) {
      await p.locator('.sp-flyout .sp-card', { hasText: '探针-版式海报3D' }).first().click();
      await p.waitForTimeout(300);
      await p.mouse.click(stage.x + stage.width * 0.55, stage.y + stage.height * 0.6);
      await p.waitForTimeout(1500);
      let pid = null;
      for (let i = 0; i < 8; i++) {
        await p.waitForTimeout(1000);
        const raw = (await api(`/scenes/${tempScene}`)).body;
        const row = raw?.data ?? raw;
        const panels = row?.panels ?? row?.data?.panels ?? [];
        const hit = Array.isArray(panels) ? panels.find((x) => (x?.title || x?.name) === '探针-版式海报3D') : null;
        pid = hit?.id ?? null;
        if (pid) break;
      }
      const ac = pid ? await p.evaluate((id) => {
        const mesh = window.__scGizmo?.getPanelObject?.(id);
        const cv = mesh?.material?.map?.image;
        if (!cv || !cv.getContext) return null;
        const ctx = cv.getContext('2d');
        const d = ctx.getImageData(Math.round(cv.width * 0.5), cv.height - 2, 1, 1).data;
        return [d[0], d[1], d[2]];
      }, pid) : null;
      assert('C6 海报 3D 贴片底部出现版式强调条（真渲染）',
        !!ac && Math.abs(ac[0] - 34) <= 20 && Math.abs(ac[1] - 211) <= 20 && Math.abs(ac[2] - 238) <= 20,
        JSON.stringify(ac));
    } else {
      assert('C6 海报 3D 贴片底部出现版式强调条（真渲染）', false, '组件库未列出临时海报');
    }
  }

  assert('Z1 页面无 JS 异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  fail++; console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  for (const id of [tempSign, tempCard, tempPoster, tempPoster3d]) { if (id) { try { await api(`/template-packs/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } } }
  if (tempScene) { try { await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
