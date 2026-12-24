import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("OdometerNumber CSS layout invariants", () => {
  const css = fs.readFileSync(
    path.resolve(__dirname, "OdometerNumber.css"),
    "utf-8"
  );

  it("prevents flex-stretching the digit strip to the 1.1em slot height", () => {
    expect(css).toMatch(/\.odometer-number__slot\s*\{[^}]*align-items:\s*flex-start/s);
    expect(css).toMatch(/\.odometer-number__strip\s*\{[^}]*flex:\s*none/s);
    expect(css).toMatch(/\.odometer-number__strip\s*\{[^}]*align-self:\s*flex-start/s);
    expect(css).toMatch(/\.odometer-number__strip\s*\{[^}]*height:\s*auto/s);
  });

  it("prevents flex-shrinking individual digits inside the vertical column", () => {
    expect(css).toMatch(/\.odometer-number__digit\s*\{[^}]*flex:\s*0\s+0\s+1\.1em/s);
    expect(css).toMatch(/\.odometer-number__digit\s*\{[^}]*height:\s*1\.1em/s);
  });
});
