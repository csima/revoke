import { describe, expect, it } from "vitest";
import { inferRisk, riskFromScopes } from "../../src/lib/risk";

describe("risk", () => {
  it("no permission data is unknown, not low", () => {
    expect(riskFromScopes([])).toBe("unknown");
    expect(riskFromScopes(null)).toBe("unknown");
    expect(riskFromScopes(undefined)).toBe("unknown");
  });
  it("rates apps whose permissions are known", () => {
    expect(riskFromScopes(["Send email on your behalf"])).toBe("high");
    expect(riskFromScopes(["See your calendar"])).toBe("medium");
    expect(riskFromScopes(["Show notifications"])).toBe("low");
  });
  it("inferRisk keeps its meaning for Chrome extensions (empty = no permissions = low)", () => {
    expect(inferRisk([])).toBe("low");
  });
  it("an unrecognised permission is not assumed harmless", () => {
    expect(inferRisk(["Act on your behalf"])).toBe("medium");
    expect(inferRisk(["Access camera"])).toBe("medium");
    expect(inferRisk(["Frobnicate the widgets"])).toBe("medium");
    expect(inferRisk(["Access notifications"])).toBe("medium"); // reading them, not showing them
  });
  it("basic sign-in permissions are low on every platform", () => {
    expect(inferRisk(["Verify your GitHub identity", "Know what resources you can access", "View your email addresses"])).toBe("low");
    expect(inferRisk(["Access user email addresses (read-only)"])).toBe("low");
    expect(inferRisk(["See your primary Google Account email address", "See your personal info, including any personal info you've made publicly available"])).toBe("low");
    expect(inferRisk(["No permissions"])).toBe("low");
    // ...but other people's addresses are not "basic sign-in"
    expect(inferRisk(["See and download your contacts' email addresses"])).toBe("medium");
    // The address bundled with something else is no longer just sign-in.
    expect(inferRisk(["View your email address and calendar events"])).toBe("medium");
    expect(inferRisk(["Read your email address, birthday, location"])).toBe("medium");
    // Changing things is high even when phrased as edit / update / modify.
    expect(inferRisk(["View and edit your events"])).toBe("high");
    expect(inferRisk(["Update your profile"])).toBe("high");
    expect(inferRisk(["Modify your playlists"])).toBe("high");
  });
  it("a GitHub App that can act on your behalf is never low", () => {
    expect(inferRisk(["Verify your GitHub identity", "Know what resources you can access", "Act on your behalf", "View your email addresses"])).toBe("medium");
  });
  it("keywords match whole words, not fragments", () => {
    expect(inferRisk(["Access public repositories"])).toBe("medium"); // "repo" must not match "repositories"
    expect(inferRisk(["Full control of private repositories"])).toBe("high");
    expect(inferRisk(["repo"])).toBe("high");
    expect(inferRisk(["Read and write access to code"])).toBe("high");
  });
  it("'all repositories' widens a medium app to high but does not make a harmless one risky", () => {
    expect(inferRisk(["Read access to code and metadata", "Access to all repositories"])).toBe("high");
    expect(inferRisk(["Read access to code and metadata", "Access to selected repositories only"])).toBe("medium");
    expect(inferRisk(["No permissions", "Access to all repositories"])).toBe("low");
    expect(inferRisk(["No permissions", "No repository access"])).toBe("low");
  });
});
