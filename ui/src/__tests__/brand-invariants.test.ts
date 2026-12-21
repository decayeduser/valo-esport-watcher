import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(__dirname, "..");
const SCANNED_EXTS = new Set([".ts", ".tsx", ".css"]);

const GREEN_UTILITY_RE = /\b(?:green|lime|emerald|teal|sage)-\d{2,3}\b/gi;
const GREEN_HEX_RE =
  /#(?:B8FC64|B7DA97|10B981|22C55E|16A34A|4ADE80|86EFAC|15803D|166534|14532D|059669|34D399|84CC16|65A30D|14B8A6|0D9488)\b/gi;
const NON_ZERO_ROUNDED_RE =
  /\brounded-(?!none\b)[a-z0-9[\].-]+|\brounded\b(?!-)/gi;
const BORDER_RADIUS_DECL_RE = /border-radius\s*:\s*([^;}]+)/gi;
const ZERO_RADIUS_TOKEN_RE = /^0(?:px|rem|em|%)?$/i;

function isZeroBorderRadius(rawValue: string): boolean {
  const cleaned = rawValue.replace(/!important/gi, "").trim();
  if (!cleaned) return false;
  return cleaned
    .split(/\s+/)
    .filter((token) => token !== "/")
    .every((token) => ZERO_RADIUS_TOKEN_RE.test(token));
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") {
        continue;
      }
      results.push(...collectSourceFiles(fullPath));
    } else if (SCANNED_EXTS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("brand invariants", () => {
  it("forbids green Tailwind utilities, green hex literals, and non-zero rounded classes", () => {
    const files = collectSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];

    for (const filePath of files) {
      const relPath = path.relative(SRC_DIR, filePath);
      const content = fs.readFileSync(filePath, "utf8");

      for (const match of content.matchAll(GREEN_UTILITY_RE)) {
        violations.push(`${relPath}: green utility "${match[0]}"`);
      }

      for (const match of content.matchAll(GREEN_HEX_RE)) {
        violations.push(`${relPath}: green hex "${match[0]}"`);
      }

      for (const match of content.matchAll(NON_ZERO_ROUNDED_RE)) {
        violations.push(`${relPath}: rounded class "${match[0]}"`);
      }

      for (const match of content.matchAll(BORDER_RADIUS_DECL_RE)) {
        if (!isZeroBorderRadius(match[1])) {
          violations.push(`${relPath}: border-radius "${match[0].trim()}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("defines exact obsidian, orange, destructive, and 0rem radius tokens in index.css", () => {
    const css = fs.readFileSync(path.join(SRC_DIR, "index.css"), "utf8");
    expect(css).toMatch(/--background:\s*#000000/i);
    expect(css).toMatch(/--card:\s*#1F1F1F/i);
    expect(css).toMatch(/--primary:\s*#FF9B22/i);
    expect(css).toMatch(/--destructive:\s*#D9383A/i);
    expect(css).toMatch(/--radius:\s*0rem/i);
  });
});
