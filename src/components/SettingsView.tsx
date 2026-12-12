import { useEffect, useState } from "react";
import { Check, ChevronRight, Eye, EyeOff, X } from "lucide-react";
import type { AccountConfig, Settings as StoredSettings } from "../lib/types";
import { DEFAULT_BUG_REPORT_EMAIL } from "../lib/bug-report";
import { PlatformIcon, msg, saveSettingsPatch } from "./shared";

// Only Google keeps several accounts signed in side by side (addressed as
// /u/0/, /u/1/, …), so it is the only platform with multi-account sync. Every
// other platform has one session per browser profile.
function AccountsCard() {
  const [accounts, setAccounts] = useState<AccountConfig[]>([]);
  const [adding, setAdding] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newIndex, setNewIndex] = useState("");
  const [newNote, setNewNote] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    msg<StoredSettings>("GET_SETTINGS").then(s => setAccounts(s?.accounts?.google || []));
  }, []);

  const saveAccounts = async (updated: AccountConfig[]) => {
    setAccounts(updated);
    await saveSettingsPatch({ accounts: { google: updated } });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const reset = () => { setAdding(false); setNewEmail(""); setNewIndex(""); setNewNote(""); setError(""); };

  const addAccount = async () => {
    const email = newEmail.trim();
    const idx = Number(newIndex.trim());
    if (!email) { setError("Enter the account's email (used as a label)."); return; }
    if (newIndex.trim() === "" || !Number.isInteger(idx) || idx < 0 || idx > 9) { setError("Position must be a number from 0 to 9."); return; }
    if (accounts.some(a => a.accountIndex === idx)) { setError(`Position ${idx} is already added.`); return; }
    const entry: AccountConfig = { email, accountIndex: idx };
    if (newNote.trim()) entry.note = newNote.trim();
    await saveAccounts([...accounts, entry].sort((a, b) => (a.accountIndex ?? 0) - (b.accountIndex ?? 0)));
    reset();
  };

  return (
    <section className="stack" data-testid="accounts-section" style={{ gap: 8 }}>
      <div className="hstack" style={{ justifyContent: "space-between" }}>
        <h2 className="label">Google accounts</h2>
        {saved && <span className="tiny hstack" data-testid="accounts-saved" style={{ gap: 4, color: "var(--brand)" }}><Check size={13} aria-hidden /> Saved</span>}
      </div>
      <div className="card">
        {accounts.length === 0 && (
          <div className="card-row">
            <PlatformIcon platform="google" size={18} />
            <span className="grow stack" style={{ gap: 2 }}>
              <span className="strong">Default account</span>
              <span className="small">Always synced</span>
            </span>
          </div>
        )}
        {accounts.map((a, i) => (
          <div key={i} className="card-row" data-testid="account-row" style={{ paddingRight: 4 }}>
            <PlatformIcon platform="google" size={18} />
            <span className="grow stack" style={{ gap: 2 }}>
              <span className="strong clip">{a.email}</span>
              <span className="small clip">Position {a.accountIndex ?? 0}{a.note ? ` · ${a.note}` : ""}</span>
            </span>
            <button type="button" className="btn-icon" data-testid="account-remove" aria-label={`Remove ${a.email}`}
              onClick={() => saveAccounts(accounts.filter((_, j) => j !== i))}><X size={16} aria-hidden /></button>
          </div>
        ))}
        {adding ? (
          <div className="card-form">
            <input className="field" data-testid="account-email" aria-label="Email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="Email (used as a label)" />
            <input className="field" data-testid="account-index" aria-label="Position in the account switcher" value={newIndex} onChange={e => setNewIndex(e.target.value)} placeholder="Position in the switcher (0, 1, 2…)" inputMode="numeric" />
            <input className="field" data-testid="account-note" aria-label="Note" value={newNote} onChange={e => setNewNote(e.target.value)} placeholder="Note, such as work (optional)" />
            {error && <p className="small" data-testid="account-error" role="alert" style={{ color: "var(--danger-ink)" }}>{error}</p>}
            <div className="hstack" style={{ gap: 8 }}>
              <button type="button" className="btn btn-primary grow" data-testid="account-add" onClick={addAccount}>Add account</button>
              <button type="button" className="btn" onClick={reset}>Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" className="card-row" data-testid="accounts-add" onClick={() => setAdding(true)} style={{ color: "var(--brand)", fontWeight: 600 }}>
            Add another Google account
          </button>
        )}
      </div>
      <p className="small">
        Signed in to more than one Google account here? Add the others and Revoke syncs them all. The position is the account's place in Google's
        account switcher: 0 is the default, 1 the second, and so on. Other platforms only have one signed-in account per browser.
      </p>
    </section>
  );
}

export function SettingsView({ onReportBug, onResetData, onOpenDebug }: {
  onReportBug: () => void;
  onResetData: () => void;
  onOpenDebug: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gemini-3.5-flash");
  const [aiEnabled, setAiEnabled] = useState(true);
  const [bugEmail, setBugEmail] = useState(DEFAULT_BUG_REPORT_EMAIL);
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    msg<StoredSettings>("GET_SETTINGS").then(s => {
      if (s?.geminiApiKey) setApiKey(s.geminiApiKey);
      if (s?.geminiModel) setModel(s.geminiModel);
      if (s?.aiEnabled !== undefined) setAiEnabled(s.aiEnabled);
      if (s?.bugReportEmail != null) setBugEmail(s.bugReportEmail);
      setLoading(false);
    });
  }, []);

  // Only this section's fields are sent; the background merges them over the
  // stored settings, so configured accounts are left untouched.
  const save = async () => {
    await saveSettingsPatch({ geminiApiKey: apiKey.trim(), geminiModel: model, aiEnabled, bugReportEmail: bugEmail.trim() });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  if (loading) return <div className="view"><p className="sub" style={{ padding: 16 }}>Loading…</p></div>;

  return (
    <div className="view" data-testid="settings-view">
      <div className="scroll">
        <div className="stack" style={{ gap: 20, padding: "20px 16px 24px" }}>
          <h1 className="h1">Settings</h1>

          <AccountsCard />

          <section className="stack" style={{ gap: 8 }}>
            <h2 className="label">AI fallback</h2>
            <div className="card">
              <div className="card-row">
                <span className="grow stack" style={{ gap: 2 }}>
                  <span className="strong">Use Gemini when a page can't be read</span>
                  <span className="small">Sync always reads pages directly first, with no AI.</span>
                </span>
                <button type="button" data-testid="settings-ai-toggle" role="switch" aria-checked={aiEnabled} aria-label="Enable AI fallback"
                  onClick={() => setAiEnabled(!aiEnabled)}
                  style={{ flex: "none", width: 48, height: 28, borderRadius: 14, border: 0, position: "relative", background: aiEnabled ? "var(--brand)" : "var(--line-strong)", transition: "background 0.15s" }}>
                  <span aria-hidden style={{ position: "absolute", top: 3, left: aiEnabled ? 23 : 3, width: 22, height: 22, borderRadius: "50%", background: "#fff", transition: "left 0.15s" }} />
                </button>
              </div>
              <div className="card-form">
                <label className="tiny strong" htmlFor="settings-api-key">Gemini API key</label>
                <div className="hstack" style={{ gap: 6 }}>
                  <input id="settings-api-key" className="field mono grow" data-testid="settings-api-key" type={showKey ? "text" : "password"}
                    value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="AIza..." autoComplete="off" spellCheck={false} />
                  <button type="button" className="btn-icon" aria-label={showKey ? "Hide key" : "Show key"} onClick={() => setShowKey(!showKey)}>
                    {showKey ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
                  </button>
                </div>
                <label className="tiny strong" htmlFor="settings-model" style={{ marginTop: 4 }}>Model</label>
                <select id="settings-model" className="select select-wide" data-testid="settings-model" value={model} onChange={e => setModel(e.target.value)}>
                  <option value="gemini-3.5-flash">gemini-3.5-flash (recommended)</option>
                  <option value="gemini-3.1-pro-preview">gemini-3.1-pro-preview (most accurate, paid)</option>
                  <option value="gemini-2.5-flash">gemini-2.5-flash (stable fallback)</option>
                </select>
              </div>
            </div>
            <p className="small">
              If a settings page can't be read directly, Gemini can look at screenshots of it to find the app list. It never signs in for you and never
              sees your passwords. When it runs, screenshots of that page go to Google's Gemini API using your key. The key stays in this browser; get one
              at <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">aistudio.google.com</a>. Syncing and revoking work without it.
            </p>
          </section>

          <section className="stack" style={{ gap: 8 }}>
            <h2 className="label">Help</h2>
            <div className="card">
              <button type="button" className="card-row" data-testid="settings-report-bug" onClick={onReportBug}>
                <span className="grow stack" style={{ gap: 2 }}>
                  <span className="strong">Report a bug</span>
                  <span className="small">Keys, emails and app names are stripped first</span>
                </span>
                <ChevronRight size={16} color="var(--ink-3)" aria-hidden />
              </button>
              <div className="card-form">
                <label className="tiny strong" htmlFor="settings-bug-email">Send reports to</label>
                <input id="settings-bug-email" className="field" data-testid="settings-bug-email" type="email" value={bugEmail}
                  onChange={e => setBugEmail(e.target.value)} onBlur={() => { void saveSettingsPatch({ bugReportEmail: bugEmail.trim() }); }}
                  placeholder="developer@example.com" />
              </div>
              <button type="button" className="card-row" data-testid="tab-debug" onClick={onOpenDebug}>
                <span className="grow stack" style={{ gap: 2 }}>
                  <span className="strong">Debug log</span>
                  <span className="small">What each sync did, step by step</span>
                </span>
                <ChevronRight size={16} color="var(--ink-3)" aria-hidden />
              </button>
            </div>
          </section>

          <button type="button" className="btn btn-lg btn-primary" data-testid="settings-save" onClick={save}>
            {saved ? <><Check size={16} aria-hidden /> Saved</> : "Save settings"}
          </button>

          <section className="stack" style={{ gap: 8 }}>
            <h2 className="label">Your data</h2>
            <div className="card">
              <button type="button" className="card-row" data-testid="settings-clear-data" onClick={onResetData}>
                <span className="grow stack" style={{ gap: 2 }}>
                  <span className="strong" style={{ color: "var(--danger-ink)" }}>Clear all data</span>
                  <span className="small">Removes synced apps, activity and logs. Keeps your key and accounts.</span>
                </span>
              </button>
            </div>
          </section>

          <p className="tiny" style={{ textAlign: "center" }}>Revoke {chrome.runtime.getManifest().version} · Everything stays in this browser</p>
        </div>
      </div>
    </div>
  );
}
