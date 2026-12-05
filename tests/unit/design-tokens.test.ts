import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Tokens = {
  brand: Record<string, string>;
  light: Record<string, string>;
  dark: Record<string, string>;
  sidebar: Record<string, string>;
  composites: Record<string, string[] | string>;
  contrastRequirements: Array<{ fg: string; bg: string; min: number }>;
};

const tokens = JSON.parse(readFileSync(path.join(process.cwd(), "assets", "design", "semantic-tokens.json"), "utf8")) as Tokens;
const baseline = JSON.parse(readFileSync(path.join(process.cwd(), "assets", "design", "tokens.json"), "utf8")) as { colors: Record<string, string> };
const css = readFileSync(path.join(process.cwd(), "src", "app", "globals.css"), "utf8").toLowerCase();

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Komposisi alpha (source-over) lapisan rgba di atas warna hex → hex efektif. */
export function composite(baseHex: string, ...layers: string[]): string {
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(baseHex.slice(i, i + 2), 16)) as [number, number, number];
  for (const layer of layers) {
    const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(layer.replace(/\s+/g, ""));
    if (!m) throw new Error(`Lapisan tidak valid: ${layer}`);
    const a = Number(m[4]);
    r = Math.round(Number(m[1]) * a + r * (1 - a));
    g = Math.round(Number(m[2]) * a + g * (1 - a));
    b = Math.round(Number(m[3]) * a + b * (1 - a));
  }
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
function resolve(ref: string): string {
  const [group, key] = ref.split(".") as [string, string];
  if (group === "composite") {
    const spec = tokens.composites[key];
    if (!Array.isArray(spec)) throw new Error(`Komposit tidak ditemukan: ${ref}`);
    const [base, ...layers] = spec as [string, ...string[]];
    return composite(resolve(base), ...layers);
  }
  const v = (tokens[group as keyof Tokens] as Record<string, string>)[key];
  if (!v) throw new Error(`Token tidak ditemukan: ${ref}`);
  return v;
}

describe("design tokens Executive Futuristic (Navy & Gold)", () => {
  it("warna brand sesuai arahan PO (M1.1 §7) dan tokens.json baseline", () => {
    expect(tokens.brand).toMatchObject({
      executiveNavy: "#101D30",
      raisedNavy: "#1C2D46",
      champagneGold: "#C5A66D",
      cloudWhite: "#F4F6F9",
      pureWhite: "#FFFFFF",
      slate: "#64748B",
      midnightNavy: "#080F1C",
      deepNavy: "#0B1220",
      softGold: "#E2C58C",
      deepGold: "#80632F",
      platinum: "#E2E8F0",
    });
    expect(baseline.colors.navy).toBe("#101D30");
    expect(baseline.colors.gold).toBe("#C5A66D");
  });

  it.each(tokens.contrastRequirements.map((r) => [r.fg, r.bg, r.min] as const))("kontras %s di atas %s ≥ %s (WCAG AA)", (fg, bg, min) => {
    expect(contrast(resolve(fg), resolve(bg))).toBeGreaterThanOrEqual(min);
  });

  it("komposisi kaca dihitung benar (uji fungsi komposit)", () => {
    expect(composite("#000000", "rgba(255,255,255,0.5)")).toBe("#808080");
    expect(composite("#F4F6F9", "rgba(255,255,255,1)")).toBe("#ffffff");
  });

  it("tidak ada warna neon terlarang (ungu/merah muda/cyan terang) di globals.css", () => {
    for (const banned of ["#ff00ff", "#00ffff", "#a855f7", "#ec4899", "#22d3ee", "#d946ef"]) expect(css).not.toContain(banned);
  });

  it("variabel kaca di globals.css sama dengan token glass", () => {
    const g = JSON.parse(readFileSync(path.join(process.cwd(), "assets", "design", "semantic-tokens.json"), "utf8")) as {
      glass: { light: Record<string, string>; dark: Record<string, string> };
    };
    const toCss = (rgba: string) => {
      const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(rgba)!;
      return `rgb(${m[1]} ${m[2]} ${m[3]} / ${Number(m[4])})`;
    };
    const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
    const darkBlock = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
    expect(lightBlock).toContain(`--glass-bg: ${toCss(g.glass.light.surface!)};`);
    expect(lightBlock).toContain(`--glass-bg-strong: ${toCss(g.glass.light.surfaceStrong!)};`);
    expect(lightBlock).toContain(`--sidebar-glass: ${toCss(g.glass.light.sidebar!)};`);
    expect(darkBlock).toContain(`--glass-bg: ${toCss(g.glass.dark.surface!)};`);
    expect(darkBlock).toContain(`--glass-bg-strong: ${toCss(g.glass.dark.surfaceStrong!)};`);
    expect(darkBlock).toContain(`--sidebar-glass: ${toCss(g.glass.dark.sidebar!)};`);
  });

  it("Champagne Gold tidak lolos sebagai teks di latar putih → wajib Deep Gold", () => {
    expect(contrast("#C5A66D", "#FFFFFF")).toBeLessThan(4.5);
    expect(contrast(tokens.light.accentText!, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("nilai di globals.css sama dengan semantic-tokens.json", () => {
    const map: Array<[string, string]> = [
      ["--background", "background"],
      ["--surface", "surface"],
      ["--text-primary", "textPrimary"],
      ["--text-secondary", "textSecondary"],
      ["--border", "border"],
      ["--border-input", "borderInput"],
      ["--accent-text", "accentText"],
      ["--success", "success"],
      ["--warning", "warning"],
      ["--danger", "danger"],
      ["--focus", "focus"],
      ["--disabled-text", "disabledText"],
    ];
    const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
    const darkBlock = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
    for (const [varName, key] of map) {
      expect(lightBlock).toContain(`${varName}: ${tokens.light[key]!.toLowerCase()};`);
      expect(darkBlock).toContain(`${varName}: ${tokens.dark[key]!.toLowerCase()};`);
    }
  });
});
