import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Download, Gamepad2, Loader2, Plus, RefreshCw, ShieldAlert, Trash2, UserCheck, XCircle } from "lucide-react";
import { friendlyApiError } from "../../api/client";
import { gmConsoleApi, type GmConsoleStatus, type GmWhitelistEntry, type GmClientStatus, type GmPlayerLookup } from "./gmConsoleApi";
import { CommandConsole } from "./GmCommandConsole";
import { saveDownload } from "../bases/saveDownload";

type Confirm = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

// Captions for the nine GM Interface tabs (screenshots live in
// public/images/gm-console). Deliberately describe capabilities in plain
// language -- no console commands -- so an operator knows what is unlocked.
const SCREENSHOTS = [
  { src: "00_quick_cheats.webp", title: "Quick Cheats", caption: "Opens first: one-click presets from the game's own admin panel - quick gameplay setups, gear sets, healkits and ammo, unlocks, location and Landsraad setups." },
  { src: "01_player.webp", title: "Player", caption: "Vitals, movement and the player cheat flags (god, fly, invisible, infinite ammo/durability and more) with stat sliders." },
  { src: "02_items_sets.webp", title: "Items & Sets", caption: "Spawn gear sets and search the full live item catalog by tier, category, quantity and quality." },
  { src: "03_vehicles_map.webp", title: "Vehicles & Map", caption: "Spawn and manage vehicles, refill their water, and use the interactive map for teleport and travel." },
  { src: "04_world_weather.webp", title: "World & Weather", caption: "World flags, time-of-day presets, biome controls and sandstorm / Coriolis tools." },
  { src: "05_build_ai.webp", title: "Build & AI", caption: "Building flags, blueprint spawner, structure moderation and AI / actor spawning." },
  { src: "06_worm_spice.webp", title: "Worm & Spice", caption: "Sandworm behaviour controls, spice fields, spice addiction and spice vision." },
  { src: "07_debug_tools.webp", title: "Debug & Tools", caption: "Debug flags and utility tools (water, generators, patrol ship detection) plus the classic admin panel fallback." },
  { src: "08_server_log.webp", title: "Server & Log", caption: "Telemetry cards, an optional floating HUD, overlay opacity and a live command log." },
];

function StatusDot({ ok, label, warn }: { ok: boolean; label: string; warn?: boolean }) {
  return (
    <span className={`gm-status-dot ${ok ? "ok" : warn ? "warn" : "off"}`}>
      {ok ? <CheckCircle2 size={15} aria-hidden /> : <XCircle size={15} aria-hidden />}
      {label}
    </span>
  );
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${units[i]}`;
}

export function GmIngameConsole({ confirmAction }: { confirmAction: Confirm }) {
  const [status, setStatus] = useState<GmConsoleStatus | null>(null);
  const [clientStatus, setClientStatus] = useState<GmClientStatus | null>(null);
  const [whitelist, setWhitelist] = useState<GmWhitelistEntry[]>([]);
  const [setupDoc, setSetupDoc] = useState<string>("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const [s, c, w] = await Promise.all([gmConsoleApi.status(), gmConsoleApi.clientStatus(), gmConsoleApi.whitelist()]);
      setStatus(s);
      setClientStatus(c);
      setWhitelist(w.entries || []);
      setError("");
    } catch (err) {
      setError(friendlyApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    gmConsoleApi.clientSetup().then((r) => setSetupDoc(r.markdown || "")).catch(() => setSetupDoc(""));
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => { void gmConsoleApi.status().then(setStatus).catch(() => {}); }, 10000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="gm-console">
      <StatusCard status={status} loading={loading} onRefresh={() => void refresh()} />
      {error && <p role="alert" className="attention-text">{error}</p>}

      <IntroGuide />
      <ScreenshotGallery />
      <ClientDownload clientStatus={clientStatus} setupDoc={setupDoc} whitelist={whitelist} />
      <WhitelistManager whitelist={whitelist} onChanged={() => void refresh()} confirmAction={confirmAction} />
      <CommandConsole whitelist={whitelist} active={status?.active === true} confirmAction={confirmAction} />
    </div>
  );
}

function StatusCard({ status, loading, onRefresh }: { status: GmConsoleStatus | null; loading: boolean; onRefresh: () => void }) {
  const active = status?.active === true;
  const installed = status?.installed === true;
  return (
    <section className={`gm-status-card ${!status ? "loading" : active ? "active" : installed ? "idle" : "absent"}`} aria-labelledby="gm-status-title">
      <div className="gm-status-head">
        <div>
          <h4 id="gm-status-title"><Gamepad2 size={18} aria-hidden /> GM System Status</h4>
          <p className="gm-status-headline" role="status">
            {!status ? "Checking…"
              : active ? "Integrated and active"
              : installed ? "Installed but not active on the running server"
              : "Not integrated on this server"}
          </p>
        </div>
        <button type="button" className="gm-refresh" onClick={onRefresh} disabled={loading} aria-label="Refresh status">
          {loading ? <Loader2 size={16} className="spin" aria-hidden /> : <RefreshCw size={16} aria-hidden />}
        </button>
      </div>
      <div className="gm-status-dots">
        <StatusDot ok={installed} label="Server gate installed" />
        <StatusDot ok={status?.preloadConfigured === true} label="Preload configured" />
        <StatusDot ok={status?.liveLoaded === "loaded"} warn={status?.liveLoaded === "unknown"} label={status?.liveLoaded === "unknown" ? "Live state unknown" : status?.liveLoaded === "loaded" ? "Active in live server" : "Not loaded in live server"} />
      </div>
      {status && (
        <dl className="gm-status-meta">
          <div><dt>Build</dt><dd>{status.buildId || "—"}</dd></div>
          <div><dt>Authorized players</dt><dd>{status.whitelistCount}</dd></div>
        </dl>
      )}
    </section>
  );
}

function IntroGuide() {
  return (
    <section className="gm-section">
      <h4>What this feature unlocks</h4>
      <p className="muted">
        The GM Ingame Console is an optional, experimental game-master toolkit for a
        <strong> self-hosted</strong> Dune: Awakening server. When enabled, an authorized player
        opens an in-game overlay (the <em>GM Interface</em>) that mirrors the nine panels shown below —
        letting them manage players, items, vehicles, the world, building, sandworms, spice and debug tools
        live, without leaving the game.
      </p>
      <div className="gm-guide-grid">
        <article><h5>Who can use it</h5><p>Only accounts whose 16-character Funcom Live Services (FLS) ID is on the server allow-list. Everyone else is unaffected — the overlay does nothing for them.</p></article>
        <article><h5>How access is gated</h5><p>The server checks the player's FLS ID against its own allow-list when they unlock the interface and again on every GM command. Removing a player takes effect with their next command, with no restart. Each client package is bound to one player.</p></article>
        <article><h5>What it needs</h5><p>The server must run the optional elevation gate, and the player installs a small client mod (download below). BattlEye must be off, so this is for self-hosted servers only.</p></article>
        <article><h5>Reversible</h5><p>Removing the whitelist entry, the client mod, or the server gate fully disables it. No permanent game files are changed.</p></article>
      </div>
      <p className="gm-warning"><ShieldAlert size={16} aria-hidden /> This grants powerful game-master abilities to the people you authorize. Only add FLS IDs you trust, and only use it on servers you operate.</p>
    </section>
  );
}

function ScreenshotGallery() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="gm-section">
      <h4>The nine GM Interface panels</h4>
      <p className="muted">These are the panels a whitelisted player sees in-game once the feature is active.</p>
      <div className="gm-shot-grid">
        {SCREENSHOTS.map((shot) => (
          <figure key={shot.src} className="gm-shot">
            <button type="button" className="gm-shot-button" onClick={() => setOpen(shot.src)} aria-label={`Enlarge ${shot.title} screenshot`}>
              <img loading="lazy" src={`/images/gm-console/${shot.src}`} alt={`${shot.title} panel of the GM Interface`} />
            </button>
            <figcaption><strong>{shot.title}</strong><span>{shot.caption}</span></figcaption>
          </figure>
        ))}
      </div>
      {open && (
        <div className="gm-lightbox" role="dialog" aria-modal="true" onClick={() => setOpen(null)}>
          <img src={`/images/gm-console/${open}`} alt="Enlarged GM Interface panel" />
        </div>
      )}
    </section>
  );
}

function ClientDownload({ clientStatus, setupDoc, whitelist }: { clientStatus: GmClientStatus | null; setupDoc: string; whitelist: GmWhitelistEntry[] }) {
  const [downloading, setDownloading] = useState(false);
  const [player, setPlayer] = useState("");
  const chosen = whitelist.some((entry) => entry.fls === player) ? player : (whitelist[0]?.fls || "");
  const [error, setError] = useState("");
  const staged = clientStatus?.staged === true;
  const insecure = window.location.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

  async function download() {
    setDownloading(true);
    setError("");
    try {
      await saveDownload(await gmConsoleApi.downloadClient(chosen), `dune-gm-ingame-console-client-${chosen}.zip`);
    } catch (err) {
      setError(friendlyApiError(err));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section className="gm-section">
      <h4>Client download &amp; setup</h4>
      <p className="muted">Each package is made for one player on the allow-list below and only works for that player. Do not pass it on.</p>
      <div className="gm-download-row">
        <label className="gm-download-player">
          <span>Player</span>
          <select value={chosen} onChange={(event) => setPlayer(event.target.value)} disabled={whitelist.length === 0}>
            {whitelist.length === 0 && <option value="">Add a player first</option>}
            {whitelist.map((entry) => <option key={entry.fls} value={entry.fls}>{entry.name ? `${entry.name} (${entry.fls})` : entry.fls}</option>)}
          </select>
        </label>
        <button type="button" className="gm-primary" onClick={() => void download()} disabled={!staged || downloading || !chosen}>
          {downloading ? <Loader2 size={16} className="spin" aria-hidden /> : <Download size={16} aria-hidden />}
          {downloading ? "Preparing…" : "Download Client Files"}
        </button>
        {staged
          ? <span className="muted">{clientStatus?.fileCount} files · {formatBytes(clientStatus?.bytes || 0)}</span>
          : <span className="attention-text">The client payload is not staged on this server yet (see the operator README).</span>}
      </div>
      {insecure && <p className="gm-warning"><ShieldAlert size={16} aria-hidden /> This console is open over plain HTTP, so the package will talk to it unencrypted: anyone on the network path could read the player's relay token or alter commands. Open the console through HTTPS before downloading.</p>}
      {error && <p role="alert" className="attention-text">{error}</p>}
      {setupDoc && (
        <details className="gm-doc">
          <summary>Client setup instructions (English)</summary>
          <pre className="gm-doc-body">{setupDoc}</pre>
        </details>
      )}
    </section>
  );
}

function WhitelistManager({ whitelist, onChanged, confirmAction }: { whitelist: GmWhitelistEntry[]; onChanged: () => void; confirmAction: Confirm }) {
  const [fls, setFls] = useState("");
  const [lookup, setLookup] = useState<GmPlayerLookup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const normalized = fls.trim().toUpperCase().replace(/[^0-9A-F]/g, "").slice(0, 16);
  const valid = /^[0-9A-F]{16}$/.test(normalized);

  async function check() {
    setBusy(true); setError(""); setLookup(null);
    try {
      setLookup(await gmConsoleApi.lookup(normalized));
    } catch (err) {
      setError(friendlyApiError(err));
    } finally { setBusy(false); }
  }

  async function add(force: boolean) {
    setBusy(true); setError("");
    try {
      const result = await gmConsoleApi.addWhitelist(normalized, force);
      if (!result.ok && !result.found) {
        // Server refused because the account never joined -- offer a forced add.
        if (await confirmAction(`No account with FLS ${normalized} has ever joined this server. Add it to the allow-list anyway?`, { title: "Add unknown FLS ID", confirmLabel: "Add anyway" })) {
          await gmConsoleApi.addWhitelist(normalized, true);
        } else return;
      }
      setFls(""); setLookup(null);
      onChanged();
    } catch (err) {
      setError(friendlyApiError(err));
    } finally { setBusy(false); }
  }

  async function remove(entry: GmWhitelistEntry) {
    if (!(await confirmAction(`Remove ${entry.name || entry.fls} from the GM allow-list? They lose GM access immediately.`, { title: "Remove from allow-list", confirmLabel: "Remove", danger: true }))) return;
    setBusy(true); setError("");
    try {
      await gmConsoleApi.removeWhitelist(entry.fls);
      onChanged();
    } catch (err) {
      setError(friendlyApiError(err));
    } finally { setBusy(false); }
  }

  return (
    <section className="gm-section">
      <h4>Authorized players (FLS allow-list)</h4>
      <p className="muted">Add players by their 16-character FLS ID. The console checks the ID against your server and shows the matching character name so you never authorize the wrong account.</p>
      <div className="gm-add-row">
        <input
          aria-label="Player FLS ID"
          placeholder="e.g. A1B2C3D4E5F60718"
          value={normalized}
          onChange={(e) => { setFls(e.target.value); setLookup(null); }}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="button" onClick={() => void check()} disabled={!valid || busy}><UserCheck size={16} aria-hidden /> Check</button>
        <button type="button" className="gm-primary" onClick={() => void add(false)} disabled={!valid || busy}><Plus size={16} aria-hidden /> Add</button>
      </div>
      {lookup && (
        <p className={`gm-lookup ${lookup.found ? "found" : "missing"}`}>
          {lookup.found
            ? <><CheckCircle2 size={15} aria-hidden /> <strong>{lookup.name || "Unnamed character"}</strong> — {lookup.online}{lookup.whitelisted ? " · already on the allow-list" : ""}</>
            : <><XCircle size={15} aria-hidden /> No character with this FLS ID has joined this server. You can still add it with “Add”.</>}
        </p>
      )}
      {error && <p role="alert" className="attention-text">{error}</p>}
      <div className="gm-wl-table" role="table" aria-label="Authorized players">
        <div className="gm-wl-head" role="row"><span>FLS ID</span><span>Character</span><span>Status</span><span></span></div>
        {whitelist.length === 0 && <p className="muted gm-wl-empty">No players are authorized yet.</p>}
        {whitelist.map((entry) => (
          <div className="gm-wl-row" role="row" key={entry.fls}>
            <span className="gm-mono">{entry.fls}</span>
            <span>{entry.found ? (entry.name || "Unnamed") : <em className="muted">unknown on this server</em>}</span>
            <span className={`gm-online ${entry.online.toLowerCase() === "online" ? "on" : "off"}`}>{entry.found ? entry.online : "—"}</span>
            <span><button type="button" className="gm-icon-danger" onClick={() => void remove(entry)} disabled={busy} aria-label={`Remove ${entry.fls}`}><Trash2 size={15} aria-hidden /></button></span>
          </div>
        ))}
      </div>
    </section>
  );
}
