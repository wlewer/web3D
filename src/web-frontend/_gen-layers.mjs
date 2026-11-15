import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
// 二层对照场景：把 butterfly16 的每块复制成"前层 + 后层"，后层正被前层挡住
const mf = JSON.parse(readFileSync(resolve("public/vrlab-tiles/butterfly16/tiles-manifest.json"), "utf8"));
const tiles = [];
for (const [i, t] of mf.tiles.entries()) {
  tiles.push({ url: `/vrlab-tiles/butterfly16/${t.url}`, count: t.count, bbox: t.bbox, offset: [0, 0, 0], layer: "front" });
  tiles.push({ url: `/vrlab-tiles/butterfly16/${t.url}`, count: t.count, bbox: t.bbox, offset: [0, 0, -4], layer: "back" });
}
const min = mf.bounds.min, max = mf.bounds.max;
const out = {
  version: 1, name: "layers2", synthetic: true,
  sourceManifest: "/vrlab-tiles/butterfly16/tiles-manifest.json",
  total: (mf.total ?? 0) * 2, tiles,
  bounds: { min: [min[0], min[1], min[2] - 4], max: [max[0], max[1], max[2]] },
  note: "二层对照：后层被前层完全遮挡，用于验证遮挡剔除",
  createdAt: new Date().toISOString(),
};
const dir = resolve("public/vrlab-tiles/layers2");
mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "tiles-manifest.json"), JSON.stringify(out, null, 2));
console.log("ok", tiles.length, "tiles");
