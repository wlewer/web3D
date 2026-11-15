/**
 * probe-70d-ab.mjs — A/B 对照：output.ply（原始）vs lod-meta.json（webp 量化 LOD）
 * 同一引擎、同一默认自动相机、同尺寸截图。若 output.ply 清晰而 lod-meta 发软
 * ⇒ webp 量化软化（格式特性）；若一致 ⇒ 用户会话状态问题（播放中/预览窗截图）。
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 1200, height: 740 } });
const load = async (content, shot) => {
  await p.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=' + encodeURIComponent(content) + '&noui=1', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 90; i++) {
    const s = await p.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; }).catch(() => null);
    if (s && s.count > 0 && s.p >= 0.99) break;
    await p.waitForTimeout(1000);
  }
  await p.waitForTimeout(6000);
  writeFileSync('tests/out/real-gpu-patterns/' + shot, await p.screenshot());
  console.log(shot, 'saved');
};
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0/output.ply', 'ab-ply.png');
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0/lod-meta.json', 'ab-lod.png');
await b.close();
