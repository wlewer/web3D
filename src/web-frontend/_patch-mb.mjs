import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-membudget.mjs";
let s = readFileSync(p, "utf8");
const oldLine = s.split("\n").find((l) => l.includes("uncapped.stream.mb > 12"));
const newLines = [
  "// control group only bounded by visibility/concurrency/duration; just needs to be clearly above the capped run",
  "need(uncapped.stream.mb > capped.stream.mb * 1.3, `control did not exceed capped (${uncapped.stream.mb} vs ${capped.stream.mb} MB)`);",
  "need(uncapped.stream.loaded > capped.stream.loaded, `control blocks not more than capped (${uncapped.stream.loaded} vs ${capped.stream.loaded})`);",
].join("\n");
s = s.replace(oldLine, newLines);
writeFileSync(p, s);
console.log("patched");
