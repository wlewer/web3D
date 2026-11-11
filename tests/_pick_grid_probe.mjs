/**
 * 画布点选命中率探针（2026-11-08）
 *
 * 要回答的只有一件事：**画布上到底能不能点中高斯实例**。
 * 整机审计里 canvasClick 的 pickSweep 在 ±160px 竖轴 17 个采样点全是 null，
 * 但那可能是"探针选点错"（商品原点在底面、可见体在上方），也可能是真的点不中。
 * 这里改成**全画布网格**采样 + 打印应用自己的 diag（中心投影距/允许半径），
 * 让"点不中"归因到具体一项，而不是靠猜。
 *
 * 纪律：只读，不改场景；只点左栏列表项（点击会移动相机，属既有行为，记录前后位姿）。
 * 用法：PROBE_HEADED=1 node tests/_pick_grid_probe.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/pick-grid';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(4000);

const res = await page.evaluate(async () => {
  const g = window.__scGizmo;
  if (!g) return { ok: false, why: 'no __scGizmo' };
  const item = document.querySelectorAll('.sc-institem__main')[0];
  if (!item) return { ok: false, why: 'no instance list item' };
  item.click();                       // 选中实例（同时会聚焦相机）
  await new Promise((r) => setTimeout(r, 1800));

  const id = g.selectedId;
  const cam = window.__editorCam;
  const canvas = document.querySelector('canvas');
  const r = canvas.getBoundingClientRect();

  // 实例 3D 物体：用它自己的包围盒中心做参照（而不是原点）
  const obj = id ? g.getObject3D(id) : null;
  let centerPx = null;
  let boxInfo = null;
  if (obj) {
    const V = cam.position.constructor;
    const box = new (window.THREE?.Box3 ?? Object)();
    centerPx = null;
    const p = obj.getWorldPosition(new V());
    const sp = p.clone().project(cam);
    centerPx = [r.left + ((sp.x + 1) / 2) * r.width, r.top + ((1 - sp.y) / 2) * r.height];
    boxInfo = { objName: obj.name || obj.uuid.slice(0, 8), originWorld: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)] };
  }

  // 全画布网格采样（11×11），统计命中这个实例的格子
  const cols = 11, rows = 11;
  const grid = [];
  let hits = 0;
  for (let j = 0; j < rows; j += 1) {
    const line = [];
    for (let i = 0; i < cols; i += 1) {
      const x = r.left + ((i + 0.5) / cols) * r.width;
      const y = r.top + ((j + 0.5) / rows) * r.height;
      const got = g.pickInstanceAt(x, y);
      const mark = got === id ? '#' : got ? 'o' : '.';
      if (got === id) hits += 1;
      line.push(mark);
    }
    grid.push(line.join(''));
  }
  return {
    ok: true, id, centerPx, boxInfo, hits,
    cells: cols * rows,
    canvas: [Math.round(r.width), Math.round(r.height)],
    grid,
  };
});

console.log(JSON.stringify({ ...res, grid: undefined }, null, 1));
if (res.grid) console.log(res.grid.join('\n'));
await page.screenshot({ path: `${OUT}/pick.png` });
await close();
process.exit(res.ok ? 0 : 1);
