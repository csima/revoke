import { useMemo, useState } from "react";
import type { AuditEntry } from "../lib/types";
import { activityKind, groupByDay, syncedCount, type ActivityKind } from "../lib/activity";
import { PlatformIcon, platformLabel, plural } from "./shared";

const FILTERS: { key: "all" | ActivityKind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "revoke", label: "Revokes" },
  { key: "sync", label: "Syncs" },
  { key: "change", label: "Changes" },
];

const DOT: Record<ActivityKind, string> = { revoke: "var(--danger)", sync: "var(--quiet)", change: "var(--warn)" };

function describe(entry: AuditEntry): { title: string; sub: string } {
  const platform = platformLabel(entry.platform);
  const kind = activityKind(entry);
  if (kind === "sync") {
    const n = syncedCount(entry.detail);
    const account = /\(([^()\s]+@[^()\s]+)\)/.exec(entry.detail || "")?.[1];
    return { title: `Synced ${platform}`, sub: [n == null ? entry.detail || "" : `${plural(n, "app")} found`, account].filter(Boolean).join(" · ") };
  }
  if (kind === "revoke") return { title: `Revoked ${entry.appName}`, sub: [platform, entry.detail].filter(Boolean).join(" · ") };
  return { title: entry.appName, sub: [platform, entry.detail].filter(Boolean).join(" · ") };
}

export function ActivityView({ entries }: { entries: AuditEntry[] }) {
  const [filter, setFilter] = useState<"all" | ActivityKind>("all");
  const shown = useMemo(() => (filter === "all" ? entries : entries.filter(e => activityKind(e) === filter)), [entries, filter]);
  const days = useMemo(() => groupByDay(shown), [shown]);

  return (
    <div className="view" data-testid="activity-view">
      <div className="screen-top" style={{ paddingTop: 20, paddingBottom: 12 }}>
        <div className="stack" style={{ gap: 4 }}>
          <h1 className="h1">Activity</h1>
          <p className="sub">Everything Revoke has done for you. Kept in this browser only.</p>
        </div>
        <div className="filters" role="group" aria-label="Show">
          {FILTERS.map(f => (
            <button key={f.key} type="button" className="chip" data-testid={`activity-filter-${f.key}`}
              aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>
          ))}
        </div>
      </div>

      <div className="scroll" style={{ borderTop: "1px solid var(--line)" }}>
        {days.length === 0 ? (
          <p className="sub" data-testid="activity-empty" style={{ padding: "24px 16px" }}>
            {entries.length === 0 ? "Nothing yet. Sync a platform and it will show up here." : "Nothing of this kind yet."}
          </p>
        ) : days.map(day => (
          <section key={day.label}>
            <div className="group-head"><h2 className="label">{day.label}</h2></div>
            {day.entries.map((entry, i) => {
              const { title, sub } = describe(entry);
              const kind = activityKind(entry);
              return (
                <div key={`${entry.id}-${i}`} className="row" data-testid="activity-row" data-kind={kind} style={{ cursor: "default" }}>
                  <span className="dot" aria-hidden style={{ background: DOT[kind] }} />
                  <span className="grow stack" style={{ gap: 2 }}>
                    <span className="row-title clip">{title}</span>
                    <span className="small clip" title={sub}>{sub}</span>
                  </span>
                  <span className="row-meta num">
                    <PlatformIcon platform={entry.platform} size={13} />
                    {new Date(entry.timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                  </span>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
