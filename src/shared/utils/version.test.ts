import { describe, it, expect } from "vitest";
import { formatAppVersion } from "./version";

describe("formatAppVersion", () => {
  it("formats known 2.0.x semver releases into Beta display labels", () => {
    expect(formatAppVersion("2.0.0")).toBe("Beta.v.1.0");
    expect(formatAppVersion("2.0.1")).toBe("Beta.v.1.1");
    expect(formatAppVersion("2.0.2")).toBe("Beta.v.1.1.1");
    expect(formatAppVersion("2.0.2-beta.1")).toBe("Beta.v.1.1.1");
    expect(formatAppVersion("2.0.4")).toBe("Beta.v.1.1.3");
    expect(formatAppVersion("2.0.5")).toBe("Beta.v.1.4");
  });

  it("handles future versions and empty fallbacks cleanly", () => {
    expect(formatAppVersion("2.0.3")).toBe("Beta.v.1.3");
    expect(formatAppVersion("2.1.0")).toBe("Beta.v.2.1");
    expect(formatAppVersion("")).toBe("Beta.v.1.0");
  });
});
