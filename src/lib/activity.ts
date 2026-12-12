import type { AuditEntry } from "./types";

export type ActivityKind = "revoke" | "sync" | "change";

export function activityKind(entry: Pick<AuditEntry, "action">): ActivityKind {
  if (entry.action === "revoke") return "revoke";
  if (entry.action === "sync") return "sync";
  return "change";
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Today", "Yesterday", or a short date such as "Mon 7 Dec". */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/** Entries grouped by calendar day, keeping the order they are stored in (newest first). */
export function groupByDay<T extends { timestamp: string }>(entries: T[], now: Date = new Date()): { label: string; entries: T[] }[] {
  const groups: { label: string; entries: T[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.timestamp, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.entries.push(e);
    else groups.push({ label, entries: [e] });
  }
  return groups;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  const mins = Math.max(0, Math.floor((now.getTime() - t) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The number of apps a sync entry reports, when its detail carries one. */
export function syncedCount(detail: string | undefined): number | null {
  const m = /Synced (\d+) apps?/.exec(detail || "");
  return m ? Number(m[1]) : null;
}
