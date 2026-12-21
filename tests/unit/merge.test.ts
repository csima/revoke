import { describe, expect, it } from "vitest";
import { accountKey, appId, mergeApp, mergeSync, pruneAccounts, slugify, uniqueIds, upsertApps } from "../../src/lib/merge";
import { app } from "./helpers";

describe("ids", () => {
  it("is stable across syncs and scoped by account and kind", () => {
    expect(appId("google", "Slack")).toBe("google_slack");
    expect(appId("google", "Slack", "u1")).toBe("google_u1_slack");
    expect(appId("github", "Vercel", "", "app")).toBe("github_app_vercel");
    expect(appId("github", "Vercel")).not.toBe(appId("github", "Vercel", "", "app"));
    expect(slugify("Foo Bar!")).toBe("foo_bar_");
  });

  it("accountKey only treats non-negative integers as an account index", () => {
    expect(accountKey(undefined)).toBe("");
    expect(accountKey({})).toBe("");
    expect(accountKey({ accountIndex: null })).toBe("");
    expect(accountKey({ accountIndex: 0 })).toBe("");   // /u/0/ is the default account
    expect(accountKey({ accountIndex: 2 })).toBe("u2");
    expect(accountKey({ accountIndex: -1 })).toBe("");
    expect(accountKey({ accountIndex: 1.5 })).toBe("");
  });
});

describe("mergeApp", () => {
  it("keeps what the user typed and what enrichment collected", () => {
    const prev = app({
      id: "google_slack", notes: "work chat", tags: ["keep"], riskOverride: true, riskLevel: "high",
      scopes: ["See your email"], enrichedAt: "2026-01-01T00:00:00Z", authorizedDate: "Jan 1, 2025",
      firstSeen: "2025-12-01T00:00:00Z",
    });
    const fresh = app({ id: "google_slack", iconUrl: "https://x/icon.png", firstSeen: "2026-06-01T00:00:00Z" });
    const merged = mergeApp(prev, fresh);
    expect(merged.notes).toBe("work chat");
    expect(merged.tags).toEqual(["keep"]);
    expect(merged.riskOverride).toBe(true);
    expect(merged.riskLevel).toBe("high");
    expect(merged.scopes).toEqual(["See your email"]);
    expect(merged.enrichedAt).toBe("2026-01-01T00:00:00Z");
    expect(merged.authorizedDate).toBe("Jan 1, 2025");
    expect(merged.firstSeen).toBe("2025-12-01T00:00:00Z");
    expect(merged.iconUrl).toBe("https://x/icon.png"); // list page stays the source of truth for what it shows
  });

  it("keeps the enriched risk when the list page has no scopes", () => {
    const prev = app({ id: "a", scopes: ["Send email on your behalf"], riskLevel: "high" });
    const merged = mergeApp(prev, app({ id: "a", scopes: [], riskLevel: "unknown" }));
    expect(merged.riskLevel).toBe("high");
  });

  it("takes fresh scopes and risk when the sync did provide them", () => {
    const prev = app({ id: "a", scopes: ["Send email on your behalf"], riskLevel: "high" });
    const merged = mergeApp(prev, app({ id: "a", scopes: ["Local storage"], riskLevel: "medium" }));
    expect(merged.scopes).toEqual(["Local storage"]);
    expect(merged.riskLevel).toBe("medium");
  });

  it("treats empty scopes as real when the source is authoritative (Chrome)", () => {
    const prev = app({ id: "chrome_x", platform: "chrome", scopes: ["Access browser tabs"], riskLevel: "medium" });
    const merged = mergeApp(prev, app({ id: "chrome_x", platform: "chrome", scopes: [], riskLevel: "low" }), { scopesAuthoritative: true });
    expect(merged.scopes).toEqual([]);
    expect(merged.riskLevel).toBe("low");
  });

  it("a re-authorized app becomes active again", () => {
    const merged = mergeApp(app({ id: "a", status: "revoked", notes: "n" }), app({ id: "a", status: "active" }));
    expect(merged.status).toBe("active");
    expect(merged.notes).toBe("n");
  });
});

describe("mergeSync", () => {
  it("regression: a re-sync no longer wipes notes, risk overrides or enrichment", () => {
    const stored = [
      app({ id: "google_slack", name: "Slack", notes: "keep me", riskOverride: true, riskLevel: "high", enrichedAt: "t", scopes: ["See your email"] }),
      app({ id: "github_ci", platform: "github", name: "CI", notes: "other platform" }),
    ];
    const next = mergeSync(stored, [app({ id: "google_slack", name: "Slack" })], "google");
    const slack = next.find(a => a.id === "google_slack")!;
    expect(slack.notes).toBe("keep me");
    expect(slack.riskOverride).toBe(true);
    expect(slack.riskLevel).toBe("high");
    expect(slack.enrichedAt).toBe("t");
    expect(slack.scopes).toEqual(["See your email"]);
    expect(next.find(a => a.id === "github_ci")!.notes).toBe("other platform");
  });

  it("drops apps the platform no longer lists, but keeps revoked history", () => {
    const stored = [
      app({ id: "google_a" }), app({ id: "google_gone" }), app({ id: "google_old", status: "revoked" }),
    ];
    const next = mergeSync(stored, [app({ id: "google_a" })], "google");
    expect(next.map(a => a.id).sort()).toEqual(["google_a", "google_old"]);
  });

  it("keeps stored apps from a list the sync could not read", () => {
    const stored = [
      app({ id: "github_git", platform: "github", kind: "oauth" }),
      app({ id: "github_gone", platform: "github", kind: "oauth" }),
      app({ id: "github_ghapp_vercel", platform: "github", kind: "github-app-authorization", notes: "n" }),
    ];
    const unread = ["github-app-authorization"];
    const next = mergeSync(stored, [app({ id: "github_git", platform: "github", kind: "oauth" })], "github", "",
      { keep: a => !!a.kind && unread.includes(a.kind) });
    expect(next.map(a => a.id).sort()).toEqual(["github_ghapp_vercel", "github_git"]);
    expect(next.find(a => a.id === "github_ghapp_vercel")!.notes).toBe("n");
  });

  it("only touches the synced account", () => {
    const stored = [
      app({ id: "google_a" }),
      app({ id: "google_u1_a", accountIndex: 1, notes: "second account" }),
      app({ id: "google_u1_b", accountIndex: 1 }),
    ];
    const next = mergeSync(stored, [app({ id: "google_c", accountIndex: 0 })], "google", "");
    expect(next.map(a => a.id).sort()).toEqual(["google_c", "google_u1_a", "google_u1_b"]);
    expect(next.find(a => a.id === "google_u1_a")!.notes).toBe("second account");
  });

  it("does not drop anything when the page returns suspiciously few apps", () => {
    const stored = Array.from({ length: 20 }, (_, i) => app({ id: `google_${i}` }));
    const next = mergeSync(stored, [app({ id: "google_0" }), app({ id: "google_1" })], "google");
    expect(next).toHaveLength(20);
  });

  it("uses the stored list it is given, so concurrent edits are not lost", () => {
    // The list as it is *now* (notes added while the scrape was running).
    const current = [app({ id: "google_a", notes: "typed during sync" })];
    const next = mergeSync(current, [app({ id: "google_a" })], "google");
    expect(next[0].notes).toBe("typed during sync");
  });
});

describe("upsertApps / pruneAccounts", () => {
  it("upsert leaves unrelated apps alone", () => {
    const next = upsertApps([app({ id: "a", notes: "x" }), app({ id: "b" })], [app({ id: "a" }), app({ id: "c" })]);
    expect(next.map(a => a.id).sort()).toEqual(["a", "b", "c"]);
    expect(next.find(a => a.id === "a")!.notes).toBe("x");
  });

  it("prunes only the named platform's unconfigured accounts", () => {
    const stored = [
      app({ id: "google_a" }),
      app({ id: "google_u1_a", accountIndex: 1 }),
      app({ id: "google_u2_a", accountIndex: 2 }),
      app({ id: "github_a", platform: "github" }),
    ];
    const next = pruneAccounts(stored, "google", ["u1"]);
    expect(next.map(a => a.id).sort()).toEqual(["github_a", "google_u1_a"]);
  });
});

describe("id collisions", () => {
  it("two different apps whose names slug to the same id are both kept", () => {
    const a = app({ id: "github_foo_bar", name: "Foo Bar", platform: "github" });
    const b = app({ id: "github_foo_bar", name: "Foo-Bar", platform: "github" });
    expect(uniqueIds([a, b]).map(x => x.id)).toEqual(["github_foo_bar", "github_foo_bar_2"]);
    const merged = mergeSync([], [a, b], "github");
    expect(merged.map(x => x.name).sort()).toEqual(["Foo Bar", "Foo-Bar"]);
    expect(new Set(merged.map(x => x.id)).size).toBe(2);
    // and a re-sync keeps the same ids, so notes stay attached
    const again = mergeSync(merged.map(x => x.name === "Foo-Bar" ? { ...x, notes: "mine" } : x), [a, b], "github");
    expect(again.find(x => x.name === "Foo-Bar")!.notes).toBe("mine");
    expect(again).toHaveLength(2);
  });
});
