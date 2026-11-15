/**
 * 场景文档只读快照（2026-10-29）：拖拽/撤销类探针跑完后，需要一个**不动任何数据**的
 * 口径核对库里到底还剩什么（实例/标注/面板）。等 SPLAT 全量渐现太慢，这里只等 doc 到手。
 *
 * 用法：node tests/_scene_state_dump.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 90; i += 1) {
  const has = await page.evaluate(() => !!window.__scGizmo?.doc?.());
  if (has) break;
  await page.waitForTimeout(1000);
}
const dump = await page.evaluate(() => {
  const d = window.__scGizmo?.doc?.();
  if (!d) return null;
  // ★ 同一次 evaluate 里同时读 doc 与渲染器句柄：分两次读会被 React 提交窗骗到
  //   （实测 READY 说「实例 3 条标注」、50ms 后的 FRAME 说「0 条」，同一份 doc 不可能）
  const badgeProbe = [];
  for (const it of d.instances ?? []) {
    for (const n of it.notes ?? []) {
      const key = `${it.instanceId}:${n.id}`;
      const o = window.__scGizmo?.getNoteObject3D?.(key);
      badgeProbe.push({ key, hasObj: !!o, name: o?.name ?? null, parent: o?.parent?.type ?? null });
    }
  }
  return {
    sceneId: d.sceneId ?? null,
    updatedAt: d.updatedAt ?? null,
    url: location.href,
    showNotes: window.__scGizmo?.editorPrefs?.()?.showNotes ?? null,
    badgeProbe,
    instances: (d.instances ?? []).map((it) => ({
      id: it.instanceId,
      alias: it.alias ?? null,
      model: it.model?.name ?? it.model?.url?.split('/').pop() ?? null,
      pos: it.transform?.position?.map?.((v) => +v.toFixed(2)) ?? null,
      notes: (it.notes ?? []).map((n) => ({ id: n.id, title: n.title, anchor: n.anchor.map((v) => +v.toFixed(3)) })),
      hotspots: (it.hotspot ? 1 : 0),
    })),
    panels: (d.panels ?? []).map((p) => ({ id: p.id, component: p.component, title: p.title, anchor: p.anchor?.map?.((v) => +v.toFixed(3)) ?? null, instanceId: p.instanceId ?? null })),
    waypoints: (d.cruise?.waypoints ?? []).length,
  };
});
console.log('DUMP', JSON.stringify(dump, null, 1));
// ★ 徽章对象是否真的建出来了（note 探针正是卡在这一步）：最长再等 120s
for (let i = 0; i < 60; i += 1) {
  const second = await page.evaluate(() => {
    const g = window.__scGizmo;
    const d = g?.doc?.();
    const probe = [];
    for (const it of d?.instances ?? []) {
      for (const n of it.notes ?? []) {
        const key = `${it.instanceId}:${n.id}`;
        const o = g?.getNoteObject3D?.(key);
        probe.push({ key, hasObj: !!o, name: o?.name ?? null });
      }
    }
    return { instIds: (d?.instances ?? []).map((x) => x.instanceId), probe, updatedAt: d?.updatedAt ?? null };
  });
  if (second.probe.some((p) => p.hasObj)) { console.log(`BADGE-READY +${i * 2}s`, JSON.stringify(second)); break; }
  if (i === 59) console.log('BADGE-NEVER', JSON.stringify(second));
  await page.waitForTimeout(2000);
}
await browser.close();
