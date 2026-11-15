import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
for (const f of ["public/vrlab-assets/euro-living/euro-d25-sh3.spz", "public/vrlab-assets/euro-living/euro-d25-sh0.spz"]) {
  const raw = readFileSync(f);
  const magic = raw.subarray(0, 2).toString("hex");
  if (magic === "4e47") { writeFileSync(f, gzipSync(raw, { level: 6 })); console.log("gzipped", f); }
  else console.log("already gzip", f, magic);
}
