import { useEffect, useState, useMemo } from "react";
import { X, Mail, Copy, Loader2, AlertTriangle, Shield } from "lucide-react";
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
    <div
      data-testid="bug-report-privacy"
      style={{
        fontSize: 10,
        lineHeight: 1.45,
        color: "#374151",
        background: "rgba(20,184,166,0.06)",
        border: "1px solid rgba(20,184,166,0.2)",
        borderRadius: 6,
        padding: "8px 10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6, fontWeight: 700, color: "#0d9488" }}>
        <Shield size={12} />
        Privacy — reviewed before send
      </div>
      <div style={{ marginBottom: 6 }}>
        <div style={{ fontWeight: 600, marginBottom: 3 }}>Checked for</div>
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {privacy.checked.map(c => (
            <li key={c} style={{ marginBottom: 2 }}>{c}</li>
          ))}
        </ul>
      </div>
      <div>
        <div style={{ fontWeight: 600, marginBottom: 3 }}>Removed or redacted</div>
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {privacy.removed.map(r => (
            <li key={`${r.label}-${r.detail}`} style={{ marginBottom: 2 }}>
              <span style={{ fontWeight: 600 }}>{r.label}</span>
              {" — "}{r.detail}
            </li>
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
    <div
      data-testid="bug-report-modal"
      style={{
        position: "absolute", inset: 0, zIndex: 250,
        background: "rgba(15,23,42,0.35)", display: "flex", alignItems: "center", justifyContent: "center",
        padding: 12,
      }}
      onClick={onClose}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 420, maxHeight: "92%", background: "#fff",
          borderRadius: 10, boxShadow: "0 12px 40px rgba(15,23,42,0.18)",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", borderBottom: "1px solid #eaedf1" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Report a bug</div>
            <div style={{ fontSize: 10, color: "#6b7280", marginTop: 2 }}>
              Sensitive data is stripped automatically — review before sending
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", padding: 4 }}>
            <X size={16} color="#6b7280" />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
          {loading && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#6b7280", fontSize: 12, padding: "20px 0", justifyContent: "center" }}>
              <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} /> Loading and scanning debug data…
            </div>
          )}
          {loadError && (
            <div style={{ fontSize: 11, color: "#dc2626", padding: 8, background: "rgba(239,68,68,0.08)", borderRadius: 6 }}>{loadError}</div>
          )}

          {!loading && privacy && <PrivacyPanel privacy={privacy} />}

          {!loading && (
            <>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: "#374151" }}>What went wrong?</span>
                <textarea
                  data-testid="bug-report-description"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="Steps to reproduce, what you expected, what happened instead…"
                  rows={4}
                  style={{
                    width: "100%", resize: "vertical", fontSize: 12, padding: 8,
                    border: "1px solid #d8dde3", borderRadius: 6, outline: "none", fontFamily: "inherit",
                    boxSizing: "border-box",
                  }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minHeight: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: "#374151" }}>
                  Sanitized debug export <span style={{ fontWeight: 400, color: "#6b7280" }}>(editable)</span>
                </span>
                <textarea
                  data-testid="bug-report-debug"
                  value={debugText}
                  onChange={e => setDebugText(e.target.value)}
                  spellCheck={false}
                  style={{
                    width: "100%", minHeight: 140, flex: 1, resize: "vertical",
                    fontSize: 10, fontFamily: "ui-monospace, monospace", padding: 8,
                    border: "1px solid #d8dde3", borderRadius: 6, outline: "none",
                    boxSizing: "border-box",
                  }}
                />
              </label>

              {bodyTooLong && (
                <div style={{ display: "flex", gap: 6, fontSize: 10, color: "#d97706", lineHeight: 1.4, padding: "6px 8px", background: "rgba(251,191,36,0.1)", borderRadius: 6 }}>
                  <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  Message is ~{emailBody.length.toLocaleString()} characters; some email apps truncate long bodies. Trim the debug section or use Copy and paste into your mail client.
                </div>
              )}

              <div style={{ fontSize: 10, color: "#6b7280" }}>
                Sends to <strong style={{ color: "#374151" }}>{recipientEmail || "(not configured)"}</strong>
                {" · "}App names and permission labels are included; secrets are not
              </div>
            </>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, padding: "10px 14px 14px", borderTop: "1px solid #eaedf1", flexShrink: 0 }}>
          <button
            type="button"
            data-testid="bug-report-copy"
            onClick={copyReport}
            disabled={loading}
            style={{
              flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
              background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6,
              padding: "8px 0", fontSize: 12, fontWeight: 600, color: "#374151", cursor: "pointer",
            }}
          >
            <Copy size={13} /> Copy
          </button>
          <button
            type="button"
            data-testid="bug-report-send"
            onClick={sendEmail}
            disabled={loading || !recipientEmail.trim()}
            style={{
              flex: 2, display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
              background: recipientEmail.trim() ? "#0d9488" : "#d8dde3",
              border: "none", borderRadius: 6, padding: "8px 0",
              fontSize: 12, fontWeight: 700, color: "#fff", cursor: recipientEmail.trim() ? "pointer" : "not-allowed",
            }}
          >
            <Mail size={13} /> Send email
          </button>
        </div>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    </div>
  );
}
