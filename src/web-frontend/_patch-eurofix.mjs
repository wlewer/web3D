import { readFileSync, writeFileSync } from "node:fs";
let p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 代理盒必须双面：房间壳从内部看是"背面"，FrontSide 会被剔除 ⇒ 深度为空 ⇒ 判定失效
s = s.replace("const mat = new THREE.MeshBasicMaterial({ color: 0x000000 });", "const mat = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });");
writeFileSync(p, s);

p = "scripts/verify-vr-lab-euro-occlusion.mjs";
s = readFileSync(p, "utf8");
// 机位：放到房间内部（偏一侧），看向对侧；并强制要求画面有内容
s = s.replace(
  `  // 站在 z 较小一侧、稍微偏 x，看向中心偏后一点
  return [cx * 0.15 + x0 * 0.85, eyeY, z0 + (z1 - z0) * 0.18, cx, eyeY * 0.95, cz + (z1 - z0) * 0.1];`,
  `  // 站在房间内部靠一侧（离墙 20%），看向房间中心偏对侧 —— 保证画面有内容且能看到纵深
  const px = x0 + (x1 - x0) * 0.2;
  const pz = z0 + (z1 - z0) * 0.25;
  return [px, eyeY, pz, cx, eyeY, z0 + (z1 - z0) * 0.8];`
);
s = s.replace(
  "need(auto.splats < off.splats, `参与高斯未下降（${off.splats} → ${auto.splats}）`);",
  "need(auto.splats < off.splats, `参与高斯未下降（${off.splats} → ${auto.splats}）`);\nneed(off.content.std >= 10, `对照画面内容过少（std=${off.content.std.toFixed(1)}）⇒ 机位无效，结论不可信`);"
);
writeFileSync(p, s);
console.log("proxy double-side + interior pose + std guard");
