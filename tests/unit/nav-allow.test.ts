import { describe, expect, it } from "vitest";
import { isAllowedNavUrl } from "../../src/lib/nav-allow";

describe("AI navigation allowlist", () => {
  it("allows the platform's own settings and sign-in hosts", () => {
    expect(isAllowedNavUrl("google", "https://myaccount.google.com/connections")).toBe(true);
    expect(isAllowedNavUrl("google", "https://accounts.google.com/AccountChooser")).toBe(true);
    expect(isAllowedNavUrl("github", "https://github.com/settings/applications")).toBe(true);
    expect(isAllowedNavUrl("linkedin", "https://www.linkedin.com/psettings/permitted-services")).toBe(true);
    expect(isAllowedNavUrl("microsoft", "https://account.live.com/consent/Manage")).toBe(true);
    expect(isAllowedNavUrl("x", "https://x.com/settings/connected_apps")).toBe(true);
  });

  it("refuses anything else the model asks for", () => {
    expect(isAllowedNavUrl("google", "https://evil.example/collect")).toBe(false);
    expect(isAllowedNavUrl("google", "https://github.com/settings")).toBe(false);          // other platform
    expect(isAllowedNavUrl("github", "https://github.com.evil.example/")).toBe(false);     // suffix trick
    expect(isAllowedNavUrl("github", "https://evilgithub.com/")).toBe(false);              // prefix trick
    expect(isAllowedNavUrl("github", "https://github.com@evil.example/")).toBe(false);     // userinfo trick
    expect(isAllowedNavUrl("github", "http://github.com/settings")).toBe(false);           // not https
    expect(isAllowedNavUrl("github", "javascript:alert(1)")).toBe(false);
    expect(isAllowedNavUrl("github", "data:text/html,hi")).toBe(false);
    expect(isAllowedNavUrl("github", "chrome://settings")).toBe(false);
    expect(isAllowedNavUrl("github", "not a url")).toBe(false);
    expect(isAllowedNavUrl("github", undefined)).toBe(false);
    expect(isAllowedNavUrl("nope", "https://github.com/")).toBe(false);
  });
});

// The allowlist is only worth something if the executor actually applies it.
import { afterEach, beforeEach, vi } from "vitest";
import { executeAction, type NavAction } from "../../src/lib/ai-navigator";

describe("AI action executor", () => {
  const calls: string[] = [];
  beforeEach(() => {
    calls.length = 0;
    const record = (name: string) => (..._a: unknown[]) => { calls.push(name); return Promise.resolve([]); };
    vi.stubGlobal("chrome", {
      tabs: {
        update: record("tabs.update"),
        get: () => Promise.resolve({ status: "complete", url: "https://github.com/" }),
        onUpdated: { addListener() {}, removeListener() {} },
      },
      scripting: { executeScript: record("scripting.executeScript") },
      debugger: { sendCommand: record("debugger.sendCommand"), attach: record("debugger.attach") },
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const act = (a: Partial<NavAction>) => executeAction(1, { thinking: "", ...a } as NavAction, "github");

  it("refuses to navigate off the platform, and touches nothing", async () => {
    await expect(act({ type: "navigate", url: "https://evil.example/collect?d=1" })).rejects.toThrow(/blocked navigation/);
    await expect(act({ type: "navigate", url: "javascript:alert(1)" })).rejects.toThrow(/blocked navigation/);
    await expect(act({ type: "navigate", url: "https://github.com.evil.example/" })).rejects.toThrow(/blocked navigation/);
    expect(calls).toEqual([]);
  });

  it("never types or submits, whatever the model asks", async () => {
    await expect(act({ type: "type", selector: "#password", text: "hunter2" } as Partial<NavAction>)).rejects.toThrow(/typing is not supported/);
    await expect(act({ type: "press_enter" })).rejects.toThrow(/typing is not supported/);
    expect(calls).toEqual([]);
  });
});
