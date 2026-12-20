import { test, expect, send, storedApps, fresh, byName } from "./fixtures";
import type { RevokeResult, SyncResult } from "../../src/lib/types";

test.describe.configure({ timeout: 120_000 });

const EXPECTED: Record<string, string[]> = {
  linkedin: ["Zoom", "ZoomInfo"],
  facebook: ["Spotify", "Spotify for Artists"],
  microsoft: ["Outlook", "Outlook Mobile Sync"],
  x: ["Buffer", "Git", "GitHub Desktop"],
  discord: ["Midjourney", "Midjourney Bot", "Spotify"],
};

test.describe("sync against mock platforms", () => {
  for (const [platform, names] of Object.entries(EXPECTED)) {
    test(`${platform}: finds exactly the apps on the page`, async ({ sidePanel, mock }) => {
      await fresh(sidePanel);
      const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform });
      expect(res.error, JSON.stringify(res.debug?.fallbackReason)).toBeFalsy();
      expect(res.needsLogin).toBeFalsy();
      expect(res.synced).toBe(names.length);

      const apps = (await storedApps(sidePanel)).filter(a => a.platform === platform);
      expect(apps.map(a => a.name).sort()).toEqual(names);
      // Stable ids: a second sync updates in place rather than duplicating.
      const ids = apps.map(a => a.id).sort();
      await send(sidePanel, { type: "SYNC_PLATFORM", platform });
      const again = (await storedApps(sidePanel)).filter(a => a.platform === platform);
      expect(again.map(a => a.id).sort()).toEqual(ids);
      expect(mock.revoked).toEqual([]); // syncing never changes anything on the platform
    });
  }
});

test.describe("github: three kinds of grant", () => {
  test("lists OAuth apps, authorized GitHub Apps and installations separately, with permissions", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(6);

    const apps = (await storedApps(sidePanel)).filter(a => a.platform === "github");
    const summary = apps.map(a => `${a.kind}:${a.name}`).sort();
    expect(summary).toEqual([
      "github-app-authorization:Vercel",
      "github-app-installation:Renovate",   // its only link reads "Configure"
      "github-app-installation:Vercel",
      "oauth:Git",
      "oauth:Git Tower",
      "oauth:Vercel",
    ]);
    // Same name in three lists = three distinct entries with distinct ids.
    expect(new Set(byName(apps, "github", "Vercel").map(a => a.id)).size).toBe(3);
    // OAuth ids keep the historical shape so existing notes survive the upgrade.
    expect(apps.find(a => a.kind === "oauth" && a.name === "Git")!.id).toBe("github_git");

    // Each app links to its own page, never the "Review request" link.
    const vercelInstall = apps.find(a => a.kind === "github-app-installation" && a.name === "Vercel")!;
    expect(vercelInstall.revokeUrl).toBe("https://github.com/settings/installations/501");

    // Permissions come from each app's page, so risk is rated rather than unknown.
    const tower = apps.find(a => a.name === "Git Tower")!;
    expect(tower.scopes).toContain("Full control of private repositories");
    expect(tower.riskLevel).toBe("high");
    expect(tower.lastUsed).toBe("Last used within the last week");
    // An installation also records which repositories it reaches.
    expect(vercelInstall.scopes).toEqual(["Read and write access to code and workflows", "Access to selected repositories only"]);
    expect(vercelInstall.riskLevel).toBe("high");
    expect(vercelInstall.authorizedDate).toBe("September 6, 2026");
    // "Act on your behalf" is not a basic sign-in permission: never "low".
    const authz = apps.find(a => a.kind === "github-app-authorization")!;
    expect(authz.scopes).toEqual(["Verify your GitHub identity", "Act on your behalf"]);
    expect(authz.riskLevel).toBe("medium");
    // Read-only, but on every repository: medium widened to high.
    const renovate = apps.find(a => a.name === "Renovate")!;
    expect(renovate.scopes).toEqual(["Read access to metadata", "Access to all repositories"]);
    expect(renovate.riskLevel).toBe("high");
    expect(apps.find(a => a.kind === "oauth" && a.name === "Git")!.riskLevel).toBe("medium");
    expect(apps.every(a => a.accountEmail === "octo-test")).toBe(true);
    expect(mock.revoked).toEqual([]);
  });

  test("a list behind 'Confirm access' is skipped and named; the other lists are read and nothing stored is dropped", async ({ sidePanel, mock }) => {
    const kinds = async () => (await storedApps(sidePanel)).filter(a => a.platform === "github").map(a => `${a.kind}:${a.name}`).sort();
    const others = ["github-app-installation:Renovate", "github-app-installation:Vercel", "oauth:Git", "oauth:Git Tower", "oauth:Vercel"];

    // First sync ever, with "Authorized GitHub Apps" asking to confirm access.
    await fresh(sidePanel);
    mock.githubSudo = true;
    let res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    expect(res.error).toBeFalsy();
    expect(res.needsLogin).toBeFalsy();
    expect(res.synced).toBe(5);
    expect(res.notice).toMatch(/Authorized GitHub Apps not read.*confirm access/i);
    expect(res.noticeUrl).toBe("https://github.com/settings/apps/authorizations");
    expect(await kinds()).toEqual(others);

    // Confirmed: the list is read, and nothing is said about it any more.
    mock.githubSudo = false;
    res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    expect(res.notice).toBeFalsy();
    expect(res.synced).toBe(6);
    expect(await kinds()).toEqual(["github-app-authorization:Vercel", ...others]);
    const authz = (await storedApps(sidePanel)).find(a => a.kind === "github-app-authorization")!;
    await send(sidePanel, { type: "UPDATE_APP", app: { ...authz, notes: "keep me" } });

    // Asked again later (sudo mode lapses after a couple of hours): the app
    // stored from the unread list stays, notes and all, while an app that
    // really left one of the lists that were read is dropped as usual.
    mock.githubSudo = true;
    mock.github.oauth = mock.github.oauth.filter(a => a.name !== "Git Tower");
    res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(4);
    expect(res.notice).toMatch(/Authorized GitHub Apps not read/);
    expect(await kinds()).toEqual(["github-app-authorization:Vercel", ...others.filter(k => k !== "oauth:Git Tower")]);
    const kept = (await storedApps(sidePanel)).find(a => a.id === authz.id)!;
    expect(kept.notes).toBe("keep me");
    expect(kept.status).toBe("active");

    // Revoking that app now says why it cannot, and does nothing.
    const rev = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: kept });
    expect(rev.ok).toBe(false);
    expect(rev.error).toMatch(/confirm access/i);
    expect(mock.revoked).toEqual([]);
  });
});

test.describe("re-sync keeps what the user and enrichment added", () => {
  test("notes, risk override and enrichment survive; vanished apps go; revoked history stays", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    let apps = await storedApps(sidePanel);
    const zoom = byName(apps, "linkedin", "Zoom")[0];
    const zoomInfo = byName(apps, "linkedin", "ZoomInfo")[0];
    expect(zoom.riskLevel).toBe("unknown"); // LinkedIn shows no permissions: unknown, not "low"

    // The user annotates one app and overrides its risk (exactly what the UI sends).
    await send(sidePanel, { type: "UPDATE_APP", app: { id: zoom.id, notes: "keep — used for work calls" } });
    await send(sidePanel, { type: "UPDATE_APP", app: { id: zoom.id, riskLevel: "high", riskOverride: true } });
    // Enrichment-style data and a revoked-history entry already in storage.
    await sidePanel.evaluate(async ([zid, zinfo]) => {
      const { apps } = await chrome.storage.local.get("apps");
      for (const a of apps) {
        if (a.id === zid) { a.enrichedAt = "2026-01-01T00:00:00.000Z"; a.scopes = ["See your profile"]; a.tags = ["work"]; }
      }
      apps.push({ ...apps.find((a: any) => a.id === zinfo), id: "linkedin_old_tool", name: "Old Tool", status: "revoked" });
      await chrome.storage.local.set({ apps });
    }, [zoom.id, zoomInfo.id]);

    // ZoomInfo disappears on the platform; then the user syncs again.
    mock.linkedin = mock.linkedin.filter(a => a.name !== "ZoomInfo");
    const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    expect(res.synced).toBe(1);

    apps = (await storedApps(sidePanel)).filter(a => a.platform === "linkedin");
    const after = byName(apps, "linkedin", "Zoom")[0];
    expect(after.notes).toBe("keep — used for work calls");
    expect(after.riskOverride).toBe(true);
    expect(after.riskLevel).toBe("high");
    expect(after.enrichedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(after.scopes).toEqual(["See your profile"]);
    expect(after.tags).toEqual(["work"]);
    expect(after.firstSeen).toBe(zoom.firstSeen);
    expect(byName(apps, "linkedin", "ZoomInfo")).toHaveLength(0);          // no longer on the platform
    expect(byName(apps, "linkedin", "Old Tool")[0].status).toBe("revoked"); // history kept
  });

  test("an edit made while a sync is running is not overwritten", async ({ sidePanel }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const git = byName(await storedApps(sidePanel), "x", "Git")[0];

    // Start a second sync (takes several seconds) and edit notes in the middle of it.
    const syncing = send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    await sidePanel.waitForTimeout(2500);
    await send(sidePanel, { type: "UPDATE_APP", app: { id: git.id, notes: "typed during sync" } });
    const res = await syncing;
    expect(res.synced).toBe(3);

    const after = byName(await storedApps(sidePanel), "x", "Git")[0];
    expect(after.notes).toBe("typed during sync");
  });
});

test.describe("login walls and unreadable pages", () => {
  test("a signed-out platform asks the user to sign in and leaves stored apps alone", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const before = await storedApps(sidePanel);
    expect(before.filter(a => a.platform === "x")).toHaveLength(3);

    for (const platform of ["x", "github", "linkedin", "discord", "google", "microsoft", "facebook"] as const) {
      mock.loggedOut.add(platform);
    }
    for (const platform of ["x", "github", "linkedin", "discord", "google", "microsoft", "facebook"]) {
      const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform });
      expect(res.needsLogin, `${platform} should report needsLogin`).toBe(true);
      expect(res.loginUrl, platform).toMatch(/^https:\/\//);
      expect(res.synced).toBe(0);
    }
    expect((await storedApps(sidePanel)).filter(a => a.platform === "x")).toHaveLength(3);
  });

  test("a page that lists nothing is an error unless it says it is empty (no guessing, no data loss)", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    mock.blank.add("linkedin"); // a bare shell: no heading, no rows
    const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    expect(res.synced).toBe(0);
    expect(res.needsLogin).toBeFalsy();
    expect(res.error).toMatch(/could not read the linkedin page/i);
    // Nothing stored is dropped.
    expect((await storedApps(sidePanel)).filter(a => a.platform === "linkedin")).toHaveLength(2);

    // The same bare shell with nothing stored is still an error, never "0 apps".
    await fresh(sidePanel);
    const shell = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    expect(shell.synced).toBe(0);
    expect(shell.error).toMatch(/could not read the linkedin page/i);

    // A page that renders and says nothing is connected is a real "0 apps".
    mock.blank.delete("linkedin");
    mock.linkedin = [];
    const empty = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    expect(empty.error).toBeFalsy();
    expect(empty.synced).toBe(0);
  });
});

// The mock's "linkedapps" page mirrors Google's real Linked apps page, where
// no app sits in a <li> and the only icon-bearing <li> is the "View by" bar.
test.describe("google: the Linked apps page", () => {
  test("lists every app link, and nothing from the 'View by' bar or the Google service row", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    mock.googleMarkup = "linkedapps";
    const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(2);
    const apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.map(a => a.name).sort()).toEqual(["Slack", "Slack Importer"]);
    for (const a of apps) expect(a.revokeUrl).toMatch(/\/linkedapps\/overview\/g[12]$/);
  });

  test("revokes the chosen app from its own page", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    mock.googleMarkup = "linkedapps";
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    const target = byName(await storedApps(sidePanel), "google", "Slack")[0];
    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: target });
    expect(res.ok, res.error).toBe(true);
    expect(mock.revoked.map(r => r.name)).toEqual(["Slack"]);
    expect(mock.google[0].apps.map(a => a.name)).toEqual(["Slack Importer"]);
  });
});

test.describe("unknown risk in the UI", () => {
  test("apps without permission data are 'not rated' and can be filtered", async ({ sidePanel }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "chrome" });
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();

    const zoom = sidePanel.locator('[data-testid="app-row"][data-platform="linkedin"][data-app-name="Zoom"]');
    await expect(zoom).toHaveAttribute("data-risk", "unknown");
    await expect(sidePanel.locator('[data-testid="group-unknown"] [data-testid="app-row"][data-app-name="Zoom"]')).toHaveCount(1);

    await sidePanel.getByTestId("risk-filter-unknown").click();
    await expect(sidePanel.locator('[data-testid="app-row"][data-platform="linkedin"]')).toHaveCount(2);
    await expect(sidePanel.locator('[data-testid="app-row"][data-platform="chrome"]')).toHaveCount(0);

    // Filters that hide every app say so, instead of suggesting a sync.
    await sidePanel.getByTestId("search-input").fill("no such app");
    await expect(sidePanel.getByTestId("empty-state")).toHaveAttribute("data-reason", "filtered");
    await expect(sidePanel.getByTestId("empty-state")).toContainText("No apps match your filters");
    await expect(sidePanel.getByTestId("empty-state-text")).toContainText(/apps? (is|are) hidden by your search or filters/);
    await sidePanel.getByTestId("search-input").fill("");
    await expect(sidePanel.getByTestId("empty-state")).toHaveCount(0);

    // Known-risk apps sort above unknown ones.
    await sidePanel.getByTestId("risk-filter-unknown").click();
    await expect(sidePanel.getByTestId("risk-filter-unknown")).toHaveAttribute("aria-pressed", "false");
    const risks = await sidePanel.locator('[data-testid="app-row"]').evaluateAll(els => els.map(e => e.getAttribute("data-risk")));
    const order: Record<string, number> = { high: 0, medium: 1, unknown: 2, low: 3 };
    expect(risks.map(r => order[r!])).toEqual([...risks.map(r => order[r!])].sort((a, b) => a - b));

    // The detail screen explains it and lets the user rate the app.
    await zoom.click();
    await expect(sidePanel.getByTestId("risk-pill")).toHaveAttribute("data-level", "unknown");
    await expect(sidePanel.getByTestId("risk-unknown-hint")).toBeVisible();
    await sidePanel.getByTestId("risk-set-medium").click();
    await sidePanel.getByTestId("detail-close").click();
    await expect(zoom).toHaveAttribute("data-risk", "medium");
    const stored = byName(await storedApps(sidePanel), "linkedin", "Zoom")[0];
    expect(stored.riskOverride).toBe(true);

    // A manual level is marked as such and can be handed back to the automatic rating.
    await zoom.click();
    await expect(sidePanel.getByTestId("risk-manual-hint")).toBeVisible();
    await sidePanel.getByTestId("risk-set-auto").click();
    await expect(sidePanel.getByTestId("risk-manual-hint")).toHaveCount(0);
    // The screen itself follows: pill back to "unknown", with the explanation.
    await expect(sidePanel.getByTestId("detail-risk")).toHaveAttribute("data-risk", "unknown");
    await expect(sidePanel.getByTestId("risk-unknown-hint")).toBeVisible();
    await expect.poll(async () => byName(await storedApps(sidePanel), "linkedin", "Zoom")[0].riskOverride).toBe(false);
    expect(byName(await storedApps(sidePanel), "linkedin", "Zoom")[0].riskLevel).toBe("unknown");

    // Both changes are in the activity log, newest first.
    const riskLog = (await send<{ action: string; appName: string; detail?: string }[]>(sidePanel, { type: "GET_AUDIT_LOG" }))
      .filter(e => e.action === "risk" && e.appName === "Zoom").map(e => e.detail);
    expect(riskLog).toEqual(["Risk level back to the automatic rating", "Marked as medium risk"]);

    // Cancelling a note edit discards the draft instead of showing it as saved.
    await sidePanel.getByTestId("detail-notes").fill("unsaved draft");
    await sidePanel.getByTestId("detail-notes-cancel").click();
    await expect(sidePanel.getByTestId("detail-notes")).toHaveValue("");
    expect(byName(await storedApps(sidePanel), "linkedin", "Zoom")[0].notes ?? "").toBe("");

    // A saved note is stored and still there when the app is opened again.
    await sidePanel.getByTestId("detail-notes").fill("set up by the sales team");
    await sidePanel.getByTestId("detail-notes-save").click();
    await expect.poll(async () => byName(await storedApps(sidePanel), "linkedin", "Zoom")[0].notes).toBe("set up by the sales team");
    await sidePanel.getByTestId("detail-close").click();
    await zoom.click();
    await expect(sidePanel.getByTestId("detail-notes")).toHaveValue("set up by the sales team");
    await sidePanel.getByTestId("detail-close").click();
    await expect(zoom).toHaveAttribute("data-risk", "unknown");
  });
});
