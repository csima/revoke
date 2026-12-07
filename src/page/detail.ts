// Functions injected into platform pages with chrome.scripting.executeScript.
// IMPORTANT: every exported function here (and in the other src/page modules)
// is serialized with Function#toString and run in the page. It must be fully
// self-contained: no imports, no references to module-level identifiers.

/** Verb-prefixed permission sentences from a detail page's visible text. */
export function scrapeScopes(): string[] {
  const VERB = /^(see|read|view|edit|manage|add|delete|create|send|compose|sync|associate|make|move|download|upload|access|know|update|remove|share|retrieve|connect|write|control|use|get|store|receive|sign you in)\b/i;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of (document.body.innerText || "").split("\n")) {
    const t = raw.trim().replace(/\s+/g, " ");
    if (t.length < 8 || t.length > 180) continue;
    if (!VERB.test(t)) continue;
    if (/\(\d+\)/.test(t)) continue;                              // filter chips e.g. "Gmail (17)"
    if (/^see details$/i.test(t) || /^sign in with google$/i.test(t)) continue;
    // Exclude UI/revoke controls — anchored so we don't clip scope sentences
    // that happen to contain these words (e.g. "permanently delete all email").
    if (/^delete all$/i.test(t) || /^delete link$/i.test(t) || /^remove these permissions$/i.test(t)) continue;
    if (/remove all links|stop sharing|manage cookies|see when your data|view removed/i.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/**
 * An authorized/linked date from a detail page, e.g. Google's
 * "Linked on: October 24, 2025". Only labelled dates count — an arbitrary date
 * elsewhere on the page (a copyright line, a "last updated" note) is not when
 * the app was authorized.
 */
export function scrapeAuthDate(): string | null {
  const text = document.body.innerText || "";
  const labeled = text.match(/(?:linked on|signed up(?: with google)?(?: on)?|authorized on|access given on)[:\s]*([A-Z][a-z]+ \d{1,2}, \d{4})/i);
  return labeled ? labeled[1] : null;
}
