import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
const oldBlock = [
  "      if (cfg.pose) {",
  "        camera.position.set(...cfg.pose.position);",
  "        controls.target.set(...cfg.pose.target);",
  "      }",
].join("\n");
const newBlock = [
  "      // 机位优先级：URL/后台 pose > 场景自带 scene.json > 自动取景",
  "      const effPose = cfg.pose ?? scenePose;",
  "      if (effPose) {",
  "        camera.position.set(effPose.position[0], effPose.position[1], effPose.position[2]);",
  "        controls.target.set(effPose.target[0], effPose.target[1], effPose.target[2]);",
  "        camera.lookAt(controls.target);",
  "      }",
  "      if (sceneFov && !cfg.fov) camera.fov = sceneFov;",
].join("\n");
if (!s.includes(oldBlock)) throw new Error("pose block not found");
s = s.replace(oldBlock, newBlock);
writeFileSync(p, s);
console.log("pose application ok");
