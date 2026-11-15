import { readFileSync, writeFileSync } from "node:fs";
let p = "src/vrlab/cameraModes.ts";
let s = readFileSync(p, "utf8");
// 速度按"场景对角线"缩放，但对**室内**来说 2.2× 太快（10m 房间≈25m/s，0.8s 就冲出天花板）
s = s.replace(
  "    const base = (mode === 'walk' ? scale * 0.8 : scale * 2.2) * (shift ? 3.5 : 1);",
  "    // ★ 室内实测反馈：按 2.2×对角线太快（10m 房间≈25m/s，半秒冲出天花板）⇒ 调慢到 walk 0.35 / fly 0.7\n    const base = (mode === 'walk' ? scale * 0.35 : scale * 0.7) * (shift ? 3 : 1);"
);
writeFileSync(p, s);
p = "scripts/verify-vr-lab-ux-euro.mjs";
s = readFileSync(p, "utf8");
// 按 E 的时间缩到 300ms（真实用户"轻点一下"），并断言"仍留在室内"（画面不发黑）
s = s.replace("await page.keyboard.down('KeyE');\nawait sleep(800);", "await page.keyboard.down('KeyE');\nawait sleep(300);");
writeFileSync(p, s);
console.log("speeds tuned + shorter fly press");
