import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
for (const f of ["public/vrlab-assets/euro-living/chunk0-from-sog.spz", "public/vrlab-assets/euro-living/chunk0-from-sog-sh0.spz"]) {
  const raw = readFileSync(f);
  if (raw.subarray(0, 2).toString("hex") === "4e47") { writeFileSync(f, gzipSync(raw, { level: 6 })); console.log("gzipped", f); }
}
