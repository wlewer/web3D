import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-controls.mjs";
let s = readFileSync(p, "utf8");
s = s.replace(
`const cam = () => page.evaluate(() => window.__vrLab.cameraInfo());
const dist = (a, b) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]);`,
`// ★ cameraInfo 依赖"当前实例"的 worldBox；dev 重挂/hot reload 期间可能返回 null ⇒ 重试取稳
const cam = async () => {
  for (let i = 0; i < 15; i += 1) {
    const c = await page.evaluate(() => window.__vrLab?.cameraInfo?.() ?? null);
    if (c && Array.isArray(c.position)) return c;
    await sleep(200);
  }
  throw new Error('cameraInfo() 连续 15 次为空（页面实例可能已重挂）');
};
const dist = (a, b) => {
  if (!a?.position || !b?.position) return NaN;
  return Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]);
};`
);
writeFileSync(p, s);
console.log("patched");
