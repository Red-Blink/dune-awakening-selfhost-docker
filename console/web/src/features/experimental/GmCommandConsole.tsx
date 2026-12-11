import { useCallback, useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { friendlyApiError } from "../../api/client";
import {
  gmConsoleApi,
  type GmRelayCategory, type GmRelayClient, type GmRelayCommand, type GmRelayEntry, type GmRelayParam, type GmRelayParamValues, type GmWhitelistEntry,
} from "./gmConsoleApi";

type Confirm = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

const STATUS_LABEL: Record<string, string> = {
  delivered: "Received by client",
  executed: "Executed",
  denied: "Denied",
  failed: "Failed",
};
const CATEGORY_STORAGE_KEY = "arrakis.gmConsoleCategory";

function relayTargetLabel(target: string, whitelist: GmWhitelistEntry[]) {
  if (target === "*") return "all authorized players";
  return whitelist.find((entry) => entry.fls === target)?.name || target;
}

function readStoredCategory() {
  try { return window.localStorage.getItem(CATEGORY_STORAGE_KEY) || ""; } catch { return ""; }
}

function defaultValues(command: GmRelayCommand): GmRelayParamValues {
  const values: GmRelayParamValues = {};
  for (const param of command.params) {
    if (param.type === "select") values[param.name] = param.options?.[0]?.value ?? "";
    else if (param.default !== undefined) values[param.name] = param.default;
    else values[param.name] = param.type === "bool" ? false : "";
  }
  return values;
}

// Item ids with names from the console's own item catalog, for the datalist.
function ItemInput({ id, value, placeholder, onChange }: { id: string; value: string; placeholder?: string; onChange: (value: string) => void }) {
  const [suggestions, setSuggestions] = useState<{ id: string; name?: string }[]>([]);
  useEffect(() => {
    const query = value.trim();
    if (query.length < 2) { setSuggestions([]); return; }
    const timer = window.setTimeout(() => {
      gmConsoleApi.itemSearch(query).then((r) => setSuggestions(r.rows || [])).catch(() => setSuggestions([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value]);
  return <>
    <input list={`${id}-list`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" aria-label="Item" />
    <datalist id={`${id}-list`}>
      {suggestions.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
    </datalist>
  </>;
}

function ParamInput({ commandKey, param, value, onChange }: { commandKey: string; param: GmRelayParam; value: string | number | boolean; onChange: (value: string | number | boolean) => void }) {
  const id = `gmp-${commandKey}-${param.name}`;
  let control;
  if (param.type === "bool") {
    control = <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  } else if (param.type === "select") {
    control = <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>
      {(param.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>;
  } else if (param.type === "int" || param.type === "float") {
    control = <input id={id} type="number" value={String(value)} min={param.min} max={param.max} step={param.type === "int" ? 1 : param.step ?? "any"} onChange={(e) => onChange(e.target.value)} />;
  } else if (param.type === "item") {
    control = <ItemInput id={id} value={String(value)} placeholder={param.placeholder} onChange={onChange} />;
  } else {
    control = <input id={id} type="text" value={String(value)} placeholder={param.placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" />;
  }
  return <label className={`gm-param gm-param-${param.type}`} htmlFor={param.type === "item" ? undefined : id}>
    <span>{param.label}{param.type === "int" || param.type === "float" ? ` (${param.min}–${param.max})` : ""}</span>
    {control}
  </label>;
}

function CommandRow({ command, disabled, onSend }: { command: GmRelayCommand; disabled: boolean; onSend: (command: GmRelayCommand, action: "on" | "off", params: GmRelayParamValues) => void }) {
  const [values, setValues] = useState<GmRelayParamValues>(() => defaultValues(command));
  const set = (name: string, value: string | number | boolean) => setValues((current) => ({ ...current, [name]: value }));
  return (
    <div className={`gm-cmd-row ${command.params.length ? "has-params" : ""}`}>
      <div className="gm-cmd-text">
        <strong>{command.label}{command.danger ? <span className="gm-cmd-danger" title="Affects the world or other players"> ⚠</span> : null}</strong>
        <span>{command.description}</span>
        {command.params.length > 0 && <div className="gm-params">
          {command.params.map((param) => <ParamInput key={param.name} commandKey={command.key} param={param} value={values[param.name]} onChange={(value) => set(param.name, value)} />)}
        </div>}
      </div>
      <div className="gm-cmd-actions">
        {command.kind === "switch" ? <>
          <button type="button" className="gm-primary" disabled={disabled} onClick={() => onSend(command, "on", values)} aria-label={`${command.label} on`}>On</button>
          <button type="button" disabled={disabled} onClick={() => onSend(command, "off", values)} aria-label={`${command.label} off`}>Off</button>
        </> : <button type="button" className="gm-primary" disabled={disabled} onClick={() => onSend(command, "on", values)} aria-label={`${command.label} ${command.kind === "toggle" ? "toggle" : "run"}`}>{command.kind === "toggle" ? "Toggle" : "Run"}</button>}
      </div>
    </div>
  );
}

export function CommandConsole({ whitelist, active, confirmAction }: { whitelist: GmWhitelistEntry[]; active: boolean; confirmAction: Confirm }) {
  const [categories, setCategories] = useState<GmRelayCategory[]>([]);
  const [category, setCategory] = useState(readStoredCategory);
  const [filter, setFilter] = useState("");
  const [recent, setRecent] = useState<GmRelayEntry[]>([]);
  const [clients, setClients] = useState<GmRelayClient[]>([]);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const players = useMemo(() => whitelist.filter((entry) => entry.found), [whitelist]);

  useEffect(() => {
    gmConsoleApi.relayCatalog().then((r) => setCategories(r.categories || [])).catch((err) => setError(friendlyApiError(err)));
  }, []);
  useEffect(() => {
    if (target) return;
    const online = players.find((entry) => entry.online.toLowerCase() === "online");
    const first = online || players[0];
    if (first) setTarget(first.fls);
  }, [players, target]);

  const refreshRecent = useCallback(() => {
    gmConsoleApi.relayRecent().then((r) => { setRecent(r.entries || []); setClients(r.clients || []); }).catch(() => {});
  }, []);
  useEffect(() => { refreshRecent(); }, [refreshRecent]);
  const pending = recent.some((entry) => !entry.expired && (entry.deliveries.length === 0 || entry.deliveries.some((d) => d.status === "delivered")));
  // Faster while a command is in flight; otherwise keep the connection status fresh.
  useEffect(() => {
    const timer = window.setInterval(refreshRecent, pending ? 2000 : 5000);
    return () => window.clearInterval(timer);
  }, [pending, refreshRecent]);
  const connected = (fls: string) => clients.find((client) => client.fls === fls && client.secondsAgo <= 15);
  const unidentified = clients.filter((client) => !client.fls && client.secondsAgo <= 30);
  const targetClient = target && target !== "*" ? connected(target) : undefined;

  const activeCategory = categories.find((entry) => entry.id === category) || categories[0];
  const search = filter.trim().toLowerCase();
  // A search looks across every category; otherwise only the chosen one is shown.
  const visibleGroups = search
    ? categories.flatMap((entry) => entry.groups.map((group) => ({
        title: `${entry.title} · ${group.title}`,
        commands: group.commands.filter((command) => `${command.label} ${command.description}`.toLowerCase().includes(search)),
      }))).filter((group) => group.commands.length)
    : activeCategory?.groups || [];

  function chooseCategory(id: string) {
    setCategory(id);
    setFilter("");
    try { window.localStorage.setItem(CATEGORY_STORAGE_KEY, id); } catch { /* per-viewer convenience only */ }
  }

  async function send(command: GmRelayCommand, action: "on" | "off", params: GmRelayParamValues) {
    if (!target) return;
    const who = relayTargetLabel(target, whitelist);
    const verb = command.kind === "switch" ? (action === "on" ? "Turn on" : "Turn off") : command.kind === "toggle" ? "Toggle" : "Run";
    if ((target === "*" || command.danger) && !(await confirmAction(`${verb} “${command.label}” for ${who}?`, {
      title: target === "*" ? "Apply GM command to everyone" : "Apply GM command", confirmLabel: target === "*" ? "Apply to all" : "Apply", danger: command.danger,
    }))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await gmConsoleApi.relay(target, command.key, action, params);
      // Commands the console runs itself (vehicle spawns) are server tasks, not
      // relay entries, so they do not show up under Recent commands.
      if (result?.message) setNotice(result.message);
      refreshRecent();
    } catch (err) {
      setError(friendlyApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gm-section">
      <h4>Apply a command to a player or everyone</h4>
      <p className="muted">
        The console acts as the game master: pick an authorized player, choose a category and run any command of the in-game GM interface.
        The command is picked up by that player’s client within a few seconds and runs exactly like the matching button in the GM menu.
      </p>
      <p className="muted gm-cmd-note">
        Requirements for the target: on the allow-list above, online, and running the client package (with the relay). The game only applies
        these commands to the player who issues them, so players without the client package cannot receive them. World commands (time, storms, …)
        run through the chosen player and affect the whole server; commands marked ⚠ ask for confirmation.
      </p>
      {!active && <p className="attention-text">The server gate is not active right now, so commands will be denied until it is.</p>}
      <label className="gm-target">Target
        <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target">
          {players.length === 0 && <option value="">No authorized players yet</option>}
          {players.map((entry) => <option key={entry.fls} value={entry.fls}>{entry.name || entry.fls}{entry.online.toLowerCase() === "online" ? " (online)" : " (offline)"}{connected(entry.fls) ? " · relay connected" : ""}</option>)}
          {players.length > 0 && <option value="*">Everyone on the allow-list</option>}
        </select>
      </label>
      {target && target !== "*" && (targetClient
        ? <p className="gm-relay-conn ok" role="status">Relay connected — the player’s client checked in {targetClient.secondsAgo}s ago{targetClient.via === "name" ? " (matched by character name)" : ""}.</p>
        : <p className="gm-relay-conn bad" role="status">No relay client from this player right now. Start the game with the latest client package (download above) and join the server; it checks in every two seconds.</p>)}
      {unidentified.map((client, index) => (
        <p key={`u${index}`} className="gm-relay-conn warn">A relay client is connected but could not be matched to an authorized player{client.name ? ` (character “${client.name}”)` : " (no character name reported yet — is the player in the game world?)"}.</p>
      ))}
      {error && <p role="alert" className="attention-text">{error}</p>}
      {notice && <p role="status" className="muted">{notice}</p>}

      <div className="gm-cat-bar">
        <nav className="gm-cat-tabs" role="tablist" aria-label="Command categories">
          {categories.map((entry) => (
            <button key={entry.id} type="button" role="tab" aria-selected={!search && activeCategory?.id === entry.id}
              className={!search && activeCategory?.id === entry.id ? "active" : ""} onClick={() => chooseCategory(entry.id)}>
              {entry.title}
              <span className="gm-cat-count">{entry.groups.reduce((sum, group) => sum + group.commands.length, 0)}</span>
            </button>
          ))}
        </nav>
        <label className="gm-cat-search">
          <Search size={15} aria-hidden />
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search all commands…" aria-label="Search commands" />
        </label>
      </div>

      {search && visibleGroups.length === 0 && <p className="muted">No command matches “{filter}”.</p>}
      {visibleGroups.map((group) => (
        <div key={group.title} className="gm-cmd-group">
          <h5>{group.title}</h5>
          <div className="gm-cmd-list">
            {group.commands.map((command) => <CommandRow key={command.key} command={command} disabled={!target || busy} onSend={(cmd, action, params) => void send(cmd, action, params)} />)}
          </div>
        </div>
      ))}

      <div className="gm-relay-history">
        <h5>Recent commands</h5>
        {recent.length === 0 && <p className="muted">No commands sent yet.</p>}
        {recent.slice(0, 10).map((entry) => {
          const deliveries = entry.deliveries;
          const summary = deliveries.length
            ? deliveries.map((d) => `${relayTargetLabel(d.fls, whitelist)}: ${STATUS_LABEL[d.status] || d.status}${d.message ? ` (${d.message})` : ""}`).join(" · ")
            : entry.expired ? "Not picked up — the player was offline or has no relay-enabled client" : "Waiting for the player’s client…";
          const ok = deliveries.some((d) => d.status === "executed");
          const bad = deliveries.some((d) => d.status === "denied" || d.status === "failed") || (entry.expired && deliveries.length === 0);
          const verb = entry.kind === "switch" ? (entry.action === "off" ? " off" : " on") : "";
          return (
            <div key={entry.id} className={`gm-relay-row ${ok ? "ok" : bad ? "bad" : "pending"}`}>
              <span className="gm-relay-what">{entry.label}{verb} → {relayTargetLabel(entry.target, whitelist)}</span>
              <span className="gm-relay-status">{summary}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
