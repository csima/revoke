import { useEffect, useState, useMemo } from "react";
import { AlertTriangle, ChevronLeft, Copy, Loader2, Mail, ShieldCheck } from "lucide-react";
import {
  buildMailtoUrl,
  formatPrivacySummary,
  formatReportEmailBody,
  MAILTO_BODY_WARN_CHARS,
  type BugReportPayload,
  type PrivacySanitizationReport,
} from "../lib/bug-report";

function msg<T = unknown>(type: string, extra: object = {}): Promise<T> {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function PrivacyPanel({ privacy }: { privacy: PrivacySanitizationReport }) {
  return (
    <div className="note note-plain" data-testid="bug-report-privacy" style={{ gap: 8, fontSize: 12.5 }}>
      <strong className="hstack" style={{ gap: 6, color: "var(--ink)" }}><ShieldCheck size={15} color="var(--brand)" aria-hidden /> Checked before anything is sent</strong>
      <div>
        <div className="strong" style={{ color: "var(--ink)" }}>Looked for</div>
        <ul style={{ paddingLeft: 18 }}>
          {privacy.checked.map(c => <li key={c}>{c}</li>)}
        </ul>
      </div>
      <div>
        <div className="strong" style={{ color: "var(--ink)" }}>Removed or redacted</div>
        <ul style={{ paddingLeft: 18 }}>
          {privacy.removed.map(r => (
            <li key={`${r.label}-${r.detail}`}><span className="strong">{r.label}</span>{" — "}{r.detail}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function BugReportModal({
  recipientEmail,
  onClose,
  onToast,
}: {
  recipientEmail: string;
  onClose: () => void;
  onToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [loading, setLoading] = useState(true);
  const [description, setDescription] = useState("");
  const [debugText, setDebugText] = useState("");
  const [privacy, setPrivacy] = useState<PrivacySanitizationReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await msg<BugReportPayload>("GET_BUG_REPORT_CONTEXT");
        if (cancelled) return;
        setPrivacy(data.privacy);
        setDebugText(JSON.stringify(data, null, 2));
      } catch (e: any) {
        if (!cancelled) setLoadError(e?.message || "Failed to load debug data");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const privacySummaryText = useMemo(
    () => (privacy ? formatPrivacySummary(privacy) : ""),
    [privacy],
  );

  const emailBody = useMemo(
    () => formatReportEmailBody(description, debugText, privacySummaryText),
    [description, debugText, privacySummaryText],
  );
  const bodyTooLong = emailBody.length > MAILTO_BODY_WARN_CHARS;
  const subject = `Revoke bug report (v${chrome.runtime.getManifest().version})`;

  const copyReport = async () => {
    const text = `Subject: ${subject}\nTo: ${recipientEmail}\n\n${emailBody}`;
    try {
      await navigator.clipboard.writeText(text);
      onToast("Report copied to clipboard");
    } catch {
      onToast("Copy failed — select the debug text manually", "err");
    }
  };

  const sendEmail = async () => {
    if (!recipientEmail.trim()) {
      onToast("Set a bug report email in Settings first", "err");
      return;
    }
    if (!description.trim()) {
      onToast("Add a short description of the problem", "err");
      return;
    }
    const url = buildMailtoUrl(recipientEmail.trim(), subject, emailBody);
    try {
      await chrome.tabs.create({ url });
      onToast("Opening your email app…");
      onClose();
    } catch {
      onToast("Could not open email — report was copied to clipboard", "err");
    }
  };

  return (
    <div className="screen" data-testid="bug-report-modal" role="dialog" aria-modal="true" aria-label="Report a bug" style={{ zIndex: 250 }}>
      <div style={{ padding: "8px 6px 0" }}>
        <button type="button" className="back" data-testid="bug-report-close" autoFocus onClick={onClose}>
          <ChevronLeft size={18} aria-hidden /> Back
        </button>
      </div>

      <div className="screen-body">
        <div className="stack" style={{ gap: 4 }}>
          <h1 className="h2">Report a bug</h1>
          <p className="sub">Sensitive data is stripped automatically. Read what's left before you send it.</p>
        </div>

        {loading && (
          <div className="hstack sub" style={{ gap: 8, minHeight: 44 }}>
            <Loader2 size={16} className="spin" aria-hidden /> Loading and scanning debug data…
          </div>
        )}
        {loadError && <div className="note note-danger" role="alert">{loadError}</div>}

        {!loading && privacy && <PrivacyPanel privacy={privacy} />}

        {!loading && (
          <>
            <div className="stack" style={{ gap: 6 }}>
              <label className="label" htmlFor="bug-report-description">What went wrong?</label>
              <textarea id="bug-report-description" className="field" data-testid="bug-report-description" rows={4}
                value={description} onChange={e => setDescription(e.target.value)}
                placeholder="Steps to reproduce, what you expected, what happened instead…" />
            </div>

            <div className="stack" style={{ gap: 6 }}>
              <label className="label" htmlFor="bug-report-debug">Debug export, sanitized (editable)</label>
              <textarea id="bug-report-debug" className="field mono" data-testid="bug-report-debug" spellCheck={false}
                value={debugText} onChange={e => setDebugText(e.target.value)} style={{ minHeight: 160, fontSize: 11.5 }} />
            </div>

            {bodyTooLong && (
              <div className="note" style={{ background: "var(--warn-tint)", color: "var(--warn-ink)" }}>
                <span className="hstack" style={{ gap: 6, alignItems: "flex-start" }}>
                  <AlertTriangle size={15} aria-hidden style={{ flex: "none", marginTop: 2 }} />
                  The message is about {emailBody.length.toLocaleString()} characters; some email apps cut long messages short. Trim the debug section, or use Copy and paste it into your mail app.
                </span>
              </div>
            )}

            <p className="small">
              Sends to <strong style={{ color: "var(--ink)" }}>{recipientEmail || "no address yet — set one in Settings"}</strong>.
              App names and permission labels are included; secrets are not.
            </p>
          </>
        )}
      </div>

      <div className="screen-footer" style={{ flexDirection: "row" }}>
        <button type="button" className="btn btn-lg" data-testid="bug-report-copy" onClick={copyReport} disabled={loading}>
          <Copy size={15} aria-hidden /> Copy
        </button>
        <button type="button" className="btn btn-lg btn-primary grow" data-testid="bug-report-send" onClick={sendEmail}
          disabled={loading || !recipientEmail.trim()}>
          <Mail size={15} aria-hidden /> Send email
        </button>
      </div>
    </div>
  );
}
