import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/__tests__/governor.test.ts";
let s = readFileSync(p, "utf8");
if (!s.includes("tileLevelCap")) {
  const block = [
    "describe('Governor ladder: must cut gaussians first (not resolution)', () => {",
    "  it('monotonic: cap and resident budget never increase as we degrade', () => {",
    "    for (let i = 1; i < GOV_LEVELS.length; i += 1) {",
    "      expect(GOV_LEVELS[i].tileLevelCap).toBeLessThanOrEqual(GOV_LEVELS[i - 1].tileLevelCap);",
    "      expect(GOV_LEVELS[i].residentScale).toBeLessThanOrEqual(GOV_LEVELS[i - 1].residentScale);",
    "      expect(GOV_LEVELS[i].sortMs).toBeGreaterThanOrEqual(GOV_LEVELS[i - 1].sortMs);",
    "    }",
    "  });",
    "",
    "  it('L0 degrades nothing (otherwise full-quality is a lie)', () => {",
    "    const l0 = GOV_LEVELS[0];",
    "    expect(l0.tileLevelCap).toBe(100);",
    "    expect(l0.residentScale).toBe(1);",
    "    expect(l0.sortMs).toBe(0);",
    "    expect(l0.pixelRatioScale).toBe(1);",
    "  });",
    "",
    "  it('heaviest level really cuts gaussians (cap <= 50, resident < 1)', () => {",
    "    const last = GOV_LEVELS[GOV_LEVELS.length - 1];",
    "    expect(last.tileLevelCap).toBeLessThanOrEqual(50);",
    "    expect(last.residentScale).toBeLessThan(1);",
    "  });",
    "});",
    "",
  ].join("\n");
  s = block + s;
  writeFileSync(p, s);
  console.log("test block added");
} else {
  console.log("already present");
}
