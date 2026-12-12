import { describe, expect, it } from "vitest";
import { activityKind, dayLabel, groupByDay, syncedCount, timeAgo } from "../../src/lib/activity";

const now = new Date(2026, 11, 12, 14, 30);
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).toISOString();

describe("activity", () => {
  it("sorts an audit action into revoke, sync or change", () => {
    expect(activityKind({ action: "revoke" })).toBe("revoke");
    expect(activityKind({ action: "sync" })).toBe("sync");
    expect(activityKind({ action: "risk" })).toBe("change");
    expect(activityKind({ action: "something-new" })).toBe("change");
  });
  it("labels days by the calendar, not by 24-hour distance", () => {
    expect(dayLabel(at(2026, 11, 12, 0, 5), now)).toBe("Today");
    expect(dayLabel(at(2026, 11, 11, 23, 55), now)).toBe("Yesterday");
    expect(dayLabel(at(2026, 11, 7), now)).not.toMatch(/Today|Yesterday/);
    expect(dayLabel("not a date", now)).toBe("Earlier");
  });
  it("groups consecutive entries of one day and keeps their order", () => {
    const entries = [
      { id: 4, timestamp: at(2026, 11, 12, 14, 3) },
      { id: 3, timestamp: at(2026, 11, 12, 9, 0) },
      { id: 2, timestamp: at(2026, 11, 11, 18, 0) },
      { id: 1, timestamp: at(2026, 11, 7, 8, 0) },
    ];
    const groups = groupByDay(entries, now);
    expect(groups.map(g => g.label).slice(0, 2)).toEqual(["Today", "Yesterday"]);
    expect(groups.map(g => g.entries.map(e => e.id))).toEqual([[4, 3], [2], [1]]);
    expect(groupByDay([], now)).toEqual([]);
  });
  it("says how long ago something happened", () => {
    expect(timeAgo(at(2026, 11, 12, 14, 30), now)).toBe("just now");
    expect(timeAgo(at(2026, 11, 12, 14, 28), now)).toBe("2 min ago");
    expect(timeAgo(at(2026, 11, 12, 11, 30), now)).toBe("3 h ago");
    expect(timeAgo(at(2026, 11, 11, 14, 30), now)).toBe("1 day ago");
    expect(timeAgo(at(2026, 11, 9, 14, 30), now)).toBe("3 days ago");
    expect(timeAgo(at(2026, 11, 12, 15, 0), now)).toBe("just now");
    expect(timeAgo(null, now)).toBeNull();
    expect(timeAgo("nope", now)).toBeNull();
  });
  it("reads the app count out of a sync entry", () => {
    expect(syncedCount("Synced 42 apps from google (total stored: 42)")).toBe(42);
    expect(syncedCount("Synced 1 apps from github")).toBe(1);
    expect(syncedCount("something else")).toBeNull();
    expect(syncedCount(undefined)).toBeNull();
  });
});
