import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { logsApi } from "../../api/logs";
import { LogViewer } from "../../components/LogViewer";

const REFRESH_MS = 10_000;

// The relay container's log (joins, leaves, rejections, login blocks, the per-minute summary),
// fetched only while its tab is shown. It holds player IPs and voice IDs, no secrets.
export function VoiceRelayLogs({ active: shown }: { active: boolean }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!shown) return undefined;
    let active = true;
    let timer: number;
    async function load() {
      setLoading(true);
      try {
        const result = await logsApi.get("voice-relay");
        if (!active) return;
        setText(result.stdout || "");
        setError("");
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active) {
          setLoading(false);
          timer = window.setTimeout(() => { void load(); }, REFRESH_MS);
        }
      }
    }
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [shown, refreshToken]);

  return <section className="voice-relay-logs" aria-label="Relay Log">
    <div className="voice-relay-logs-actions">
      <span className="muted">Joins, leaves, rejections and a summary each minute. Refreshes every 10 seconds.</span>
      <button type="button" disabled={loading} onClick={() => setRefreshToken((n) => n + 1)}>
        <RefreshCw size={16} aria-hidden="true" />{loading ? "Loading..." : "Refresh"}
      </button>
      <a className="button-link" href={logsApi.downloadUrl("voice-relay")} download>
        <Download size={16} aria-hidden="true" />Download
      </a>
    </div>
    {error && <p className="attention-text" role="alert">Could not load the relay log: {error}</p>}
    <LogViewer compact text={text || (loading ? "Loading..." : "")} />
  </section>;
}
