import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { playersApi } from "../../api/players";
import { friendlyMapName } from "../maps/mapNames";
import { friendlyInlineError } from "../players/playerAdminUtils";

export type LoginMessageRecipient = { id: string; name: string; status: string; map: string };

export function LoginMessageRecipients({ selected, onChange, disabled, active }: {
  selected: LoginMessageRecipient[];
  onChange: (next: LoginMessageRecipient[]) => void;
  disabled: boolean;
  active: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [result, setResult] = useState<{ query: string; players: LoginMessageRecipient[]; error?: string } | null>(null);
  const query = search.trim();
  const current = result?.query === query ? result : null;
  const players = current?.players || [];
  const expanded = active && !disabled && open && Boolean(query);
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    if (!active || !query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await playersApi.list({ q: query, status: "all", pageSize: 25 }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const players = response.rows.flatMap((row) => {
          const id = String(row.actor_id || "");
          const name = String(row.character_name || "").trim();
          return id && name ? [{ id, name, status: String(row.online_status || ""), map: row.partitionMap ? friendlyMapName(row.partitionMap) : "" }] : [];
        });
        setResult({ query, players });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ query, players: [], error: friendlyInlineError(error) });
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, query]);

  function toggle(recipient: LoginMessageRecipient) {
    if (disabled) return;
    const alreadySelected = selected.some(({ id }) => id === recipient.id);
    onChange(alreadySelected ? selected.filter(({ id }) => id !== recipient.id) : [...selected, recipient]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setOpen(false);
      setHighlighted(-1);
      return;
    }
    if (!players.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const index = event.key === "ArrowDown" ? (highlighted + 1) % players.length : (highlighted > 0 ? highlighted - 1 : players.length - 1);
      setHighlighted(index);
      document.getElementById(optionId(index))?.scrollIntoView?.({ block: "nearest" });
    } else if (expanded && event.key === "Enter" && players[highlighted]) {
      event.preventDefault();
      toggle(players[highlighted]);
    }
  }

  return <div className="login-message-recipients">
    <label htmlFor={`${id}-search`}>Recipients</label>
    {selected.length > 0 && <ul className="login-recipient-chips">
      {selected.map((player) => <li key={player.id}>
        <span data-no-translate dir="auto">{player.name}</span>
        <button type="button" aria-label={`Remove ${player.name}`} data-no-translate disabled={disabled} onClick={() => toggle(player)}>
          <X size={14} aria-hidden="true" />
        </button>
      </li>)}
    </ul>}
    <div className="login-recipient-picker" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false);
        setHighlighted(-1);
      }
    }}>
      <div className="login-recipient-input">
        <Search size={16} aria-hidden="true" />
        <input id={`${id}-search`} type="search" role="combobox" aria-autocomplete="list" aria-expanded={expanded}
          aria-controls={`${id}-results`} aria-activedescendant={expanded && players[highlighted] ? optionId(highlighted) : undefined}
          placeholder="Search by player name" maxLength={100} autoComplete="off" disabled={disabled} value={search}
          onFocus={() => setOpen(true)} onKeyDown={handleKeyDown} onChange={(event) => {
            setSearch(event.target.value);
            if (event.target.value.trim() !== query) setResult(null);
            setHighlighted(-1);
            setOpen(true);
          }} />
      </div>
      {expanded && <div className="login-recipient-popover">
        {!current && <p className="muted" role="status">Searching Players…</p>}
        {current?.error && <p className="danger-note" role="alert">{current.error}</p>}
        {current && !current.error && !players.length && <p className="muted" role="status">No players matched that search.</p>}
        <ul id={`${id}-results`} role="listbox" aria-label="Matching Players" aria-multiselectable="true" aria-busy={!current}>
          {players.map((player, index) => {
            const checked = selected.some(({ id }) => id === player.id);
            return <li id={optionId(index)} key={player.id} role="option" aria-selected={checked}
              className={highlighted === index ? "highlighted" : ""} onMouseDown={(event) => event.preventDefault()} onClick={() => toggle(player)}>
              <span><strong data-no-translate dir="auto">{player.name}</strong><small data-no-translate>{[player.status, player.map].filter(Boolean).join(" · ")}</small></span>
              {checked ? <Check size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
            </li>;
          })}
        </ul>
      </div>}
    </div>
  </div>;
}
