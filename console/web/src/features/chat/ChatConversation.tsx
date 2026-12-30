import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, Copy, Ellipsis, Eye, Info, LogOut, Mail, MessageCircle, Scroll, Search, Send, TriangleAlert } from "lucide-react";
import { adminApi } from "../../api/admin";
import type { ChatRow } from "../../api/chat";
import { friendlyApiError } from "../../api/client";
import { playersApi } from "../../api/players";
import { copyText } from "../../lib/clipboard";
import { useFloatingFrame } from "../../skins/frame";
import { Avatar, Dialog, Empty, Menu, MenuButton, RowActions, RunButton, toast, useContextMenu, type MenuItem } from "../../spatial";
import { chatContextLines } from "./chatContext";
import { splitContext, type ChatChannel, type ChatPerson, type SentMessage } from "./chatChannels";

export const TEMPLATES = [
  { label: "Restart Soon", title: "Scheduled Restart", text: "Server maintenance starts in 15 minutes. Find a safe place." },
  { label: "Event Starts", title: "Community Event", text: "The event starts in 15 minutes. See you there!" },
  { label: "Storm Warning", title: "Coriolis Storm", text: "A Coriolis storm reaches the Deep Desert soon. Bring your vehicles home." },
  { label: "Thank You", title: "Thank You", text: "Thanks for playing with us today. See you on Arrakis." }
];

const JOIN_MS = 5 * 60_000;
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
type Entry = { id: string; at: string; row?: ChatRow; sent?: SentMessage };

function mark(text: string, query: string) {
  const words = query.toLowerCase(), at = words && text.toLowerCase().length === text.length ? text.toLowerCase().indexOf(words) : -1;
  return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + words.length)}</mark>{text.slice(at + words.length)}</>;
}

export function personFor(row: ChatRow, people: ChatPerson[]) {
  return people.find((person) => person.fls && person.fls === row.sender) || people.find((person) => row.senderName && person.name === row.senderName);
}

/** The menu of a player, from a message or from the list beside it. */
export function usePersonMenu(onSearch: (name: string) => void) {
  const [open, setOpen] = useState<{ name: string; person?: ChatPerson; row?: ChatRow; anchor?: HTMLElement; at?: { x: number; y: number } } | null>(null);
  const [writeTo, setWriteTo] = useState<ChatPerson | null>(null);
  const context = useContextMenu();
  const items = (name: string, person?: ChatPerson, row?: ChatRow): MenuItem[] => [
    { heading: person ? `${name}, ${person.online ? person.map : "Offline"}` : name },
    ...(row ? [{ label: "Copy Message", icon: Copy, run: () => { copyText(row.text).then(() => toast("Message Copied", { ms: 2200 }), () => toast("Copy Failed", { tone: "danger", text: "Could not copy automatically. Select the value and copy it manually." })); } }] : []),
    { label: "Only Their Messages", icon: Search, run: () => onSearch(name) },
    ...(person ? [{ label: "Leave a Login Message", note: "Shown the next time they join", icon: Mail, run: () => setWriteTo(person) }] : []),
    ...(person?.online && person.actionId ? ["-" as const, { label: "Kick Player", note: "They can join again", icon: LogOut, danger: true, hold: true, run: () => { playersApi.kick(person.actionId).then(() => toast("Kick Sent", { text: `${name} is being disconnected.`, tone: "info" }), (error) => toast("Kick Failed", { text: friendlyApiError(error), tone: "danger" })); } }] : [])
  ];
  return {
    items,
    fromButton: (name: string, person?: ChatPerson, row?: ChatRow) => (event: React.MouseEvent<HTMLElement>) => setOpen({ name, person, row, anchor: event.currentTarget }),
    fromPoint: (name: string, person?: ChatPerson, row?: ChatRow) => context.open(items(name, person, row)),
    element: <>
      {open && <Menu items={items(open.name, open.person, open.row)} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {context.element}
      {writeTo && <LoginMessage person={writeTo} onClose={() => setWriteTo(null)} />}
    </>
  };
}

function LoginMessage({ person, onClose }: { person: ChatPerson; onClose: () => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  return <Dialog title={`Message ${person.name}`} width={440} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button>
    <RunButton className="sp-btn primary" disabled={!text.trim()} busyLabel="Saving…" doneLabel="Queued" onError={setError} run={async () => { setError(""); await adminApi.queuePlayerLoginMessage([person.id], text.trim()); window.setTimeout(onClose, 700); }}><Send size={16} aria-hidden="true" />Queue Message</RunButton></>}>
    <label className="sp-field"><span>Login Message</span><textarea rows={3} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} /><small>Only this player sees it, the next time they join.</small></label>
    {error && <div className="sp-note bad" role="alert"><TriangleAlert size={17} aria-hidden="true" /><span>{error}</span></div>}
  </Dialog>;
}

export function ChatMessages({ channel, rows, sent, people, query, loading, off, earlier, later, menu }: {
  channel: ChatChannel; rows: ChatRow[]; sent: SentMessage[]; people: ChatPerson[]; query: string; loading: boolean; off: boolean;
  earlier?: () => void; later?: () => void; menu: ReturnType<typeof usePersonMenu>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const floating = useFloatingFrame();
  const stick = useRef(true);
  // Rows come newest first; the conversation reads downwards like in the game.
  const oldest = rows.at(-1)?.capturedAt || "";
  const entries: Entry[] = [...rows.map((row) => ({ id: row.id, at: row.capturedAt, row })), ...sent.filter((message) => !earlier || message.at >= oldest).map((message) => ({ id: message.id, at: message.at, sent: message }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = entries.at(-1)?.id;
  useEffect(() => { stick.current = true; }, [channel.id, later === undefined, query]);
  useEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [channel.id, last, entries.length]);
  const known = useRef({ channel: channel.id, last: "" });
  if (known.current.channel !== channel.id) known.current = { channel: channel.id, last: "" };
  if (!known.current.last && entries.length) known.current.last = entries.at(-1)!.at;

  return <div ref={box} className="sp-chat-scroll" role="log" aria-label="Chat Messages" tabIndex={0} onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
    {off && <div className="sp-note"><Info size={17} aria-hidden="true" /><span>Collection is off. Turn it on under Chat Collection to see new messages; stored ones stay until they expire.</span></div>}
    {earlier && <button type="button" className="sp-btn sm ghost sp-chat-page" onClick={earlier}>Earlier Messages</button>}
    {!entries.length && <Empty icon={query ? Search : MessageCircle} title={loading ? <span className="loading-dots">Loading Chat</span> : query ? "No Messages Found" : "Quiet in Here"}>{loading ? undefined : query ? "Try another word or channel." : "New messages appear as players write them."}</Empty>}
    {entries.map(({ id, at, row, sent: own }, index) => {
      const before = entries[index - 1], day = new Date(at).toDateString();
      const newDay = !before || new Date(before.at).toDateString() !== day;
      const joined = !newDay && !query && (row ? before.row?.sender === row.sender && before.row.context === row.context && before.row.channel === row.channel : Boolean(before.sent)) && Date.parse(at) - Date.parse(before.at) < JOIN_MS;
      const name = row ? row.senderName || row.sender : "Server", person = row && personFor(row, people);
      return <div key={id}>
        {newDay && <div className="sp-chat-day"><span>{day === new Date().toDateString() ? "Today" : <span data-no-translate>{dayFormat.format(new Date(at))}</span>}</span></div>}
        <article className={`sp-chat-message ${row ? "" : "own"} ${joined ? "joined" : ""} ${at > known.current.last ? "in" : ""}`} onContextMenu={row ? menu.fromPoint(name, person, row) : undefined}>
          {row && (joined ? <span /> : <button type="button" className="sp-chat-face" aria-label={`Actions for ${name}`} onClick={menu.fromButton(name, person, row)}><Avatar name={name} /></button>)}
          <div>
            {!joined && <header>
              <strong title={row?.senderName ? row.sender : undefined}>{row ? <span data-no-translate>{name}</span> : "Server"}</strong>
              {person && !person.online && <span>Offline</span>}
              {row && channel.kind === "All" && <span data-no-translate title={row.context}>{[row.channel, chatContextLines(row)[0]].filter(Boolean).join(", ")}</span>}
              <time dateTime={at} title={new Date(at).toLocaleString()} data-no-translate>{timeFormat.format(new Date(at))}</time>
            </header>}
            <p data-no-translate>{mark(row ? row.text : own!.text, query)}</p>
            {own && !own.delivered && <small className="sp-bad">Not Delivered</small>}
          </div>
          {row && floating && <button type="button" className="sp-btn ghost square sm sp-chat-dots" aria-label={`Message Actions for ${name}`} onClick={menu.fromButton(name, person, row)}><Ellipsis size={16} aria-hidden="true" /></button>}
          {row && !floating && <RowActions className="sp-chat-actions" label={`Message Actions for ${name}`} items={menu.items(name, person, row)} />}
        </article>
      </div>;
    })}
    {later && <button type="button" className="sp-btn sm ghost sp-chat-page" onClick={later}>Later Messages</button>}
  </div>;
}

export function Composer({ channel, reach, onSent }: { channel: ChatChannel; reach: number | null; onSent: () => Promise<void> | void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setResult(null); }, [channel.id]);
  if (channel.kind !== "Map") return <footer className="sp-chat-read"><Eye size={16} aria-hidden="true" /><span>{channel.kind === "Guild" ? "Guild chat is read only. The game lets the server write to maps, not to guilds." : channel.kind === "Proximity" ? "Proximity chat is read only. Private whispers are never collected." : "Choose a map to write to its players."}</span></footer>;
  async function send(event: FormEvent) {
    event.preventDefault();
    const message = text.trim();
    if (!message) { input.current?.focus(); return; }
    const { region, dimension } = splitContext(channel.context);
    setBusy(true);
    setResult(null);
    try {
      const response = await adminApi.mapChat(region, dimension, message);
      if (response.supported === false) throw new Error(response.reason || "The message could not be sent.");
      setText("");
      setResult({ ok: true, text: response.note || "Message Sent" });
      await onSent();
    } catch (error) {
      setResult({ ok: false, text: friendlyApiError(error) });
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }
  return <footer>
    <form onSubmit={(event) => { void send(event); }}>
      <input ref={input} aria-label="Message" value={text} maxLength={500} autoComplete="off" placeholder={`Write to ${channel.name} as Server`} onChange={(event) => setText(event.target.value)} />
      <MenuButton label="Insert Template" icon={Scroll} items={TEMPLATES.map((template) => ({ label: template.label, note: template.text, run: () => { setText(template.text); input.current?.focus(); } }))} />
      <button type="submit" className="sp-btn primary" disabled={busy} aria-label="Send">{busy ? <span className="sp-spinner" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}<span>Send</span></button>
    </form>
    <p role="status" className={result ? result.ok ? "sp-ok" : "sp-bad" : ""}>{result ? result.text : reach === null ? "The players on this map are not known." : reach ? <span>Reaches {reach} {reach === 1 ? "player" : "players"} on this map.</span> : "Nobody is on this map right now."}</p>
  </footer>;
}

export function PeopleHere({ people, channel, menu }: { people: ChatPerson[] | null; channel: ChatChannel; menu: ReturnType<typeof usePersonMenu> }) {
  return <aside className="sp-card sp-chat-side sp-chat-people" aria-label="Online Here"><h3>Online Here</h3>
    {people?.map((person) => <button type="button" key={person.id} onClick={menu.fromButton(person.name, person)}><Avatar name={person.name} /><span><strong data-no-translate>{person.name}</strong><small data-no-translate>{channel.kind === "Map" ? person.guild : person.map}</small></span></button>)}
    {!people?.length && <p>{people ? "Nobody right now." : "Not available with your permissions."}</p>}
  </aside>;
}
