import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OWNER_COLOR_COUNT } from "@/lib/account-owners";

const css = readFileSync("app/globals.css", "utf8");

/** The value of each CSS variable in the first block that the selector opens. */
function variables(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("}", start));
  return new Map([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(([, name, value]) => [name, value]));
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe("owner palette", () => {
  for (const selector of [":root", ".dark"]) {
    it(`gives each owner color 4.5:1 contrast on the account list's row backgrounds in ${selector}`, () => {
      const vars = variables(selector);
      for (let n = 1; n <= OWNER_COLOR_COUNT; n++) {
        const color = vars.get(`--owner-${n}`);
        expect(color, `--owner-${n}`).toBeDefined();
        for (const background of ["--bg-primary", "--bg-tertiary", "--bg-accent-subtle"]) {
          const value = vars.get(background);
          expect(value, background).toBeDefined();
          expect(contrast(color!, value!), `--owner-${n} on ${background}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});
