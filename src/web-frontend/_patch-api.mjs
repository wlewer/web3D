import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 1) 状态文案：「固定机位」→「初始机位（可拖动）」
s = s.replace("${cfg.pose ? ' · 固定机位' : ''}", "${cfg.pose ? ' · 初始机位（可拖动）' : ''}");

// 2) api：暴露 pressCamera 给 HUD 方向键
s = s.replace(
`        setCameraMode: (m: CameraMode) => { cameraModes.setMode(m); setCamMode(m); return cameraModes.mode; },`,
`        setCameraMode: (m: CameraMode) => { cameraModes.setMode(m); setCamMode(m); return cameraModes.mode; },
        /** HUD 方向键：触摸设备没有键盘也能走（walk/fly 生效） */
        pressCamera: (action: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => {
          cameraModes.press(action, on);
          return cameraModes.keys();
        },`
);
writeFileSync(p, s);
console.log("api patched");
