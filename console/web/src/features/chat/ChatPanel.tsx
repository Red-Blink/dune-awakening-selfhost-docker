import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Map as MapIcon, Megaphone, MessageCircle, MessagesSquare, RefreshCw, Settings2, Shield, Trash2, Volume2 } from "lucide-react";
import { adminApi } from "../../api/admin";
import { chatApi, type ChatHistory, type ChatRow, type ChatSettings } from "../../api/chat";
import { guildsApi, type GuildDirectory } from "../../api/guilds";
import { liveMapApi } from "../../api/liveMap";
import { playersApi } from "../../api/players";
import { Actions, Dialog, HoldButton, MenuButton, PageHead, SearchExpand, Segments, Setting, toast } from "../../spatial";
import { ChatAnnouncements, ComposeDialog, type ComposePreset } from "./ChatAnnouncements";
import { ChatMessages, Composer, PeopleHere, usePersonMenu } from "./ChatConversation";
import { buildChannels, peopleIn, readPeople, readSentMessages, rowChannel, sentTo, splitContext, type ChatChannel, type ChatPerson, type SentMessage } from "./chatChannels";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";

const STATE_LABELS: Record<string, string> = { disabled: "Collection Off", starting: "Connecting", recording: "Collecting", unavailable: "Connection Unavailable", "storage-error": "Storage Needs Attention" };
const POLL_MS = 5000, PEOPLE_MS = 20_000, PAGE = 100, SEARCH_MS = 300;
const SEEN_KEY = "arrakis.chatSeen";
const ALL: ChatChannel = { id: "All", kind: "All", name: "All Channels", context: "" };
const KIND_ICONS = { Map: MapIcon, Guild: Shield, Proximity: Volume2, All: MessagesSquare };
type Seen = { since: string; channels: Record<string, string> };

function readSeen(): Seen {
  try { const stored = JSON.parse(window.localStorage.getItem(SEEN_KEY) || "null") as Seen | null; if (stored?.since && stored.channels) return stored; } catch { /* start fresh */ }
  // Everything before the first visit counts as read.
  return { since: new Date().toISOString(), channels: {} };
}

export function ChatPanel({ onError }: { onError: (text: string) => void }) {
  const floating = useFloatingFrame();
  const [tab, setTab] = useState<"talk" | "announcements">("talk");
  const [data, setData] = useState<ChatHistory | null>(null);
  const [recent, setRecent] = useState<ChatRow[]>([]);
  const [services, setServices] = useState<Record<string, unknown>[]>([]);
  const [directory, setDirectory] = useState<GuildDirectory | null>(null);
  const [players, setPlayers] = useState<Record<string, unknown>[] | null>(null);
  const [sent, setSent] = useState<SentMessage[] | null>(null);
  const [channelId, setChannelId] = useState("");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [seen, setSeen] = useState(readSeen);
  const [settings, setSettings] = useState<ChatSettings>({ enabled: false, retentionDays: 7 });
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState<{ preset?: ComposePreset } | null>(null);
  const generation = useRef(0);
  const shownFor = useRef("");

  const people = useMemo<ChatPerson[]>(() => readPeople(players || [], directory || {}), [players, directory]);
  const channels = useMemo(() => buildChannels(services, directory?.guilds || [], recent), [services, directory, recent]);
  const channel = channelId === ALL.id ? ALL : channels.find((item) => item.id === channelId) || channels[0];
  const several = channel.kind === "Map" && channels.filter((item) => item.kind === "Map" && splitContext(item.context).region === splitContext(channel.context).region).length > 1;
  const here = peopleIn(channel, people, several);

  // Who is where, and what the Console sent. Each may be missing without permission; the page works without them.
  const loadSent = useCallback(async () => {
    try { setSent(readSentMessages((await adminApi.history()).stdout || "")); } catch { setSent(null); }
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      if (document.hidden) return;
      const [online, maps, guilds] = await Promise.allSettled([playersApi.online(), liveMapApi.services(), guildsApi.directory()]);
      if (!active) return;
      setPlayers(online.status === "fulfilled" ? online.value.rows : null);
      if (maps.status === "fulfilled") setServices((maps.value.rows || []) as unknown as Record<string, unknown>[]);
      if (guilds.status === "fulfilled") setDirectory(guilds.value);
    }
    void load(); void loadSent();
    const timer = window.setInterval(() => { void load(); }, PEOPLE_MS);
    // Reading the history starts a script on the host. Every send reloads it anyway.
    const sentTimer = window.setInterval(() => { if (!document.hidden) void loadSent(); }, 60000);
    return () => { active = false; window.clearInterval(timer); window.clearInterval(sentTimer); };
  }, [refresh, loadSent]);

  // The newest messages of every channel: they make the channel list and its counts.
  const paused = showSettings || busy;
  useEffect(() => {
    if (paused) return undefined;
    let active = true;
    const load = () => { if (!document.hidden) chatApi.history({ q: "", context: "", channel: "", page: 0, limit: 200 }).then((result) => { if (active) setRecent(result.rows); }).catch(() => undefined); };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [paused, refresh]);

  useEffect(() => {
    if (draft.trim() === query) return undefined;
    const timer = window.setTimeout(() => { setQuery(draft.trim()); setPage(0); }, SEARCH_MS);
    return () => window.clearTimeout(timer);
  }, [draft, query]);

  // The open conversation. Only its newest page refreshes by itself.
  useEffect(() => {
    if (paused) return undefined;
    let active = true;
    const wanted = `${channel.id}|${query}|${page}`;
    if (shownFor.current !== wanted) setLoading(true);
    async function load() {
      const id = ++generation.current;
      try {
        const result = await chatApi.history({ q: query, context: channel.context, channel: channel.kind === "All" ? "" : channel.kind, page, limit: PAGE });
        if (!active || generation.current !== id) return;
        shownFor.current = wanted;
        setData(result);
        setLoading(false);
      } catch (error) {
        if (!active || generation.current !== id) return;
        setData(null);
        setLoading(false);
        onError(error instanceof Error ? error.message : String(error));
      }
    }
    void load();
    if (page) return () => { active = false; };
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [channel.id, channel.context, channel.kind, query, page, refresh, paused, onError]);

  // The filter of the API also finds longer ids ("HaggaBasin.1" in "HaggaBasin.10").
  const fresh = shownFor.current === `${channel.id}|${query}|${page}`;
  const rows = !fresh || !data ? [] : channel.kind === "All" ? data.rows : data.rows.filter((row) => rowChannel(row) === channel.id);
  const newest = rows[0]?.capturedAt || "";
  const store = useCallback((next: Seen) => { try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(next)); } catch { /* per-viewer convenience only */ } return next; }, []);
  useEffect(() => { setSeen((current) => store(current)); }, [store]);
  useEffect(() => {
    if (tab !== "talk" || page || query || !newest) return;
    setSeen((current) => (current.channels[channel.id] || "") >= newest ? current : store({ ...current, channels: { ...current.channels, [channel.id]: newest } }));
  }, [tab, page, query, newest, channel.id, store]);
  const unread = (item: ChatChannel) => item.id === channel.id && tab === "talk" ? 0 : recent.filter((row) => rowChannel(row) === item.id && row.capturedAt > (seen.channels[item.id] || seen.since)).length;

  function choose(id: string) { setChannelId(id); setPage(0); setDraft(""); setQuery(""); }
  const menu = usePersonMenu((name) => { setDraft(name); setQuery(name); setPage(0); });
  const reach = (context: string | null) => players === null ? null : context === null ? people.filter((person) => person.online).length : (() => { const target = channels.find((item) => item.context === context); return target ? peopleIn(target, people, channels.filter((item) => item.kind === "Map" && splitContext(item.context).region === splitContext(context).region).length > 1).length : null; })();

  async function save() {
    setBusy(true); onError("");
    try { await chatApi.save(settings); setShowSettings(false); setPage(0); toast("Chat Collection Saved"); }
    catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  async function clear() {
    setBusy(true); onError("");
    try { await chatApi.clear(); setRecent([]); setData(null); setShowSettings(false); setPage(0); toast("Chat History Cleared"); }
    catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  const status = data ? STATE_LABELS[data.state] || "Unavailable" : loading ? <span className="loading-dots">Loading</span> : "Unavailable";
  const pages = Math.max(1, Math.ceil((data?.total || 0) / PAGE));
  const groups = [["Maps", channels.filter((item) => item.kind === "Map")], ["Guilds", channels.filter((item) => item.kind === "Guild")], ["", channels.filter((item) => item.kind === "Proximity")]] as const;

  return <section className="sp-stack sp-chat">
    <PageHead title="Chat" intro="Follow what players write in the game, and speak to them as the server.">
      <Actions
        primary={<button type="button" className="sp-btn primary" onClick={() => setCompose({})}><Megaphone size={16} aria-hidden="true" />New Announcement</button>}
        more={[
          data?.canConfigure && { label: "Chat Collection", title: "What is stored and for how long", note: floating ? "What is stored and for how long" : undefined, icon: Settings2, run: () => { setSettings(data.settings); setShowSettings(true); } },
          { label: "All Channels", title: "Read and search everything at once", note: floating ? "Read and search everything at once" : undefined, icon: MessagesSquare, checked: channel.id === ALL.id, run: () => { setTab("talk"); choose(channel.id === ALL.id ? "" : ALL.id); } },
          { label: "Reload Messages", icon: RefreshCw, run: () => setRefresh((count) => count + 1) }
        ]}
      />
    </PageHead>
    <Segments label="Chat View" value={tab} onChange={setTab} items={[{ id: "talk", label: "Conversations", icon: MessageCircle }, { id: "announcements", label: "Announcements", icon: Megaphone }]} />
    {tab === "announcements" ? <ChatAnnouncements channels={channels} sent={sent} version={refresh} onChanged={loadSent} onAgain={(preset) => setCompose({ preset })} /> : <div className="sp-chat-layout">
      <nav className="sp-card sp-chat-side" aria-label="Channels">{groups.map(([title, items]) => items.length > 0 && <div key={title}>{title && <h3>{title}</h3>}{items.map((item) => {
        const Icon = KIND_ICONS[item.kind], count = unread(item);
        return <button type="button" key={item.id} aria-current={item.id === channel.id ? "true" : undefined} onClick={() => choose(item.id)}><Icon size={16} aria-hidden="true" /><span data-no-translate={item.kind === "Guild" ? "" : undefined}>{item.name}</span>{count > 0 && <small aria-label={`${count} new`}>{count}</small>}</button>;
      })}</div>)}</nav>
      <section className="sp-card flush sp-chat-talk" aria-label="Conversation" aria-busy={loading}>
        <header>
          <MenuButton className="sp-chat-pick" text={channel.name} icon={KIND_ICONS[channel.kind]} items={[...channels, ALL].map((item) => ({ label: item.name, note: unread(item) ? `${unread(item)} new` : item.kind === "All" ? undefined : item.kind, icon: KIND_ICONS[item.kind], checked: item.id === channel.id, run: () => choose(item.id) }))} />
          <h2 data-no-translate={channel.kind === "Guild" ? "" : undefined}>{channel.name}</h2>
          <span className={`sp-badge ${data?.state === "recording" ? "ok" : data?.state === "disabled" ? "warn" : data && data.state !== "starting" ? "bad" : ""}`} role="status">{status}</span>
          <SearchExpand label="Search Messages" width={240} value={draft} onChange={(value) => setDraft(value.slice(0, 200))} />
        </header>
        {data && ["unavailable", "storage-error"].includes(data.state) && <p className="sp-note bad">{data.state === "storage-error" ? "Chat storage needs attention. Existing data has been preserved." : "Chat collection cannot connect to RabbitMQ. It will retry automatically."}</p>}
        <ChatMessages channel={channel} rows={rows} sent={page || query || !sent ? [] : sent.filter((message) => sentTo(message, channel))} people={people} query={query} loading={loading} off={data?.state === "disabled"}
          earlier={page + 1 < pages ? () => setPage(page + 1) : undefined} later={page ? () => setPage(page - 1) : undefined} menu={menu} />
        <Composer channel={channel} reach={players === null ? null : here.length} onSent={loadSent} />
      </section>
      <PeopleHere people={players === null ? null : here} channel={channel} menu={menu} />
    </div>}
    {menu.element}
    {compose && <ComposeDialog preset={compose.preset} channels={channels} reach={reach} onClose={() => setCompose(null)} onDone={async () => { setRefresh((count) => count + 1); await loadSent(); setTab("announcements"); }} />}
    {showSettings && data?.canConfigure && <Dialog title="Chat Collection" onClose={() => setShowSettings(false)} footer={<><button type="button" className="sp-btn ghost" onClick={() => setShowSettings(false)}>Cancel</button><button type="button" className="sp-btn primary" onClick={save} disabled={busy}>Save</button></>}>
      <Setting id="chat-collect" title="Collect New Messages" note="Map, guild and proximity chat. Private whispers never reach the recorder." checked={settings.enabled} onChange={(enabled) => setSettings({ ...settings, enabled })} />
      <label className="sp-field sp-chat-keep"><span>Keep History for <output>{settings.retentionDays} {settings.retentionDays === 1 ? "Day" : "Days"}</output></span><input aria-label="Retention days" type="range" min={1} max={30} value={settings.retentionDays} onChange={(event) => setSettings({ ...settings, retentionDays: Number(event.target.value) })} /><small>History is limited to 5,000 messages and 10 MiB. The oldest messages are removed first. Collection starts with new messages; earlier chat cannot be recovered.</small></label>
      <div className="sp-chat-clear"><p>Delete all stored chat history. This cannot be undone.</p><HoldButton onConfirm={() => { void clear(); }} disabled={busy}><Trash2 size={16} aria-hidden="true" />Hold to Clear</HoldButton></div>
    </Dialog>}
  </section>;
}
