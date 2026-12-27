const EXPLICIT_VERSION_MAP: Record<string, string> = {
  "2.0.0": "Beta.v.1.0",
  "2.0": "Beta.v.1.0",
  "2.0.1": "Beta.v.1.1",
  "2.0.2": "Beta.v.1.1.1",
  "2.0.4": "Beta.v.1.1.3",
  "2.0.5": "Beta.v.1.4",
};

/**
 * Maps internal desktop/npm semver strings (e.g. 2.0.2) to the UI Beta release label.
 */
export function formatAppVersion(raw: string): string {
  const clean = raw.replace(/-.*$/, "").trim();
  if (!clean) {
    return "Beta.v.1.0";
  }
  if (EXPLICIT_VERSION_MAP[clean]) {
    return EXPLICIT_VERSION_MAP[clean];
  }
  if (clean.startsWith("2.0.")) {
    return `Beta.v.1.${clean.slice(4)}`;
  }
  return `Beta.v.${clean.replace(/\.0$/, "")}`;
}
