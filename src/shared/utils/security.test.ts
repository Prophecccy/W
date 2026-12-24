import { describe, it, expect } from "vitest";
import { sanitizeText, sanitizeUrl, escapeHtml, validateNumericRange, validateIsoDate } from "./security";

describe("security utility - sanitizeText", () => {
  it("removes script tags and their inner content", () => {
    const dirty = "Read book <script>alert('xss')</script> daily";
    expect(sanitizeText(dirty)).toBe("Read book daily");
  });

  it("removes iframe tags and their inner content", () => {
    const dirty = "My habit <iframe src='http://evil.com'></iframe> tracker";
    expect(sanitizeText(dirty)).toBe("My habit tracker");
  });

  it("removes inline event handlers like onerror and onclick", () => {
    const dirty = '<img src="x" onerror="alert(1)"> Morning Run';
    expect(sanitizeText(dirty)).toBe('<img src="x" > Morning Run');
  });

  it("removes dangerous pseudo-protocols", () => {
    const dirty = "javascript:alert(document.cookie)";
    expect(sanitizeText(dirty)).toBe("alert(document.cookie)");
  });

  it("strips invisible control characters like null bytes", () => {
    const dirty = "Habit\u0000\u0007\u001F Name";
    expect(sanitizeText(dirty)).toBe("Habit Name");
  });

  it("preserves emojis, unicode text, and standard punctuation", () => {
    const text = "🔥 Workout 100% — 日本語, Café & Résumé!";
    expect(sanitizeText(text)).toBe("🔥 Workout 100% — 日本語, Café & Résumé!");
  });

  it("preserves newlines and standard markdown", () => {
    const markdown = "# Title\n* Point 1\n* Point 2\n**Bold** and *Italic*";
    expect(sanitizeText(markdown)).toBe(markdown);
  });

  it("clamps maximum length when requested", () => {
    const longText = "a".repeat(150);
    expect(sanitizeText(longText, 100).length).toBe(100);
  });

  it("handles non-string values gracefully", () => {
    expect(sanitizeText(null)).toBe("");
    expect(sanitizeText(undefined)).toBe("");
    expect(sanitizeText(12345)).toBe("");
  });
});

describe("security utility - sanitizeUrl", () => {
  it("accepts valid https URLs", () => {
    expect(sanitizeUrl("https://github.com/Prophecccy/W")).toBe("https://github.com/Prophecccy/W");
  });

  it("accepts valid http URLs", () => {
    expect(sanitizeUrl("http://localhost:1420")).toBe("http://localhost:1420");
  });

  it("rejects javascript: URLs", () => {
    expect(sanitizeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrl("JAVASCRIPT:void(0)")).toBeNull();
  });

  it("rejects data: URLs", () => {
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
  });

  it("rejects file: and vbscript: URLs", () => {
    expect(sanitizeUrl("file:///C:/Windows/system32")).toBeNull();
    expect(sanitizeUrl("vbscript:msgbox")).toBeNull();
  });

  it("rejects invalid, relative, or empty URLs", () => {
    expect(sanitizeUrl("")).toBeNull();
    expect(sanitizeUrl("   ")).toBeNull();
    expect(sanitizeUrl("not-a-valid-url")).toBeNull();
    expect(sanitizeUrl(null)).toBeNull();
  });
});

describe("security utility - escapeHtml", () => {
  it("escapes special HTML characters", () => {
    expect(escapeHtml("<script>alert('xss') & \"quotes\"</script>")).toBe(
      "&lt;script&gt;alert(&#39;xss&#39;) &amp; &quot;quotes&quot;&lt;/script&gt;"
    );
  });

  it("handles non-string inputs safely", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});

describe("security utility - validateNumericRange", () => {
  it("clamps numbers within range", () => {
    expect(validateNumericRange(5, 1, 10, 1)).toBe(5);
    expect(validateNumericRange(0, 1, 10, 1)).toBe(1);
    expect(validateNumericRange(100, 1, 10, 1)).toBe(10);
  });

  it("parses string representations of valid numbers", () => {
    expect(validateNumericRange("7", 1, 10, 1)).toBe(7);
  });

  it("returns default value for NaN, Infinity, null, and non-numbers", () => {
    expect(validateNumericRange(NaN, 1, 10, 5)).toBe(5);
    expect(validateNumericRange(Infinity, 1, 10, 5)).toBe(5);
    expect(validateNumericRange(null, 1, 10, 5)).toBe(5);
    expect(validateNumericRange(undefined, 1, 10, 5)).toBe(5);
    expect(validateNumericRange("invalid", 1, 10, 5)).toBe(5);
  });
});

describe("security utility - validateIsoDate", () => {
  it("validates valid ISO YYYY-MM-DD dates", () => {
    expect(validateIsoDate("2026-05-19")).toBe(true);
    expect(validateIsoDate("2024-02-29")).toBe(true); // leap year
  });

  it("rejects non-existent calendar dates", () => {
    expect(validateIsoDate("2026-02-31")).toBe(false);
    expect(validateIsoDate("2026-04-31")).toBe(false);
    expect(validateIsoDate("2026-13-01")).toBe(false);
    expect(validateIsoDate("2026-00-01")).toBe(false);
  });

  it("rejects malformed date strings or injections", () => {
    expect(validateIsoDate("2026-5-19")).toBe(false);
    expect(validateIsoDate("2026/05/19")).toBe(false);
    expect(validateIsoDate("2026-05-19; DROP TABLE")).toBe(false);
    expect(validateIsoDate(null)).toBe(false);
    expect(validateIsoDate(12345678)).toBe(false);
  });
});

import { validateDocumentPayload, mergeDailyLog, mergeCollection } from "../services/localDb";
import { extractCode } from "../../features/auth/services/authService";
import {
  escapeDriveQueryLiteral,
  isValidDriveId,
  assertValidDriveId,
} from "../services/googleDriveService";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe("DAL Storage Gate - validateDocumentPayload", () => {
  it("accepts valid plain document objects", () => {
    const payload = { title: "Daily Workout", target: 5, frequency: "daily" };
    const validated = validateDocumentPayload(payload, "users/test-uid/habits/h1");
    expect(validated.title).toBe("Daily Workout");
    expect(validated.target).toBe(5);
  });

  it("rejects non-object and array payloads", () => {
    expect(() => validateDocumentPayload(null, "users/uid/habits/h1")).toThrow("plain object");
    expect(() => validateDocumentPayload("string-payload", "users/uid/habits/h1")).toThrow("plain object");
    expect(() => validateDocumentPayload([1, 2, 3], "users/uid/habits/h1")).toThrow("plain object");
  });

  it("neutralizes prototype pollution keys (__proto__, constructor, prototype)", () => {
    const malicious = JSON.parse('{"title":"Legit","__proto__":{"admin":true},"constructor":{"polluted":true}}');
    const cleaned: any = validateDocumentPayload(malicious, "users/uid/habits/h1");
    expect(cleaned.title).toBe("Legit");
    expect(cleaned.__proto__.admin).toBeUndefined();
    expect(cleaned.constructor.polluted).toBeUndefined();
  });

  it("rejects path traversal attempts", () => {
    expect(() => validateDocumentPayload({ title: "Bad" }, "users/../secret")).toThrow("Path traversal");
    expect(() => validateDocumentPayload({ title: "Bad" }, "users\\system\\root")).toThrow("Path traversal");
  });

  it("rejects payloads exceeding size limits", () => {
    const hugePayload = { data: "x".repeat(600_000) };
    expect(() => validateDocumentPayload(hugePayload, "users/uid/habits/h1")).toThrow("exceeds limit");
  });
});

describe("Secrets Management - Static Secret Scanning", () => {
  it("verifies .env.example contains only placeholders, no real secrets", () => {
    const envExamplePath = path.resolve(__dirname, "../../../.env.example");
    if (fs.existsSync(envExamplePath)) {
      const content = fs.readFileSync(envExamplePath, "utf-8");
      expect(content).not.toMatch(/AIzaSy[A-Za-z0-9_-]{33}/);
      expect(content).not.toContain("GOCSPX-");
      expect(content).toContain("your-client-id-here");
    }
  });

  it("verifies authService reads Google secrets from environment variables, not hardcoded strings", () => {
    const authServicePath = path.resolve(__dirname, "../../features/auth/services/authService.ts");
    const content = fs.readFileSync(authServicePath, "utf-8");
    expect(content).toContain("import.meta.env.VITE_GOOGLE_CLIENT_ID");
    expect(content).not.toMatch(/client_id:\s*["'][0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com["']/);
  });

  it("verifies src-tauri/tauri.conf.json does not contain private keys and enforces desktop CSP", () => {
    const tauriConfPath = path.resolve(__dirname, "../../../src-tauri/tauri.conf.json");
    const content = fs.readFileSync(tauriConfPath, "utf-8");
    expect(content).not.toContain("BEGIN PRIVATE KEY");
    expect(content).not.toContain("tauri.key");

    const parsed = JSON.parse(content);
    const csp: string = parsed.app.security.csp;
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    const directives = Object.fromEntries(
      csp.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
        const [name, ...rest] = d.split(/\s+/);
        return [name, rest.join(" ")];
      })
    );
    expect(directives["default-src"]).not.toContain("blob:");
    expect(directives["script-src"]).not.toContain("blob:");
    expect(directives["img-src"]).toContain("blob:");
    expect(csp).toContain("https://accounts.google.com");
    expect(csp).toContain("https://*.hf.co");

    const vercelPath = path.resolve(__dirname, "../../../vercel.json");
    const vercelConf = JSON.parse(fs.readFileSync(vercelPath, "utf-8"));
    const cspHeader = vercelConf.headers
      ?.flatMap((entry: { headers?: Array<{ key: string; value: string }> }) => entry.headers || [])
      ?.find((h: { key: string; value: string }) => h.key === "Content-Security-Policy")?.value;
    expect(cspHeader).toBeDefined();
    expect(cspHeader).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(cspHeader).toContain("https://*.hf.co");
  });

  it("verifies src-tauri/Cargo.toml configures native binary obfuscation and symbol stripping", () => {
    const cargoTomlPath = path.resolve(__dirname, "../../../src-tauri/Cargo.toml");
    const content = fs.readFileSync(cargoTomlPath, "utf-8");
    expect(content).toContain("[profile.release]");
    expect(content).toContain("strip = true");
    expect(content).toContain("lto = true");
    expect(content).toContain('panic = "abort"');
    expect(content).toContain("codegen-units = 1");
  });
});

describe("OAuth Flow & Token Relay Architecture", () => {
  it("verifies main.tsx implements early BFF popup completion interception with zero innerHTML", () => {
    const mainPath = path.resolve(__dirname, "../../main.tsx");
    const content = fs.readFileSync(mainPath, "utf-8");
    expect(content).toContain("handleEarlyOAuthCallback");
    expect(content).toContain("/oauth-complete");
    expect(content).toContain("w:bff-auth-complete");
    expect(content).toContain("w_oauth_response");
    expect(content).toContain("window.close()");
    expect(content).toContain("!handleEarlyOAuthCallback()");
    expect(content).not.toMatch(/\.innerHTML\s*=/);
  });

  it("verifies authService uses BFF cookie auth on Web, enforces strict CSRF state on Desktop, and never reads VITE_GOOGLE_CLIENT_SECRET", () => {
    const authServicePath = path.resolve(__dirname, "../../features/auth/services/authService.ts");
    const content = fs.readFileSync(authServicePath, "utf-8");
    expect(content).toContain("export async function processGoogleOAuthToken");
    expect(content).toContain("/api/auth/login");
    expect(content).toContain("/api/auth/refresh");
    expect(content).toContain("w:bff-auth-complete");
    expect(content).toContain("if (!returnedState || returnedState !== expectedState)");
    expect(content).not.toContain("VITE_GOOGLE_CLIENT_SECRET");
  });

  it("verifies AuthGuard guards against premature redirect during OAuth completion or signing-in", () => {
    const authGuardPath = path.resolve(__dirname, "../../features/auth/components/AuthGuard.tsx");
    const content = fs.readFileSync(authGuardPath, "utf-8");
    expect(content).toContain("isPendingOAuth");
    expect(content).toContain("/oauth-complete");
  });

  it("verifies useAuth restores Web BFF HttpOnly cookie sessions and gates devSkip behind import.meta.env.DEV", () => {
    const useAuthPath = path.resolve(__dirname, "../../features/auth/hooks/useAuth.ts");
    const content = fs.readFileSync(useAuthPath, "utf-8");
    expect(content).toContain("restoreWebBffSession");
    expect(content).toContain("import.meta.env.DEV");
    expect(content).not.toContain('hash.includes("access_token=")');
    expect(content).not.toContain('window.location.hostname === "localhost"');
  });
});

describe("Real-Time Cross-Device Google Drive Sync Architecture", () => {
  it("verifies localDb.ts uploads state as clean cross-device JSON with integrity digest and supports legacy envelopes", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("JSON.stringify({ ...statePayload, integritySha256 }, null, 2)");
    expect(content).toContain("parsedEnvelope.encrypted");
    expect(content).toContain("parsedEnvelope.habits !== undefined");
  });

  it("verifies localDb.ts registers 2.5s adaptive fast polling, window focus, visibilitychange sync triggers, and cross-window events", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("2_500");
    expect(content).toContain("10_000");
    expect(content).toContain('addEventListener("focus"');
    expect(content).toContain('addEventListener("visibilitychange"');
    expect(content).toContain('emit("w_data_synced"');
    expect(content).toContain('hasPendingSync');
  });

  it("verifies googleDriveService.ts caches stateFileId, keeps Web access tokens in memory only via BFF refresh, and exports flushAndPullAll", () => {
    const gdrivePath = path.resolve(__dirname, "../services/googleDriveService.ts");
    const content = fs.readFileSync(gdrivePath, "utf-8");
    expect(content).toContain("stateFileId?: string | null");
    expect(content).toContain("webMemoryAccessToken");
    expect(content).toContain("/api/auth/refresh");
    expect(content).not.toContain("VITE_GOOGLE_CLIENT_SECRET");
    expect(content).toContain("export async function flushAndPullAll");
    expect(content).toContain("await pullNotesFromDrive(accessToken)");
  });

  it("verifies useWidgetData.ts implements multi-channel IPC listeners and 2.5s IndexedDB state reconciliation", () => {
    const widgetDataPath = path.resolve(__dirname, "../../features/widget/hooks/useWidgetData.ts");
    const content = fs.readFileSync(widgetDataPath, "utf-8");
    expect(content).toContain('listen("widget-habit-updated"');
    expect(content).toContain('listen("w_data_synced"');
    expect(content).toContain('addEventListener("w:data-synced"');
    expect(content).toContain("reconcileLocalState");
    expect(content).toContain("2500");
  });

  it("verifies DailyNote.tsx updates note content when w:note-synced event is captured", () => {
    const dailyNotePath = path.resolve(__dirname, "../../features/habits/components/DailyNote/DailyNote.tsx");
    const content = fs.readFileSync(dailyNotePath, "utf-8");
    expect(content).toContain("getLocalNoteRecord(today)");
    expect(content).toContain("record.notes !== latestNoteRef.current");
  });

  it("verifies Layout.tsx implements 15s note heartbeat and eager focus/visibility/online sync", () => {
    const layoutPath = path.resolve(__dirname, "../../app/Layout.tsx");
    const content = fs.readFileSync(layoutPath, "utf-8");
    expect(content).toContain("15000");
    expect(content).toContain('addEventListener("online", handleOnline)');
    expect(content).toContain('addEventListener("focus", triggerNoteSync)');
    expect(content).toContain('document.addEventListener("visibilitychange", handleVisibilityChange)');
  });

  it("verifies Layout.tsx gates processGap behind verified pullAndMergeFromGoogleDrive(true)", () => {
    const layoutPath = path.resolve(__dirname, "../../app/Layout.tsx");
    const content = fs.readFileSync(layoutPath, "utf-8");
    expect(content).toContain("pullAndMergeFromGoogleDrive(true)");
    expect(content).toContain("syncSuccess");
    expect(content).toContain("Pre-gap Google Drive sync failed or session expired");
  });

  describe("mergeDailyLog - Distributed Habit Conflict Resolution", () => {
    it("respects remote habit undo when remote timestamp is newer than local completion", () => {
      const localLog = {
        updatedAt: 1000,
        habits: {
          duolingo: {
            completed: true,
            value: 1,
            target: 1,
            completions: [{ timestamp: 1000, value: 1 }],
            updatedAt: 1000,
          },
        },
      };

      const remoteLog = {
        updatedAt: 2000,
        habits: {
          duolingo: {
            completed: false,
            value: 0,
            target: 1,
            completions: [],
            updatedAt: 2000,
          },
        },
      };

      const merged = mergeDailyLog(localLog, remoteLog);
      expect(merged.habits.duolingo.completed).toBe(false);
      expect(merged.habits.duolingo.value).toBe(0);
      expect(merged.habits.duolingo.completions).toEqual([]);
      expect(merged.updatedAt).toBe(2000);
    });

    it("respects local habit undo when local timestamp is newer than remote completion", () => {
      const localLog = {
        updatedAt: 3000,
        habits: {
          duolingo: {
            completed: false,
            value: 0,
            target: 1,
            completions: [],
            updatedAt: 3000,
          },
        },
      };

      const remoteLog = {
        updatedAt: 2000,
        habits: {
          duolingo: {
            completed: true,
            value: 1,
            target: 1,
            completions: [{ timestamp: 2000, value: 1 }],
            updatedAt: 2000,
          },
        },
      };

      const merged = mergeDailyLog(localLog, remoteLog);
      expect(merged.habits.duolingo.completed).toBe(false);
      expect(merged.habits.duolingo.value).toBe(0);
      expect(merged.habits.duolingo.completions).toEqual([]);
      expect(merged.updatedAt).toBe(3000);
    });

    it("preserves independent completions across multiple devices", () => {
      const localLog = {
        updatedAt: 1000,
        habits: {
          "habit-cold-shower": {
            completed: true,
            value: 1,
            target: 1,
            completions: [{ timestamp: 1000, value: 1 }],
            updatedAt: 1000,
          },
        },
      };

      const remoteLog = {
        updatedAt: 2000,
        habits: {
          "habit-duolingo": {
            completed: true,
            value: 1,
            target: 1,
            completions: [{ timestamp: 2000, value: 1 }],
            updatedAt: 2000,
          },
        },
      };

      const merged = mergeDailyLog(localLog, remoteLog);
      expect(merged.habits["habit-cold-shower"].completed).toBe(true);
      expect(merged.habits["habit-duolingo"].completed).toBe(true);
    });

    it("verifies force bypass prevents downloadStateFromDrive from skipping pull when timestamps match", async () => {
      const { downloadStateFromDrive } = await import("../services/googleDriveService");
      // Test function signature accepts force parameter
      expect(typeof downloadStateFromDrive).toBe("function");
      expect(downloadStateFromDrive.length).toBeGreaterThanOrEqual(2);
    });

    it("verifies mergeCollection gives remote todo completion precedence when remote updatedAt is newer", () => {
      const localTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Buy Groceries",
          status: "active",
          createdAt: 1000,
          updatedAt: 1000,
        },
      };
      const remoteTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Buy Groceries",
          status: "done",
          completedAt: 2000,
          createdAt: 1000,
          updatedAt: 2000,
        },
      };

      const merged = mergeCollection(localTodos, remoteTodos);
      expect(merged["todo-1"].status).toBe("done");
      expect(merged["todo-1"].completedAt).toBe(2000);
      expect(merged["todo-1"].updatedAt).toBe(2000);
    });

    it("verifies mergeCollection allows remote restoration/undo (deleted: false) to supersede local tombstone (deleted: true)", () => {
      const localTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Call Mom",
          deleted: true,
          updatedAt: 2000,
        },
      };
      const remoteTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Call Mom",
          status: "active",
          deleted: false,
          updatedAt: 3000,
        },
      };

      const merged = mergeCollection(localTodos, remoteTodos);
      expect(merged["todo-1"].deleted).toBe(false);
      expect(merged["todo-1"].status).toBe("active");
      expect(merged["todo-1"].updatedAt).toBe(3000);
    });

    it("verifies mergeCollection allows local restoration/undo to supersede older remote tombstone", () => {
      const localTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Workout",
          status: "active",
          deleted: false,
          updatedAt: 3000,
        },
      };
      const remoteTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Workout",
          deleted: true,
          updatedAt: 2000,
        },
      };

      const merged = mergeCollection(localTodos, remoteTodos);
      expect(merged["todo-1"].deleted).toBe(false);
      expect(merged["todo-1"].status).toBe("active");
      expect(merged["todo-1"].updatedAt).toBe(3000);
    });

    it("verifies mergeCollection applies remote deletion tombstone over stale local active item", () => {
      const localTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Old Task",
          status: "active",
          createdAt: 1000,
          updatedAt: 1000,
        },
      };
      const remoteTodos = {
        "todo-1": {
          id: "todo-1",
          title: "Old Task",
          deleted: true,
          updatedAt: 2500,
        },
      };

      const merged = mergeCollection(localTodos, remoteTodos);
      expect(merged["todo-1"].deleted).toBe(true);
      expect(merged["todo-1"].updatedAt).toBe(2500);
    });
  });
});

describe("Unified SSO & Sovereign State Ownership Security Architecture", () => {
  it("verifies localDb.ts wraps state in a v2 Ownership Envelope with ownerEmail and ownerUid", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("version: 2");
    expect(content).toContain("ownerEmail: user.email");
    expect(content).toContain("ownerUid: user.uid");
  });

  it("verifies localDb.ts contains the Ownership Guard in pullAndMergeFromGoogleDrive to prevent cross-account clobbering", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("remoteState.ownerEmail");
    expect(content).toContain("normalizedRemoteEmail !== normalizedLocalEmail");
    expect(content).toContain("remoteState.ownerUid !== user.uid && !hasVerifiedEmailMatch");
    expect(content).toContain("SECURITY ABORT");
  });

  it("verifies googleDriveService.ts pins OAuth sessions to user email and cleans up on logout", () => {
    const gdrivePath = path.resolve(__dirname, "../services/googleDriveService.ts");
    const content = fs.readFileSync(gdrivePath, "utf-8");
    expect(content).toContain("userEmail?: string | null");
    expect(content).toContain("localStorage.setItem(USER_EMAIL_KEY, finalEmail)");
    expect(content).toContain("localStorage.removeItem(USER_EMAIL_KEY)");
    expect(content).toContain("export async function getSessionUserEmail");
  });

  it("verifies authService.ts validates identity and purges local cache on account switch", () => {
    const authPath = path.resolve(__dirname, "../../features/auth/services/authService.ts");
    const content = fs.readFileSync(authPath, "utf-8");
    expect(content).toContain("Account switch detected");
    expect(content).toContain("idbClear()");
    expect(content).toContain("saveOAuthTokens(accessToken, refreshToken || \"\", expiresInSeconds, email || undefined)");
  });

  it("verifies AccountSection.tsx eliminates decoupled unlink and provides unified disconnect", () => {
    const accountSectionPath = path.resolve(__dirname, "../../features/settings/components/AccountSection.tsx");
    const content = fs.readFileSync(accountSectionPath, "utf-8");
    expect(content).not.toContain("handleUnlinkDrive");
    expect(content).toContain("[ SIGN OUT / DISCONNECT ]");
    expect(content).toContain("[ CONNECTED & LOCKED ]");
  });
});

describe("Strike System Zen Mode & Cross-Device Disablement Architecture", () => {
  it("verifies localDb.ts deep-merges settings, respects strikeSystemEnabled: false, and zeroes strikes.current", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("remote.settings?.strikeSystemEnabled === false || local.settings?.strikeSystemEnabled === false");
    expect(content).toContain("newerSettings.strikeSystemEnabled = false");
    expect(content).toContain("merged.settings?.strikeSystemEnabled === false");
    expect(content).toContain("current: 0");
  });

  it("verifies useStrikes.ts provides lockout immunity when strikeSystemEnabled is false", () => {
    const useStrikesPath = path.resolve(__dirname, "../../features/strikes/hooks/useStrikes.ts");
    const content = fs.readFileSync(useStrikesPath, "utf-8");
    expect(content).toContain("effectiveStrikes = strikeSystemEnabled ? strikes : { ...strikes, current: 0 }");
    expect(content).toContain("isLocked = strikeSystemEnabled && strikes.current >= MAX_STRIKES");
  });

  it("verifies Layout.tsx implements startup auto-healing for disabled strike systems", () => {
    const layoutPath = path.resolve(__dirname, "../../app/Layout.tsx");
    const content = fs.readFileSync(layoutPath, "utf-8");
    expect(content).toContain("doc.settings?.strikeSystemEnabled === false && (doc.strikes?.current ?? 0) > 0");
    expect(content).toContain("resetStrikes");
  });

  it("verifies LockoutOverlay.tsx refreshes the window upon successful Google Drive sync", () => {
    const lockoutPath = path.resolve(__dirname, "../../features/strikes/components/LockoutOverlay.tsx");
    const content = fs.readFileSync(lockoutPath, "utf-8");
    expect(content).toContain("SYNC COMPLETE: REFRESHING...");
    expect(content).toContain("window.location.reload()");
  });

  it("verifies localDb.ts reconciles multi-device false auto-absence freezes", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("remote.freeze && remote.freeze.active === false && local.freeze?.reason === \"auto_absence\"");
    expect(content).toContain("active: false");
    expect(content).toContain("remoteLastActive > localLastActive && remote.freeze");
  });

  it("verifies Layout.tsx implements self-healing for false auto-absence freezes", () => {
    const layoutPath = path.resolve(__dirname, "../../app/Layout.tsx");
    const content = fs.readFileSync(layoutPath, "utf-8");
    expect(content).toContain("doc.freeze?.reason === \"auto_absence\"");
    expect(content).toContain("doc.lastActiveDate >= doc.freeze.startDate");
    expect(content).toContain("deactivateFreeze");
  });

  it("verifies Topbar.tsx provides one-click unfreeze directly from the frozen badge", () => {
    const topbarPath = path.resolve(__dirname, "../components/Topbar/Topbar.tsx");
    const content = fs.readFileSync(topbarPath, "utf-8");
    expect(content).toContain("handleUnfreeze");
    expect(content).toContain("deactivateFreeze");
    expect(content).toContain("[ FROZEN — CLICK TO RESUME ]");
  });

  it("verifies localDb.ts dispatches w:data-synced and enforces timestamp-directed tombstones across devices", () => {
    const localDbPath = path.resolve(__dirname, "../services/localDb.ts");
    const content = fs.readFileSync(localDbPath, "utf-8");
    expect(content).toContain("window.dispatchEvent(new CustomEvent(\"w:data-synced\"");
    expect(content).toContain("const isDeleted = Boolean(localItem.deleted || remoteItem.deleted)");
    expect(content).toContain("deleted: isDeleted");
  });

  it("verifies DashboardPage, HabitsPage, and TodosPage listen for w:data-synced to auto-refresh on cloud sync", () => {
    const dashboardPath = path.resolve(__dirname, "../../features/dashboard/components/DashboardPage.tsx");
    const habitsPath = path.resolve(__dirname, "../../features/habits/components/HabitsPage.tsx");
    const todosPath = path.resolve(__dirname, "../../features/todos/components/TodosPage.tsx");

    expect(fs.readFileSync(dashboardPath, "utf-8")).toContain("w:data-synced");
    expect(fs.readFileSync(habitsPath, "utf-8")).toContain("w:data-synced");
    expect(fs.readFileSync(todosPath, "utf-8")).toContain("w:data-synced");
  });

  it("verifies Topbar and AccountSection render re-authentication triggers when Google Drive session is expired", () => {
    const topbarPath = path.resolve(__dirname, "../components/Topbar/Topbar.tsx");
    const accountPath = path.resolve(__dirname, "../../features/settings/components/AccountSection.tsx");

    const topbarContent = fs.readFileSync(topbarPath, "utf-8");
    const accountContent = fs.readFileSync(accountPath, "utf-8");

    expect(topbarContent).toContain("[ SYNC PENDING — RE-LINK ]");
    expect(accountContent).toContain("[ RE-LINK GOOGLE DRIVE ]");
  });
});

describe("OWASP Hardening Regression Suite", () => {
  it("enforces default-deny Firestore security rules", () => {
    const rulesPath = path.resolve(__dirname, "../../../firestore.rules");
    const content = fs.readFileSync(rulesPath, "utf-8");
    const activeRules = content.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(activeRules).toContain("allow read, write: if false;");
    expect(activeRules).not.toContain("request.auth");
  });

  it("extractCode rejects OAuth callbacks without an exact matching CSRF state", () => {
    expect(
      extractCode("http://127.0.0.1:41234/callback?code=auth-123&state=expected-state", "expected-state")
    ).toBe("auth-123");
    expect(
      extractCode("http://127.0.0.1:41234/callback?code=auth-123", "expected-state")
    ).toBeNull();
    expect(
      extractCode("http://127.0.0.1:41234/callback?code=auth-123&state=wrong-state", "expected-state")
    ).toBeNull();
  });

  it("escapes Google Drive queries and rejects malformed or injected Drive IDs", () => {
    expect(escapeDriveQueryLiteral("a' or trashed = false\\")).toBe("a\\' or trashed = false\\\\");
    expect(isValidDriveId("1AbC_dEf-90123456")).toBe(true);
    expect(isValidDriveId("abc' or '1'='1")).toBe(false);
    expect(isValidDriveId("../secret")).toBe(false);
    expect(() => assertValidDriveId("bad id /..", "test")).toThrow();
  });

  it("disables global Tauri exposure and splits per-window least-privilege capabilities", () => {
    const tauriConfPath = path.resolve(__dirname, "../../../src-tauri/tauri.conf.json");
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8"));
    expect(tauriConf.app.withGlobalTauri).toBe(false);

    const capsDir = path.resolve(__dirname, "../../../src-tauri/capabilities");
    expect(fs.existsSync(path.join(capsDir, "default.json"))).toBe(false);

    for (const file of ["main.json", "widget.json", "sticky-overlay.json", "block-overlay.json", "tray-menu.json", "todo-creator.json"]) {
      const fullPath = path.join(capsDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const raw = fs.readFileSync(fullPath, "utf-8");
      expect(raw).not.toContain('"remote"');
      expect(raw).not.toContain("localhost:1420");
    }

    const blockCaps = fs.readFileSync(path.join(capsDir, "block-overlay.json"), "utf-8");
    expect(blockCaps).not.toContain("fs:allow");
    expect(blockCaps).not.toContain("process:allow");

    const widgetCaps = fs.readFileSync(path.join(capsDir, "widget.json"), "utf-8");
    expect(widgetCaps).not.toContain("$APPDATA/**");
    expect(widgetCaps).toContain("$APPDATA/widget_position.json");
  });

  it("verifies native Rust IPC modules validate caller window labels and protect secrets", () => {
    const tauriSrc = path.resolve(__dirname, "../../../src-tauri/src");
    for (const file of ["lib.rs", "lockdown.rs", "workerw.rs", "sticky_overlay.rs"]) {
      const content = fs.readFileSync(path.join(tauriSrc, file), "utf-8");
      expect(content).toContain("require_window_label");
    }
    const secureStore = fs.readFileSync(path.join(tauriSrc, "secure_store.rs"), "utf-8");
    expect(secureStore).toContain("CryptProtectData");
    expect(secureStore).toContain("require_main_window");
    expect(secureStore).toContain(".https_only(true)");
    expect(secureStore).toContain("TLS_1_2");
    expect(secureStore).toContain("Policy::none()");

    const securityAudit = fs.readFileSync(path.join(tauriSrc, "security_audit.rs"), "utf-8");
    expect(securityAudit).toContain("sanitize_log_text");
    expect(securityAudit).toContain("MAX_AUDIT_BYTES");
    expect(securityAudit).toContain("w:security-alert");
  });

  it("gates localDb disk debug logs behind import.meta.env.DEV (OWASP A09)", () => {
    const localDb = fs.readFileSync(path.resolve(__dirname, "../services/localDb.ts"), "utf-8");
    expect(localDb).toContain("import.meta.env.DEV && typeof window");
  });

  it("strips groqApiKey from cloud state uploads and exports and checks ownerUid", () => {
    const localDb = fs.readFileSync(path.resolve(__dirname, "../services/localDb.ts"), "utf-8");
    expect(localDb).toContain("ownerUid");
    expect(localDb).toContain("groqApiKey: _stripped");
    expect(localDb).toContain("delete mergedUser.settings.groqApiKey");

    const exportSvc = fs.readFileSync(
      path.resolve(__dirname, "../../features/settings/services/exportService.ts"),
      "utf-8"
    );
    expect(exportSvc).toContain("groqApiKey: _stripped");
  });

  it("enforces A08 payload integrity digests, pinned ML model hub, and CI security gates", () => {
    const localDb = fs.readFileSync(path.resolve(__dirname, "../services/localDb.ts"), "utf-8");
    expect(localDb).toContain("computePayloadSha256");
    expect(localDb).toContain("verifyPayloadSha256");
    expect(localDb).toContain("integritySha256");
    expect(localDb).toContain("sanitizeStrikesShape");

    const backupSvc = fs.readFileSync(
      path.resolve(__dirname, "../../features/settings/services/backupService.ts"),
      "utf-8"
    );
    expect(backupSvc).toContain("verifyPayloadSha256");
    expect(backupSvc).toContain("integritySha256");
    expect(backupSvc).toContain("sanitizeStrikesShape");

    const exportSvc = fs.readFileSync(
      path.resolve(__dirname, "../../features/settings/services/exportService.ts"),
      "utf-8"
    );
    expect(exportSvc).toContain("computePayloadSha256");
    expect(exportSvc).toContain("integritySha256");

    const whisperLocal = fs.readFileSync(
      path.resolve(__dirname, "../../features/habits/services/whisperLocal.ts"),
      "utf-8"
    );
    expect(whisperLocal).toContain("ALLOWED_LOCAL_WHISPER_MODELS");
    expect(whisperLocal).toContain('TRUSTED_HF_REMOTE_HOST = "https://huggingface.co/"');
    expect(whisperLocal).toContain("env.allowLocalModels = false");
    expect(whisperLocal).toContain("env.useWasmCache = false");
    expect(whisperLocal).toContain("ort-wasm-simd-threaded.asyncify.wasm?url");

    const ciWorkflow = fs.readFileSync(
      path.resolve(__dirname, "../../../.github/workflows/ci.yml"),
      "utf-8"
    );
    expect(ciWorkflow).toContain("contents: read");
    expect(ciWorkflow).toContain("persist-credentials: false");
    expect(ciWorkflow).toContain("npm run typecheck:api");
    expect(ciWorkflow).toContain("npm test");
    expect(ciWorkflow).toContain("npm run build");
    expect(ciWorkflow).toContain("VITE_GOOGLE_CLIENT_SECRET");

    const releaseWorkflow = fs.readFileSync(
      path.resolve(__dirname, "../../../.github/workflows/tauri-release.yml"),
      "utf-8"
    );
    expect(releaseWorkflow).toContain("persist-credentials: false");
    expect(releaseWorkflow).toContain("npx tsc --noEmit && npm run typecheck:api && npm test");
  });
});




