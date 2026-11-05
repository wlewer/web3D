import { readFileSync, writeFileSync } from "node:fs";
let p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 暴露世界包围盒（测试/门禁需要按世界坐标摆机位；manifest 是局部空间，不能直接用）
s = s.replace(
  "        frameStats: () => (worldBoxRef.current ? bboxScreenStats(camera, worldBoxRef.current) : null),",
  `        /** 场景**世界**包围盒（测试摆机位用；manifest 的 bounds 是局部空间，套过翻转后不能直接用） */
        bounds: () => {
          const b = worldBoxRef.current;
          return b ? { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] } : null;
        },
        frameStats: () => (worldBoxRef.current ? bboxScreenStats(camera, worldBoxRef.current) : null),`
);
writeFileSync(p, s);

p = "scripts/verify-vr-lab-euro-occlusion.mjs";
s = readFileSync(p, "utf8");
// 位姿：用世界包围盒在"房间内部"摆机位
s = s.replace(
`    if (!POSE) {
      // 自动取景 → 记住当前"相机到靶点"的距离 → 推到 30%（≈ 从门外进到室内）
      const d = await page.evaluate(() => {
        const c = window.__vrLab.cameraInfo();
        const t = c.target;
        const p = c.position;
        return Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
      });
      await page.evaluate((dd) => window.__vrLab.setCameraDistance(Math.max(0.5, dd * 0.3)), d);
      await sleep(1500);
    }`,
`    if (!POSE) {
      // ★ 用**世界**包围盒在房间内部摆机位（manifest 的 bounds 是局部空间，套过翻转后不能用）
      await page.evaluate(() => {
        const b = window.__vrLab.bounds();
        if (!b) return;
        const cx = (b.min[0] + b.max[0]) / 2;
        const cy = (b.min[1] + b.max[1]) / 2;
        const cz = (b.min[2] + b.max[2]) / 2;
        const sx = b.max[0] - b.min[0];
        const sy = b.max[1] - b.min[1];
        const sz = b.max[2] - b.min[2];
        // 站位：靠近一侧但留出纵深（0.25 处），眼高 45%，朝对角看
        const px = b.min[0] + sx * 0.25;
        const py = b.min[1] + sy * 0.45;
        const pz = b.min[2] + sz * 0.25;
        window.__vrLab.setPose?.([px, py, pz, b.max[0] - sx * 0.2, py, b.max[2] - sz * 0.2]);
      });
      await sleep(1200);
    }`
);
s = s.replace("const NOISE = /AbortError: signal is aborted", "const NOISE = /Worker terminate|AbortError: signal is aborted");
writeFileSync(p, s);
console.log("bounds api + world pose patched");
