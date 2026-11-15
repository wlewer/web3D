import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-controls.mjs";
let s = readFileSync(p, "utf8");
s = s.replace("const beforeMovePos = afterTouch.position;", "const beforeMove = afterTouch;");
s = s.replace("const moved = dist(beforeMovePos, afterMove.position);", "const moved = dist(beforeMove, afterMove);");
writeFileSync(p, s);
console.log("patched");
