import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
const f = "public/vrlab-assets/euro-living/euro-d50.spz";
const raw = readFileSync(f);
if (raw.subarray(0,2).toString("hex") === "4e47") { writeFileSync(f, gzipSync(raw, { level: 6 })); console.log("gzipped"); } else console.log("already gzip");
