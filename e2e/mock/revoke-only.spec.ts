import { test, expect, send, storedApps, fresh, byName } from "./fixtures";
import type { AppEntry, RevokeResult } from "../../src/lib/types";
import type { MockState } from "./platforms";

test.describe.configure({ timeout: 600_000 });

// The hardest case for "verified gone": the app is the only one on the
// platform, so a successful revoke leaves an empty list — which is also what a
// page that failed to load, or has not finished loading, looks like. An empty
// list only counts when the list page positively rendered and stays empty on
// a second, patient read.
const ONLY: Array<{ platform: string; name: string; seed: (m: MockState) => void; left: (m: MockState) => number; more: boolean }> = [
  { platform: "google",    name: "Slack",   more: false, seed: m => { m.google[0].apps = [{ id: "g1", name: "Slack", scopes: ["See your primary Google Account email address"] }]; }, left: m => m.google[0].apps.length },
  { platform: "github",    name: "Git",     more: true,  seed: m => { m.github.oauth = [{ id: "Ov23liAAAAAAAAAAAAAA", name: "Git", scopes: ["Read all user profile data"] }]; }, left: m => m.github.oauth.length },
  { platform: "linkedin",  name: "Zoom",    more: false, seed: m => { m.linkedin = [{ id: "l2", name: "Zoom" }]; }, left: m => m.linkedin.length },
  { platform: "facebook",  name: "Spotify", more: false, seed: m => { m.facebook = [{ id: "f2", name: "Spotify" }]; }, left: m => m.facebook.length },
  { platform: "microsoft", name: "Outlook", more: true,  seed: m => { m.microsoft = [{ id: "m2", name: "Outlook", scopes: ["Read your profile"] }]; }, left: m => m.microsoft.length },
  { platform: "x",         name: "Buffer",  more: true,  seed: m => { m.x = [{ id: "9003", name: "Buffer" }]; }, left: m => m.x.length },
  { platform: "discord",   name: "Spotify", more: false, seed: m => { m.discord = [{ id: "d3", name: "Spotify" }]; }, left: m => m.discord.length },
];
const pick = (apps: AppEntry[], platform: string, name: string) =>
  byName(apps, platform, name).find(a => !a.kind || a.kind === "oauth")!;
const unverified = (res: RevokeResult, why: string) => {
  expect(res.ok, `${why} (${res.detail})`).toBe(false);
  expect(res.error).toMatch(/could not verify|did not load|could not read/i);
};

test.describe("revoking the only app on a platform", () => {
  for (const c of ONLY) {
    test(`${c.platform}: an empty list counts only when the page really rendered and stays empty`, async ({ sidePanel, mock }) => {
      const key = c.platform as any;
      c.seed(mock);
      await fresh(sidePanel);
      await send(sidePanel, { type: "SYNC_PLATFORM", platform: c.platform });
      const app = pick(await storedApps(sidePanel), c.platform, c.name);
      expect(app, "target should be synced").toBeTruthy();
      expect((await storedApps(sidePanel)).filter(a => a.platform === c.platform && (!a.kind || a.kind === "oauth")).length).toBe(1);
      const status = async () => (await storedApps(sidePanel)).find(a => a.id === app.id)!.status;
      let ignored = 0;
      const revokeIgnored = async () => {
        const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
        expect(mock.ignored.length, "the fixture should have received the revoke click").toBe(++ignored);
        expect(c.left(mock)).toBe(1);
        return res;
      };
      mock.noop.add(key); // the platform ignores every revoke until told otherwise

      // 1) The list then fails to render at all (a bare shell).
      mock.blankAfterRevoke.add(key);
      unverified(await revokeIgnored(), "an unrendered page is not an empty list");
      expect(await status()).toBe("active");

      // 2) The list page renders its heading and an error message.
      mock.blank.delete(key); // readable again until the next revoke attempt
      mock.blankShowsError = true;
      unverified(await revokeIgnored(), "an error page is not an empty list");
      expect(await status()).toBe("active");
      mock.blankShowsError = false;
      mock.blankAfterRevoke.delete(key);
      mock.blank.delete(key);

      if (c.platform !== "github") {
        // 3) The list page renders completely, with no loading indicator, and
        //    its rows only arrive 20 seconds later (GitHub's lists are read
        //    from server-rendered HTML, so this cannot happen there).
        mock.slowRows = { ms: 20_000, indicator: false };
        mock.slowAfterRevoke.add(key);
        const res = await revokeIgnored();
        expect(res.ok, `a list that is still loading is not an empty list (${res.detail})`).toBe(false);
        // Readers that wait for the rows see the app again; readers that only
        // accept a list with rows or an explicit "no apps" statement (LinkedIn,
        // Facebook) give up on the half-rendered page first. Neither is a success.
        expect(res.error).toMatch(/still present|did not load afterwards/i);
        expect(await status()).toBe("active");
        mock.slowAfterRevoke.delete(key);
        mock.slow.delete(key);
      }

      if (c.more) {
        // 4) The list URL now lands on another page that has headings and
        //    (naturally) no apps.
        mock.bounceAfterRevoke.add(key);
        unverified(await revokeIgnored(), "some other page is not the app list");
        expect(await status()).toBe("active");
        mock.bounceAfterRevoke.delete(key);
        mock.bounce.delete(key);
        mock.noop.delete(key);

        // 5) The revoke goes through, then the connection drops: nothing can be
        //    read back, so nothing is claimed.
        mock.downAfterRevoke.add(key);
        const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
        expect(mock.revoked.map(r => r.name)).toEqual([c.name]);
        unverified(res, "a page that cannot be read is not an empty list");
        expect(await status()).toBe("active");
        mock.downAfterRevoke.delete(key);
        mock.down.delete(key);
        mock.revoked.length = 0;
        c.seed(mock); // connected again, as if re-authorized
      }
      mock.noop.delete(key);

      // 6) A real revoke: the list page renders, empty, and stays empty.
      const res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
      expect(res.ok, res.error).toBe(true);
      expect(res.detail).toMatch(/only app/i);
      expect(mock.revoked.map(r => r.name)).toEqual([c.name]);
      expect(c.left(mock)).toBe(0);
      expect(await status()).toBe("revoked");
    });
  }

  test("x: a visible loading indicator, or a page that stops answering, is not an empty list", async ({ sidePanel, mock }) => {
    mock.x = [{ id: "9003", name: "Buffer" }];
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "x" });
    const app = byName(await storedApps(sidePanel), "x", "Buffer")[0];
    const status = async () => (await storedApps(sidePanel)).find(a => a.id === app.id)!.status;
    mock.noop.add("x");

    // The page shows its heading and a progress indicator; the rows never come.
    mock.slowRows = { ms: 3_600_000, indicator: true };
    mock.slowAfterRevoke.add("x");
    let res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(mock.ignored.length).toBe(1);
    unverified(res, "a page that says it is loading is not an empty list");
    expect(await status()).toBe("active");
    mock.slowAfterRevoke.delete("x");
    mock.slow.delete("x");

    // The page renders complete and empty, then goes away 15 s after each
    // load — while the second, patient read is still watching it. The last
    // read counts, not the earlier good-looking one.
    mock.vanishMs = 15_000;
    mock.rowlessAfterRevoke.add("x");
    res = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app });
    expect(mock.ignored.length).toBe(2);
    unverified(res, "a page that can no longer be read is not an empty list");
    expect(await status()).toBe("active");
    expect(mock.x.map(a => a.name)).toEqual(["Buffer"]);
  });
});
