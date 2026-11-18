import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(pkg, "../..");
const brandMd = readFileSync(resolve(root, "BRAND.md"), "utf8");
const tokens = readFileSync(resolve(pkg, "tokens.css"), "utf8");

const PALETTE = { olive: "#636b2f", wine: "#660033", ivory: "#ffffe3" };

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("every repository path referenced in BRAND.md exists", () => {
  const paths = [...brandMd.matchAll(/`((?:packages|apps)\/[^`*<>]+)`/g)].map((m) => m[1]);
  assert.ok(paths.length > 5, "BRAND.md should reference real asset paths");
  for (const p of paths) assert.ok(existsSync(resolve(root, p)), `missing path referenced in BRAND.md: ${p}`);
});

test("tokens define the approved palette exactly once", () => {
  for (const [name, hex] of Object.entries(PALETTE)) {
    const defs = tokens.match(new RegExp(`--color-${name}:\\s*${hex};`, "gi")) ?? [];
    assert.equal(defs.length, 1, `--color-${name} must be ${hex}`);
  }
  for (const hex of Object.values(PALETTE)) {
    assert.equal(tokens.toLowerCase().split(hex).length - 1, 1, `${hex} must not be duplicated in tokens.css`);
  }
  assert.match(tokens, /--font-display:/);
  assert.match(tokens, /--font-sans:/);
});

test("documented contrast ratios match the palette", () => {
  assert.ok(contrast(PALETTE.wine, PALETTE.ivory) >= 7, "wine on ivory is AAA");
  assert.ok(contrast(PALETTE.ivory, PALETTE.olive) >= 4.5, "ivory on olive is AA");
  assert.ok(contrast(PALETTE.wine, PALETTE.olive) < 3, "wine on olive must stay forbidden");
  assert.match(brandMd, /12\.81 : 1/);
  assert.match(brandMd, /5\.62 : 1/);
  assert.match(brandMd, /2\.28 : 1/);
});

test("UI token text pairings meet WCAG AA", () => {
  const ui = readFileSync(resolve(pkg, "ui.css"), "utf8");
  const vars = Object.fromEntries([...ui.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
  const color = (name) => vars[name] ?? PALETTE[name];
  const pairs = [
    ["wine", "surface-raised", 7],
    ["wine", "surface-sunken", 7],
    ["text-muted", "ivory", 4.5],
    ["text-muted", "surface-raised", 4.5],
    ["text-muted", "surface-sunken", 4.5],
    ["ivory", "action-hover", 4.5],
    ["ivory", "action-active", 4.5],
    ["success", "success-bg", 4.5],
    ["warning", "warning-bg", 4.5],
    ["danger", "danger-bg", 4.5],
    ["danger", "ivory", 4.5],
    ["ivory", "danger", 4.5],
    ["wine", "info-bg", 4.5],
    ["border-strong", "ivory", 3],
    ["border-strong", "surface-raised", 3],
  ];
  for (const [fg, bg, min] of pairs) {
    assert.ok(color(fg) && color(bg), `missing token ${fg} or ${bg}`);
    const ratio = contrast(color(fg), color(bg));
    assert.ok(ratio >= min, `${fg} on ${bg} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
  }
});

test("every repository path referenced in DESIGN.md exists", () => {
  const designMd = readFileSync(resolve(root, "DESIGN.md"), "utf8");
  const paths = [...designMd.matchAll(/`((?:packages|apps)\/[^`*<>]+)`/g)].map((m) => m[1]);
  assert.ok(paths.length > 5, "DESIGN.md should reference real paths");
  for (const p of paths) assert.ok(existsSync(resolve(root, p)), `missing path referenced in DESIGN.md: ${p}`);
});

test("logo family is complete, scalable and script-free", () => {
  for (const version of ["primary", "wordmark", "mark"]) {
    for (const colour of ["olive", "wine", "ivory", "currentcolor"]) {
      const file = resolve(pkg, "logos", `auray-${version}-${colour}.svg`);
      assert.ok(existsSync(file), `missing ${file}`);
      const svg = readFileSync(file, "utf8");
      assert.match(svg, /viewBox="[\d. ]+"/);
      assert.match(svg, /<title>auray/);
      assert.doesNotMatch(svg, /<script|on\w+=|<image|xlink:href/i);
      const fill = colour === "currentcolor" ? "currentColor" : PALETTE[colour];
      assert.ok(svg.toLowerCase().includes(`fill="${fill.toLowerCase()}"`), `${file} should use ${fill}`);
    }
  }
});

test("there is no horizontal lockup", () => {
  const logos = readdirSync(resolve(pkg, "logos"));
  assert.ok(!logos.some((f) => f.includes("horizontal")), "horizontal lockups are retired: use the wordmark");
});

test("web assets stay small and fonts are licensed", () => {
  const limits = { icons: 64 * 1024, logos: 16 * 1024, fonts: 64 * 1024, images: 300 * 1024 };
  for (const [dir, limit] of Object.entries(limits)) {
    const walk = (d) => readdirSync(d).flatMap((f) => (statSync(resolve(d, f)).isDirectory() ? walk(resolve(d, f)) : [resolve(d, f)]));
    for (const file of walk(resolve(pkg, dir))) {
      assert.ok(statSync(file).size <= limit, `${file} exceeds ${limit} bytes`);
    }
  }
  assert.ok(existsSync(resolve(pkg, "fonts/poiret-one/OFL.txt")));
  assert.ok(existsSync(resolve(pkg, "fonts/aileron/LICENSE.txt")));
  assert.ok(existsSync(resolve(pkg, "images/placeholders/CREDITS.md")));
});
