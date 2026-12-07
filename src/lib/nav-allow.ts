// Hosts the AI navigator may send a tab to, per platform. The model's
// "navigate" action is driven by screenshots of pages whose content (for
// example app names) is attacker-influenced, so its URLs are never trusted:
// anything outside the platform's own settings/sign-in hosts is refused.
const NAV_HOSTS: Record<string, string[]> = {
  google: ["myaccount.google.com", "accounts.google.com"],
  github: ["github.com"],
  linkedin: ["linkedin.com"],
  facebook: ["facebook.com"],
  microsoft: ["account.live.com", "login.live.com", "login.microsoftonline.com", "account.microsoft.com"],
  x: ["x.com", "twitter.com"],
  discord: ["discord.com"],
};

export function isAllowedNavUrl(platform: string, url: string | undefined | null): boolean {
  if (!url) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return (NAV_HOSTS[platform] || []).some(h => host === h || host.endsWith(`.${h}`));
}
