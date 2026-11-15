import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-euro-occlusion.mjs";
let s = readFileSync(p, "utf8");

// 1) 默认不再用局部坐标算 pose：改为自动取景后把相机推到室内
s = s.replace(
  "const POSE = process.env.POSE || defaultPose().map((v) => Math.round(v * 1000) / 1000).join(',');",
  "const POSE = process.env.POSE || '';  // 留空 = 自动取景后推进室内（见 run()）"
);
s = s.replace(
  "      `${BASE}/vr-lab?tiles=${encodeURIComponent(MANIFEST)}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&pose=${encodeURIComponent(POSE)}&fov=75&${token}`,",
  "      `${BASE}/vr-lab?tiles=${encodeURIComponent(MANIFEST)}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1${POSE ? `&pose=${encodeURIComponent(POSE)}` : ''}&fov=75&${token}`,"
);
// 2) 无 POSE 时：自动取景 → 把相机推到室内（距离缩到 30%），并确保画面有内容
s = s.replace(
  "    await page.evaluate(() => window.__vrLab.setOrbit(false));\n    await sleep(2500);",
  `    await page.evaluate(() => window.__vrLab.setOrbit(false));
    if (!POSE) {
      // 自动取景 → 记住当前"相机到靶点"的距离 → 推到 30%（≈ 从门外进到室内）
      const d = await page.evaluate(() => {
        const c = window.__vrLab.cameraInfo();
        const t = c.target;
        const p = c.position;
        return Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
      });
      await page.evaluate((dd) => window.__vrLab.setCameraDistance(Math.max(0.5, dd * 0.3)), d);
      await sleep(1500);
    }
    await sleep(2500);`
);
// 3) errs 取自 res
s = s.replace("const errs = [...off.errs, ...auto.errs].filter((e) => !NOISE.test(e));", "const errs = res.errs.filter((e) => !NOISE.test(e));");
writeFileSync(p, s);
console.log("pose/errs patched");
