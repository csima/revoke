import { beforeEach, describe, expect, it } from "vitest";
import { buildBugReportPayload, formatPrivacySummary, sanitizeBugReportPayload } from "../../src/lib/bug-report";
import { installFakeChromeStorage } from "./helpers";

const base = {
  exportedAt: "t", extensionVersion: "1", userAgent: "ua",
  environment: { aiEnabled: true, geminiModel: null, hasGeminiKey: false, configuredAccountCount: 0 },
  appsSummary: { total: 0, active: 0, byPlatform: {} },
  summary: "", syncLog: [] as unknown[], navLog: [] as unknown[], recentAudit: [] as unknown[],
};

describe("bug report sanitizer", () => {
  beforeEach(() => { installFakeChromeStorage(); });

  it("removes secrets, screenshots, emails and tokens", () => {
    const { payload } = sanitizeBugReportPayload({
      ...base,
      syncLog: [{
        geminiApiKey: "AIzaSyA1234567890abcdefghijklmnop",
        screenshot: "data:image/jpeg;base64,AAAA",
        finalError: "failed for someone@example.com with key AIzaSyA1234567890abcdefghijklmnop",
        settingsUrl: "https://example.com/cb?code=abc123&state=ok",
      }],
    });
    const text = JSON.stringify(payload);
    expect(text).not.toContain("AIzaSyA1234567890");
    expect(text).not.toContain("someone@example.com");
    expect(text).not.toContain("data:image");
    expect(text).not.toContain("abc123");
    expect(text).toContain("state=ok");
  });

  it("redacts app names everywhere they appear", () => {
    const payload = buildBugReportPayload({
      syncLog: [
        {
          platform: "google", finalError: null,
          scraperRaw: { source: "dom", appsFound: 2, appNames: ["Secret Dating App", "Clinic Portal"] },
        },
        {
          platform: "x", mode: "revoke",
          scraperRaw: { revoke: "Secret Dating App", via: "data-first", detail: null },
          finalError: `"Secret Dating App" still present after revoke`,
        },
        { platform: "github", scraperRaw: { apps: [{ name: "Clinic Portal", scopes: [] }], passes: 2, accountEmail: "me@example.com" } },
      ],
      navLog: [
        { phase: "extract", appNames: ["Clinic Portal"], appsFound: 1 },
        { phase: "navigate", thinking: "I can see Clinic Portal and Secret Dating App in the list", screenshot: "data:..." },
      ],
      apps: [
        { platform: "google", status: "active", name: "Secret Dating App", notes: "private note" },
        { platform: "google", status: "active", name: "Clinic Portal" },
      ],
      settings: { geminiApiKey: "AIzaSyA1234567890abcdefghijklmnop", accounts: { google: [{ email: "me@example.com", accountIndex: 0 }] } },
      auditLog: [
        { platform: "x", action: "revoke", appName: "Secret Dating App", detail: `Uninstalled "Secret Dating App"` },
        { platform: "google", action: "sync", appName: "Sync", detail: "Synced 2 apps from google (me@example.com) (total stored: 2)" },
      ],
      summary: `x [revoke] 0 apps  ERROR=""Secret Dating App" still present after revoke"`,
    });
    const text = JSON.stringify(payload);
    expect(text).not.toContain("Secret Dating App");
    expect(text).not.toContain("Clinic Portal");
    expect(text).not.toContain("private note");
    expect(text).not.toContain("me@example.com");
    expect(text).not.toContain("AIzaSy");
    // Structure and non-identifying facts survive.
    expect(text).toContain("still present after revoke");
    expect(text).toContain('"appName":"Sync"');
    expect(payload.appsSummary.total).toBe(2);
    expect(payload.environment.hasGeminiKey).toBe(true);
    expect(payload.environment.configuredAccountCount).toBe(1);
    expect(payload.privacy.removed.some(r => /App and extension names/.test(r.label))).toBe(true);
    expect(payload.privacy.checked.some(c => /connected apps/i.test(c))).toBe(true);
  });

  it("does not treat short or partial words as app names", () => {
    const payload = buildBugReportPayload({
      syncLog: [{ platform: "google", fallbackReason: "data-first returned nothing; synced apps earlier" }],
      navLog: [],
      apps: [{ platform: "chrome", status: "active", name: "Sync" }, { platform: "chrome", status: "active", name: "X" }],
      settings: {},
      auditLog: [],
      summary: "Synced fine",
    });
    expect(JSON.stringify(payload)).toContain("synced apps earlier");
    expect(payload.summary).toBe("Synced fine");
  });

  it("tells the user to skim AI narration", () => {
    const { privacy } = sanitizeBugReportPayload(base);
    expect(formatPrivacySummary(privacy)).toMatch(/skim/i);
  });
});
