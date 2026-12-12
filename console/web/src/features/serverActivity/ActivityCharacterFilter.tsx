import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check, Search } from "lucide-react";
import { api } from "../../api/client";

export type ActivityCharacter = { id: string; name: string };
const ALL_CHARACTERS = { id: "0", name: "All Characters" };

export function ActivityCharacterFilter({ players, selected, onSelect }: {
  players: ActivityCharacter[];
  selected: ActivityCharacter | null;
  onSelect: (player: ActivityCharacter | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [highlighted, setHighlighted] = useState(-1);
  const [result, setResult] = useState<{ query: string; players: ActivityCharacter[]; error?: string } | null>(null);
  const query = draft.trim();
  const current = result?.query === query ? result : null;
  const options = [ALL_CHARACTERS, ...(query ? current?.players ?? [] : players)];

  useEffect(() => {
    if (!open || !query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api<{ players: ActivityCharacter[] }>(`/api/server-activity?view=characters&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((data) => { if (!controller.signal.aborted) setResult({ query, players: data.players }); })
        .catch((cause) => { if (!controller.signal.aborted) setResult({ query, players: [], error: String(cause.message || cause) }); });
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [open, query]);

  function close() {
    setOpen(false);
    setDraft("");
    setHighlighted(-1);
    setResult(null);
  }

  function choose(option: ActivityCharacter) {
    onSelect(option.id === "0" ? null : option);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") close();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const next = event.key === "ArrowDown" ? (highlighted + 1) % options.length : highlighted > 0 ? highlighted - 1 : options.length - 1;
      setHighlighted(next);
      document.getElementById(`${id}-option-${next}`)?.scrollIntoView?.({ block: "nearest" });
    }
    if (event.key === "Enter" && open && options[highlighted]) {
      event.preventDefault();
      choose(options[highlighted]);
    }
  }

  return <div className="activity-character-filter" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}>
    <label htmlFor={id}>Character</label>
    <div className="activity-character-input">
      <Search size={16} aria-hidden="true" />
      <input id={id} type="text" role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={open ? `${id}-options` : undefined} aria-activedescendant={open && highlighted >= 0 ? `${id}-option-${highlighted}` : undefined}
        placeholder={open ? "Search Characters" : "All Characters"} autoComplete="off" maxLength={80}
        value={open ? draft : selected?.name ?? ""} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onKeyDown={handleKeyDown} onChange={(event) => { setDraft(event.target.value); setHighlighted(-1); setOpen(true); }} />
    </div>
    {open && <div className="activity-character-options">
      <ul id={`${id}-options`} role="listbox" aria-label="Matching Characters">
        {options.map((option, index) => <li key={option.id} id={`${id}-option-${index}`} role="option"
          aria-selected={option.id === (selected?.id ?? "0")} className={index === highlighted ? "active" : undefined}
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
          {option.id === "0" ? <span>All Characters</span> : <span data-no-translate dir="auto">{option.name}</span>}
          {option.id === (selected?.id ?? "0") && <Check size={15} aria-hidden="true" />}
        </li>)}
      </ul>
      {query && !current && <p role="status">Searching Characters…</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {current && !current.error && !current.players.length && <p role="status">No matching characters.</p>}
    </div>}
  </div>;
}
