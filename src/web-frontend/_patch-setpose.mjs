import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace(
  "        /** 把相机沿当前视线推到距模型中心 m 米（变焦演示 / 测试用） */",
  `        /** 直接指定机位（世界坐标）：[px,py,pz, tx,ty,tz]；测试与"最佳机位"预设用 */
        setPose: (v: number[]) => {
          if (!Array.isArray(v) || v.length < 6 || v.some((x) => !Number.isFinite(x))) return false;
          camera.position.set(v[0], v[1], v[2]);
          controls.target.set(v[3], v[4], v[5]);
          camera.lookAt(controls.target);
          controls.update();
          return true;
        },
        /** 把相机沿当前视线推到距模型中心 m 米（变焦演示 / 测试用） */`
);
writeFileSync(p, s);
console.log("setPose added");
