import { test, expect, send, storedApps, fresh, byName, getStorage, setStorage } from "./fixtures";
import type { AppEntry, RevokeResult } from "../../src/lib/types";
import type { MockState } from "./platforms";

test.describe.configure({ timeout: 180_000 });

// Each platform is seeded with two apps where one name is a prefix of the
// other, and the LONGER one comes first on the page. Matching by substring
// (the old behaviour) would revoke the wrong app in every one of these.
const CASES: Array<{ platform: string; target: string; lookalike: string; remaining: (m: MockState) => string[] }> = [
  { platform: "linkedin",  target: "Zoom",       lookalike: "ZoomInfo",            remaining: m => m.linkedin.map(a => a.name) },
  { platform: "x",         target: "Git",        lookalike: "GitHub Desktop",      remaining: m => m.x.map(a => a.name) },
  { platform: "discord",   target: "Midjourney", lookalike: "Midjourney Bot",      remaining: m => m.discord.map(a => a.name) },
  { platform: "facebook",  target: "Spotify",    lookalike: "Spotify for Artists", remaining: m => m.facebook.map(a => a.name) },
  { platform: "microsoft", target: "Outlook",    lookalike: "Outlook Mobile Sync", remaining: m => m.microsoft.map(a => a.name) },
  { platform: "github",    target: "Git",        lookalike: "Git Tower",           remaining: m => m.github.oauth.map(a => a.name) },
  { platform: "google",    target: "Slack",      lookalike: "Slack Importer",      remaining: m => m.google[0].apps.map(a => a.name) },
];

/** One synced app per platform to aim a revoke at (every default list has at least two apps). */
const TARGETS: Array<[platform: string, name: string]> = [
  ["google", "Slack"], ["github", "Git"], ["linkedin", "Zoom"], ["facebook", "Spotify"],
  ["microsoft", "Outlook"], ["x", "Buffer"], ["discord", "Spotify"],
];
const pick = (apps: AppEntry[], platform: string, name: string) =>
  byName(apps, platform, name).find(a => !a.kind || a.kind === "oauth")!;

test.describe("revoke removes exactly the chosen app", () => {
  for (const c of CASES) {
    test(`${c.platform}: revoking "${c.target}" leaves "${c.lookalike}" alone`, async ({ sidePanel, mock }) => {
      await fresh(sidePanel);
      await send(sidePanel, { type: "SYNC_PLATFORM", platform: c.platform });
      const apps = await storedApps(sidePanel);
      const target = byName(apps, c.platform, c.target).find(a => !a.kind || a.kind === "oauth")!;
      expect(target, "target should be synced").toBeTruthy();

      const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: target });
      expect(res.ok, res.error).toBe(true);

      // On the platform: exactly one revoke, of exactly the chosen app.
      expect(mock.revoked.map(r => r.name)).toEqual([c.target]);
      expect(c.remaining(mock)).toContain(c.lookalike);
      expect(c.remaining(mock)).not.toContain(c.target);

      // In Revoke: the target is marked revoked, the lookalike is still active.
      const after = await storedApps(sidePanel);
      expect(after.find(a => a.id === target.id)!.status).toBe("revoked");
      expect(byName(after, c.platform, c.lookalike)[0].status).toBe("active");
      const { auditLog } = await getStorage<{ auditLog: any[] }>(sidePanel, "auditLog");
      expect(auditLog[0]).toMatchObject({ action: "revoke", platform: c.platform, appName: c.target });
    });
  }

  test("github: uninstalling an installed app does not revoke the same-named OAuth app or authorization", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    const apps = await storedApps(sidePanel);
    const install = apps.find(a => a.platform === "github" && a.name === "Vercel" && a.kind === "github-app-installation")!;

    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: install });
    expect(res.ok, res.error).toBe(true);
    expect(mock.revoked).toEqual([{ platform: "github", name: "Vercel", list: "installations" }]); // not suspended, not the others
    expect(mock.github.oauth.map(a => a.name)).toContain("Vercel");
    expect(mock.github.authorizations.map(a => a.name)).toContain("Vercel");
    expect(mock.github.installations.map(a => a.name)).toEqual(["Renovate"]);

    const after = await storedApps(sidePanel);
    const vercel = byName(after, "github", "Vercel");
    expect(vercel.find(a => a.kind === "github-app-installation")!.status).toBe("revoked");
    expect(vercel.find(a => a.kind === "oauth")!.status).toBe("active");
    expect(vercel.find(a => a.kind === "github-app-authorization")!.status).toBe("active");

    // And an authorization is revoked from its own list.
    const authz = vercel.find(a => a.kind === "github-app-authorization")!;
    const res2 = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: authz });
    expect(res2.ok, res2.error).toBe(true);
    expect(mock.revoked[1]).toEqual({ platform: "github", name: "Vercel", list: "authorizations" });
    expect(mock.github.oauth.map(a => a.name)).toContain("Vercel");
  });
});

test.describe("revoke never reports success it cannot verify", () => {
  for (const [platform, name] of TARGETS) {
    test(`${platform}: signed out, ignored by the platform, or unreadable — never "revoked"`, async ({ sidePanel, mock }) => {
      test.setTimeout(300_000);
      await fresh(sidePanel);
      await send(sidePanel, { type: "SYNC_PLATFORM", platform });
      const app = pick(await storedApps(sidePanel), platform, name);
      expect(app, "target should be synced").toBeTruthy();
      const status = async () => (await storedApps(sidePanel)).find(a => a.id === app.id)!.status;
      const key = platform as any;

      // 1) Signed out: ask the user to sign in.
      mock.loggedOut.add(key);
      let res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
      expect(res.ok, "must not claim success while signed out").toBe(false);
      expect(res.error).toMatch(/sign in/i);
      expect(await status()).toBe("active");
      mock.loggedOut.delete(key);

      // 2) The list did not render: a failure, not "already removed".
      mock.blank.add(key);
      res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
      expect(res.ok, `blank list must not count as removed (${res.detail})`).toBe(false);
      expect(await status()).toBe("active");
      mock.blank.delete(key);

      // 3) The platform accepts the click but does nothing: the app is still
      //    listed afterwards, so the revoke failed.
      mock.noop.add(key);
      res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
      expect(mock.ignored.length, "the fixture should have received the revoke click").toBeGreaterThan(0);
      expect(res.ok, `a revoke with no effect must fail (${res.detail})`).toBe(false);
      expect(res.error).toMatch(/still present/i);
      expect(await status()).toBe("active");

      // 4) Same, and the list page then renders completely — headings and all
      //    — but without any rows. Several apps were listed before, so an
      //    empty list cannot be the result of this revoke: it proves nothing.
      mock.rowlessAfterRevoke.add(key);
      res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
      expect(res.ok, `an empty list after the revoke is not "verified gone" (${res.detail})`).toBe(false);
      expect(res.error).toMatch(/could not verify|did not load|could not read/i);
      expect(await status()).toBe("active");

      expect(mock.revoked).toEqual([]);
    });
  }

  test("x: an app that is genuinely gone (others still listed) is recorded as already removed", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const app = byName(await storedApps(sidePanel), "x", "Buffer")[0];
    mock.blank.add("x");
    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/could not read the app list/i);

    mock.blank.delete("x");
    mock.x = mock.x.filter(a => a.name !== "Buffer");
    const res2 = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(res2.ok, res2.error).toBe(true);
    expect(res2.detail).toMatch(/already removed/i);
    expect(mock.revoked).toEqual([]);
  });

});

test.describe("revoke: remaining paths", () => {
  test("github: a record synced before kinds existed is revoked from the OAuth list", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    // What an upgraded install has in storage: same id, no `kind`.
    const apps = (await storedApps(sidePanel)).map(a => {
      if (a.id !== "github_git") return a;
      const { kind: _kind, ...legacy } = a;
      return legacy as AppEntry;
    });
    await setStorage(sidePanel, { apps });
    const legacy = apps.find(a => a.id === "github_git")!;
    expect(legacy.kind).toBeUndefined();

    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: legacy });
    expect(res.ok, res.error).toBe(true);
    expect(mock.revoked).toEqual([{ platform: "github", name: "Git", list: "oauth" }]);
    expect(mock.github.oauth.map(a => a.name)).toEqual(["Git Tower", "Vercel"]);
  });

  test("github: a record without a kind is never matched against installed apps", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    // "Renovate" exists only as an installed GitHub App. A kind-less record of
    // that name must not uninstall it.
    const synced = (await storedApps(sidePanel)).find(a => a.platform === "github" && a.name === "Renovate")!;
    expect(synced.kind).toBe("github-app-installation");
    const { kind: _kind, ...legacy } = synced;
    await setStorage(sidePanel, { apps: (await storedApps(sidePanel)).map(a => a.id === synced.id ? legacy : a) });

    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: legacy });
    expect(res.ok, res.detail).toBe(false);
    expect(res.error).toMatch(/not found/i);
    expect(mock.revoked).toEqual([]);
    expect(mock.github.installations.map(a => a.name)).toEqual(["Vercel", "Renovate"]);
    expect((await storedApps(sidePanel)).find(a => a.id === synced.id)!.status).toBe("active");
  });

  test("github: refuses to act when the app's link opens a different app's page", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "github" });
    const app = pick(await storedApps(sidePanel), "github", "Git");
    mock.githubWrongDetail = true; // every detail link now shows another app, with its own Revoke button
    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(res.ok, res.detail).toBe(false);
    expect(res.error).toMatch(/not "Git"/);
    expect(mock.revoked).toEqual([]);
    expect(mock.github.oauth.map(a => a.name)).toEqual(["Git Tower", "Git", "Vercel"]);
    expect((await storedApps(sidePanel)).find(a => a.id === app.id)!.status).toBe("active");
  });

  test("x: a row with its own Revoke button revokes that app and no other", async ({ sidePanel, mock }) => {
    // The inline row sits between two link rows whose names contain its name.
    mock.x = [
      { id: "9001", name: "GitHub Desktop" },
      { id: "9005", name: "Hubspot", inline: true }, // the longer look-alike comes first
      { id: "9004", name: "Hub", inline: true },
      { id: "9002", name: "Git" },
    ];
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const apps = await storedApps(sidePanel);
    expect(apps.filter(a => a.platform === "x").map(a => a.name).sort()).toEqual(["Git", "GitHub Desktop", "Hub", "Hubspot"]);

    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: byName(apps, "x", "Hub")[0] });
    expect(res.ok, res.error).toBe(true);
    expect(mock.revoked.map(r => r.name)).toEqual(["Hub"]);
    expect(mock.x.map(a => a.name)).toEqual(["GitHub Desktop", "Hubspot", "Git"]);
  });

  test("x: a hidden, stale confirmation sheet is never clicked", async ({ sidePanel, mock }) => {
    mock.x = [{ id: "9001", name: "GitHub Desktop" }, { id: "9004", name: "Hub", inline: true }];
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const app = byName(await storedApps(sidePanel), "x", "Hub")[0];
    // Hub's own button now opens nothing, and the page holds a hidden sheet
    // whose confirm button would revoke "GitHub Desktop".
    mock.xStaleSheet = true;
    const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(res.ok, res.detail).toBe(false);
    expect(res.error).toMatch(/still present/i);
    expect(mock.revoked).toEqual([]);
    expect(mock.x.map(a => a.name)).toEqual(["GitHub Desktop", "Hub"]);
  });
});

test.describe("revoke confirmation in the side panel", () => {
  test("nothing is sent to the platform until the user confirms; Cancel does nothing", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();
    const visitedBefore = mock.visited.length;

    const row = sidePanel.locator('[data-testid="app-row"][data-app-name="Zoom"]');
    const dialog = sidePanel.getByTestId("revoke-confirm");

    // A double-click on "Revoke access" must not confirm: the sheet's red
    // button appears right under the pointer. Click the button and, 50 ms
    // later, the confirm button — as the second click of a double-click would.
    await row.click();
    await sidePanel.getByTestId("detail-revoke").waitFor();
    const armedAtSecondClick = await sidePanel.evaluate(async () => {
      (document.querySelector('[data-testid="detail-revoke"]') as HTMLElement).click();
      await new Promise(res => setTimeout(res, 50));
      const ok = document.querySelector('[data-testid="revoke-confirm-ok"]') as HTMLButtonElement | null;
      if (!ok) return "no dialog";
      const armed = ok.getAttribute("data-armed");
      ok.click();
      ok.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      return armed;
    });
    expect(armedAtSecondClick).toBe("false");
    await sidePanel.waitForTimeout(1500);
    await expect(dialog).toBeVisible();                                   // still asking
    await expect(sidePanel.getByTestId("revoke-overlay")).toHaveCount(0); // nothing started
    expect(mock.revoked).toEqual([]);
    expect(mock.visited.length).toBe(visitedBefore);
    await expect(sidePanel.getByTestId("revoke-confirm-ok")).toHaveAttribute("data-armed", "true");

    // Escape cancels.
    await sidePanel.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(mock.revoked).toEqual([]);

    await sidePanel.getByTestId("detail-revoke").click();

    // The dialog names exactly what will be revoked.
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("revoke-confirm-item")).toHaveCount(1);
    await expect(dialog.getByTestId("revoke-confirm-item")).toHaveAttribute("data-app-name", "Zoom");
    await expect(sidePanel.getByTestId("revoke-overlay")).toHaveCount(0);

    await sidePanel.getByTestId("revoke-confirm-cancel").click();
    await expect(dialog).toHaveCount(0);
    await sidePanel.waitForTimeout(1500);
    expect(mock.revoked).toEqual([]);
    expect(mock.visited.length).toBe(visitedBefore); // no platform page was even opened
    await expect(row).toHaveAttribute("data-status", "active");

    // Confirming runs the revoke and shows progress.
    await sidePanel.getByTestId("detail-revoke").click();
    await sidePanel.getByTestId("revoke-confirm-ok").click();
    const overlay = sidePanel.getByTestId("revoke-overlay");
    await expect(overlay).toHaveAttribute("data-all-done", "true", { timeout: 60_000 });
    await sidePanel.getByTestId("revoke-done").click();
    expect(mock.revoked.map(r => r.name)).toEqual(["Zoom"]);
    await expect(row).toHaveAttribute("data-status", "revoked");
    await expect(sidePanel.locator('[data-testid="app-row"][data-app-name="ZoomInfo"]')).toHaveAttribute("data-status", "active");
  });

  test("the detail screen and reviewing a group go through the same confirmation", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "linkedin" });
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();

    // Detail screen button.
    await sidePanel.locator('[data-testid="app-row"][data-app-name="ZoomInfo"]').click();
    await sidePanel.getByTestId("detail-revoke").click();
    await expect(sidePanel.getByTestId("revoke-confirm-item")).toHaveAttribute("data-app-name", "ZoomInfo");
    await sidePanel.getByTestId("revoke-confirm-cancel").click();
    await sidePanel.getByTestId("detail-close").click();

    // Reviewing a group: every app in it is listed by name.
    await sidePanel.getByTestId("group-review-unknown").click();
    const names = await sidePanel.getByTestId("revoke-confirm-item").evaluateAll(els => els.map(e => e.getAttribute("data-app-name")).sort());
    expect(names).toEqual(["Zoom", "ZoomInfo"]);

    // Unticking every app leaves nothing to confirm.
    for (const name of ["Zoom", "ZoomInfo"]) {
      await sidePanel.locator(`[data-testid="revoke-confirm-item"][data-app-name="${name}"]`).getByTestId("revoke-confirm-pick").uncheck();
    }
    await expect(sidePanel.getByTestId("revoke-confirm-ok")).toBeDisabled();
    await sidePanel.getByTestId("revoke-confirm-cancel").click();
    await sidePanel.waitForTimeout(1000);
    expect(mock.revoked).toEqual([]);

    // An unticked app is left alone: only what is still ticked is revoked.
    await sidePanel.getByTestId("group-review-unknown").click();
    await sidePanel.locator('[data-testid="revoke-confirm-item"][data-app-name="ZoomInfo"]').getByTestId("revoke-confirm-pick").uncheck();
    await sidePanel.getByTestId("revoke-confirm-ok").click();
    await expect(sidePanel.getByTestId("revoke-overlay")).toHaveAttribute("data-all-done", "true", { timeout: 120_000 });
    await sidePanel.getByTestId("revoke-done").click();
    expect(mock.revoked.map(r => r.name)).toEqual(["Zoom"]);
    await expect(sidePanel.locator('[data-testid="app-row"][data-app-name="ZoomInfo"]')).toHaveAttribute("data-status", "active");

    // Confirming with everything ticked revokes exactly the listed apps, each once.
    await sidePanel.locator('[data-testid="app-row"][data-app-name="ZoomInfo"]').click();
    await sidePanel.getByTestId("detail-revoke").click();
    await sidePanel.getByTestId("revoke-confirm-ok").click();
    await expect(sidePanel.getByTestId("revoke-overlay")).toHaveAttribute("data-all-done", "true", { timeout: 120_000 });
    expect(mock.revoked.map(r => r.name).sort()).toEqual(["Zoom", "ZoomInfo"]);
    expect(mock.linkedin).toEqual([]);
  });
});
