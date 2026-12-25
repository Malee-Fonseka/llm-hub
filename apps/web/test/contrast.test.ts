// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The theme's colours (index.css), calculated as a browser shows them. WCAG 2.2 asks for 4.5:1
// between text and what is behind it, and 3:1 for the borders of controls and the focus ring.

const src = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, src), "utf8");
const root = /:root \{([^}]*)\}/.exec(read("index.css"))?.[1] ?? "";

type Rgb = readonly [number, number, number];
const each = (color: Rgb, change: (value: number, index: number) => number): Rgb => [
  change(color[0], 0),
  change(color[1], 1),
  change(color[2], 2),
];
const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** `oklch(L C H)` as linear sRGB (https://bottosson.github.io/posts/oklab/). */
function fromOklch(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return each(rgb, (x) => Math.min(1, Math.max(0, x)));
}

/** A colour of the theme, for example `muted-foreground`. */
function theme(name: string): Rgb {
  const found = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\);`).exec(root);
  if (found === null) throw new Error(`index.css has no plain oklch colour --${name}`);
  return fromOklch(Number(found[1]), Number(found[2]), Number(found[3]));
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05];
  return Math.max(x, y) / Math.min(x, y);
}
/** `color` at 50 % on `behind`. */
const half = (color: Rgb, behind: Rgb) =>
  each(color, (x, i) => decode((encode(x) + encode(behind[i] ?? 0)) / 2));

const WHITE: Rgb = [1, 1, 1];

describe("the colours", () => {
  it("are calculated correctly", () => {
    expect(contrast(WHITE, [0, 0, 0])).toBeCloseTo(21);
    expect(
      contrast(
        WHITE,
        each([0x76, 0x76, 0x76], (x) => decode(x / 255)),
      ),
    ).toBeCloseTo(4.54, 2);
    // The same grey as oklch.
    expect(contrast(WHITE, fromOklch(0.5679, 0, 0))).toBeCloseTo(4.54, 1);
  });

  it.each([
    ["foreground", "background"],
    ["muted-foreground", "background"],
    ["muted-foreground", "muted"],
    ["muted-foreground", "card"],
    ["popover-foreground", "popover"],
    ["accent-foreground", "accent"],
    ["secondary-foreground", "secondary"],
    ["primary-foreground", "primary"],
    ["destructive", "background"],
    ["destructive", "card"],
  ])("make text readable: %s on %s", (text, behind) => {
    expect(contrast(theme(text), theme(behind))).toBeGreaterThanOrEqual(4.5);
  });

  it("make controls visible, and the one that has the focus", () => {
    const page = theme("background");
    expect(contrast(theme("input"), page)).toBeGreaterThanOrEqual(3);
    expect(contrast(WHITE, theme("destructive"))).toBeGreaterThanOrEqual(4.5);
    for (const behind of [page, theme("muted")]) {
      expect(contrast(half(theme("ring"), behind), behind)).toBeGreaterThanOrEqual(3);
    }
  });

  it("are not made fainter where they are used", () => {
    const files = readdirSync(src, { recursive: true, encoding: "utf8" });
    const code = files.filter((f) => f.endsWith(".tsx")).map((f) => read(f.replaceAll("\\", "/")));
    const used = new Set(code.join("\n").match(/(?<![\w:-])[\w:-]*(?:ring|text)-[a-z-]+\/\d+/g));
    const shown = [...used].filter((name) => !name.startsWith("dark:"));
    expect(new Set(shown.map((name) => name.split(":").at(-1)))).toEqual(new Set(["ring-ring/50"]));
  });
});
