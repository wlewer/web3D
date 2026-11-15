import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/deviceBudget.ts";
let s = readFileSync(p, "utf8");
s = s.replace(
  "    tiers: q.has('tiers') ? sList('tiers_urls') : sList('tiers'),",
  "    tiers: q.get('tiers')\n      ? (q.get('tiers') as string).split(',').map((x) => x.trim()).filter(Boolean)\n      : sList('tiers'),"
);
writeFileSync(p, s);
console.log("fixed");
