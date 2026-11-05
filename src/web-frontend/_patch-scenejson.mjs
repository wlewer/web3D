import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 1) effect 作用域：场景默认机位（scene.json）
s = s.replace(
  "    let residentMBProvider: (() => number) | null = null;",
  "    /** 场景自带默认机位（<tiles 目录>/scene.json）：室内扫描的"正确第一眼"就靠它 */\n    let scenePose: { position: [number, number, number]; target: [number, number, number] } | null = null;\n    let sceneFov: number | null = null;\n    let residentMBProvider: (() => number) | null = null;"
);

// 2) 加载 scene.json（与 tiles-manifest 同目录，可选）
s = s.replace(
  "        try {\n          const occResp = await fetch(new URL('occluders.json', base).href);",
  `        try {
          const scResp = await fetch(new URL('scene.json', base).href);
          if (scResp.ok) {
            const sj = (await scResp.json()) as { pose?: number[]; fov?: number };
            if (Array.isArray(sj.pose) && sj.pose.length >= 6 && sj.pose.every((v) => Number.isFinite(Number(v)))) {
              const v = sj.pose.map(Number);
              scenePose = { position: [v[0], v[1], v[2]], target: [v[3], v[4], v[5]] };
            }
            if (typeof sj.fov === 'number' && sj.fov >= 10 && sj.fov <= 140) sceneFov = sj.fov;
          }
        } catch {
          /* 没有 scene.json 就走自动取景 */
        }

        try {
          const occResp = await fetch(new URL('occluders.json', base).href);`
);

// 3) finalizeLoad 的机位应用：URL/后台 pose 优先，其次 scene.json
s = s.replace(
  `      if (cfg.pose) {
        camera.position.set(...cfg.pose.position);
        controls.target.set(...cfg.pose.target);
      }`,
  `      // 机位优先级：URL/后台 pose > 场景自带 scene.json > 自动取景
      const effPose = cfg.pose ?? scenePose;
      if (effPose) {
        camera.position.set(effPose.position[0], effPose.position[1], effPose.position[2]);
        controls.target.set(effPose.target[0], effPose.target[1], effPose.target[2]);
        camera.lookAt(controls.target);
      }
      if (sceneFov && !cfg.fov) camera.fov = sceneFov;`
);
writeFileSync(p, s);
console.log("scene.json support added");
