import { describe, expect, it } from "vitest";
import { seriesColor, CHART_PALETTE_LIGHT, CHART_PALETTE_DARK } from "@ai4s/shared";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The palette is the single source of truth shared with index.css --series-*
// and runtime/.../openscience.mplstyle. Lock the hexes so those three stay in sync.
describe("chart palette (single source of truth)", () => {
  it("assigns categorical hues in fixed order and wraps only past 8", () => {
    expect(CHART_PALETTE_LIGHT.categorical).toEqual([
      "#2a78d6", "#1baf7a", "#eda100", "#008300", "#4a3aa7", "#e34948", "#e87ba4", "#eb6834",
    ]);
    expect(seriesColor(0, "light")).toBe("#2a78d6");
    expect(seriesColor(0, "dark")).toBe("#3987e5");
    expect(seriesColor(8, "light")).toBe(seriesColor(0, "light")); // never a generated 9th hue
    expect(CHART_PALETTE_DARK.categorical).toHaveLength(8);
  });
});

describe("scientific figure export", () => {
  const skill = resolve(process.cwd(), "../../runtime/skills/kosmox/kx-figure-production");
  const read = (path: string) => readFileSync(resolve(skill, path), "utf8");

  it("shares the desktop series colors with exported Matplotlib figures", () => {
    const style = read("assets/openscience.mplstyle");
    const cycle = style.split(/\r?\n/).find((line) => line.startsWith("axes.prop_cycle:"));
    const colors = Array.from(cycle?.matchAll(/'([\da-f]{6})'/gi) ?? [], ([, hex]) => `#${hex}`);
    expect(colors).toEqual(CHART_PALETTE_LIGHT.categorical);
  });

  it("lets the agent reach the desktop export guidance and the final-size PDF check", () => {
    const entry = read("SKILL.md");
    expect(entry).toContain("references/desktop-export.md");
    expect(read("references/desktop-export.md")).toContain("openscience.mplstyle");
    expect(entry).toContain("references/pdf-geometry.md");
    expect(read("references/pdf-geometry.md")).toContain("scripts/check_figure_pdf.py");
    expect(read("scripts/check_figure_pdf.py")).toContain("--print-width-mm");
  });
});
