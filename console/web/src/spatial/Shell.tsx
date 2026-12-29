import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, Bug, ChevronRight, CircleHelp, Coffee, Command, ExternalLink, Globe, Hammer, LogOut, MessageCircle, Palette as PaletteIcon, PanelLeftClose, PanelLeftOpen, Power, RefreshCw, Wand2 } from "lucide-react";
import { SearchExpand, Segments, type SegmentItem } from "./controls";
import { useGlide } from "./glide";
import "./workspace.css";
import { DetailPage, Dialog, MenuButton, type MenuItem } from "./overlays";

export type ShellPage = { id: string; label: string; icon: ReactNode; onOpen: () => void };
export type ShellSpace = { id: string; label: string; icon: ReactNode; pages: ShellPage[]; indicator?: ReactNode };
export type ShellStatus = { label: string; tone: string };

function useMedia(queryString: string) {
  const query = typeof window.matchMedia === "function" ? window.matchMedia(queryString) : null;
  const [narrow, setNarrow] = useState(Boolean(query?.matches));
  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia(queryString) : null;
    if (!media) return undefined;
    const update = () => setNarrow(media.matches);
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [queryString]);
  return narrow;
}

/** One button per section. The active section exposes its pages across the top. */
export function SpatialShell({ spaces, activePage, status, onOpenStatus, onOpenUpdates, onLanguage, languageOpen, onSignOut, onHome, brandTitle, version, versionBadge, community, updateAvailable, power, launchers, links, footer, overlays, children }: {
  spaces: ShellSpace[]; activePage: string; status: ShellStatus; onOpenStatus: () => void; onOpenUpdates: () => void; onLanguage: () => void; languageOpen: boolean; onSignOut: () => void; onHome: () => void; brandTitle: string;
  version: string; versionBadge?: ReactNode; community?: ReactNode; updateAvailable: boolean; power: MenuItem[];
  /** Theme and skin buttons with their dialogs. Shown directly in the full layout and via Help in compact mode. */ launchers: ReactNode; links: { discord: string; support: string; docs: string; builder: string; listing?: string }; footer: ReactNode; overlays?: ReactNode; children: ReactNode;
}) {
  const narrow = useMedia("(max-width: 760px)");
  const singleRow = useMedia("(min-width: 1380px)");
  const wide = useMedia("(min-width: 1001px)");
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem("dune-console:compact-navigation") === "true"; } catch { return false; }
  });
  const directory = wide && !compact;
  function toggleNavigation() {
    setCompact(!compact);
    try { localStorage.setItem("dune-console:compact-navigation", String(!compact)); } catch { /* storage unavailable */ }
  }
  const rail = useRef<HTMLElement>(null);
  useEffect(() => {
    const list = rail.current;
    const selected = list?.querySelector<HTMLElement>("[aria-current]");
    if (!directory || !list || !selected) return;
    const box = list.getBoundingClientRect(), item = selected.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop += item.top - box.top - 10;
    if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom + 10;
  }, [activePage, directory]);
  const [query, setQuery] = useState("");
  const [palette, setPalette] = useState(false);
  const spaceIndex = Math.max(0, spaces.findIndex((space) => space.pages.some((page) => page.id === activePage)));
  const space = spaces[spaceIndex];
  const known = Boolean(space?.pages.some((page) => page.id === activePage));
  const lastPage = useRef<Record<string, string>>({});
  useEffect(() => {
    if (space && known) lastPage.current[space.id] = activePage;
  }, [space, known, activePage]);
  function openSpace(item: ShellSpace) {
    const page = item.pages.find((entry) => entry.id === lastPage.current[item.id]) ?? item.pages[0];
    if (page?.id === activePage) window.scrollTo?.({ top: 0 });
    page?.onOpen();
  }
  useGlide(rail, `${known ? space?.id : ""}|${spaces.length}|${narrow}|${directory}`);
  useEffect(() => { window.scrollTo?.({ top: 0 }); }, [activePage]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('.modal-overlay, [role="dialog"][aria-modal="true"]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setPalette(true); return; }
      const typing = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true]");
      if (event.key === "/" && !typing) {
        const search = document.querySelector<HTMLElement>(".sp-page .sp-search-go, .sp-page .sp-search.open input")
          || document.querySelector<HTMLElement>(".sp-topbar .sp-search-go, .sp-topbar .sp-search.open input");
        if (search) {
          event.preventDefault();
          if (search instanceof HTMLInputElement) search.focus();
          else search.click();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const pages = useMemo(() => spaces.flatMap((item) => item.pages.map((page) => ({ ...page, space: item.label }))), [spaces]);
  const pageItems = (space?.pages || []).map((page): SegmentItem<string> => ({ id: page.id, label: page.label, mark: page.icon }));
  const launcherBox = useRef<HTMLDivElement>(null);
  // Found by a fixed name, because labels are translated in place.
  const launch = (name: "theme" | "skin") => () => launcherBox.current?.querySelector<HTMLButtonElement>(`[data-launch="${name}"]`)?.click();
  const language = <button type="button" className="sp-btn ghost square" title="Console Language" aria-label="Console Language" aria-haspopup="dialog" aria-expanded={languageOpen} onClick={onLanguage}><Globe size={16} aria-hidden="true" /></button>;
  const help = <MenuButton className="ghost" icon={CircleHelp} label="Help and Community" items={[
    { label: "Command Palette", icon: Command, kbd: "⌘K", run: () => setPalette(true) },
    !directory && { label: "Console Theme", icon: PaletteIcon, run: launch("theme") },
    !directory && { label: "Skin & Layout Studio", icon: Wand2, run: launch("skin") },
    { label: updateAvailable ? "Console Update Available" : "Console Version", note: version, icon: RefreshCw, run: onOpenUpdates }, "-",
    { label: "Documentation", icon: BookOpen, href: links.docs }, { label: "Base Builder", icon: Hammer, href: links.builder },
    links.listing ? { label: "Public Server Listing", icon: ExternalLink, href: links.listing } : null,
    { label: "Join Discord", icon: MessageCircle, href: links.discord }, { label: "Report Issues", icon: Bug, href: links.discord }, { label: "Help Keep Dune Docker Running", icon: Coffee, href: links.support }, "-",
    !directory && { label: "Sign Out", icon: LogOut, run: onSignOut }
  ]} />;
  return <>
    <div className={directory ? "sp-shell sp-directory" : "sp-shell"}>
      <aside className="sp-rail">
        <button type="button" className="sp-brand" title={brandTitle} aria-label="Open Home" onClick={onHome}><img src="/dune-docker-logo.png" alt="" />{directory && <span>{brandTitle}</span>}</button>
        <nav ref={rail} className={directory ? "sp-rail-nav sp-directory-nav" : "sp-rail-nav"} aria-label="Spaces">
          {spaces.map((item) => <button key={item.id} type="button" aria-current={known && item === space ? "true" : undefined}
            title={item.pages.map((page) => page.label).join(", ")} onClick={() => openSpace(item)}>
            {item.icon}<span>{item.label}</span>{item.indicator}
            {directory && item.pages.length > 1 && <ChevronRight className="sp-section-arrow" size={15} aria-hidden="true" />}
          </button>)}
        </nav>
        {directory && <div className="sp-directory-foot">
          {versionBadge}
          <button type="button" className="sp-btn ghost" onClick={onSignOut}><LogOut size={15} aria-hidden="true" />Sign Out</button>
        </div>}
        {!directory && !narrow && <div className="sp-rail-foot">{language}{help}</div>}
      </aside>
      <div className="sp-main">
        <header className="sp-topbar">
          {wide && <button className="sp-btn ghost square" type="button" onClick={toggleNavigation}
            aria-label={directory ? "Compact Navigation" : "Expand Navigation"} title={directory ? "Compact Navigation" : "Expand Navigation"}>
            {directory ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
          </button>}
          <div className="sp-topbar-end">
            <button type="button" className="sp-status" title="Open Server Control" onClick={onOpenStatus}><span className={`sp-dot ${status.tone}`} aria-hidden="true" /><span className="sp-status-text">{status.label}</span></button>
            {singleRow && community}
            <SearchExpand value={query} onChange={setQuery} label="Search Pages" persistent={directory} width={250} onKeyDown={(event) => { if (event.key === "Enter") { const hit = findPages(pages, query)[0]; if (hit) { setQuery(""); event.currentTarget.blur(); hit.onOpen(); } } }}>
              {query && <div className="sp-menu sp-search-hits" role="listbox" aria-label="Pages">{findPages(pages, query).map((page) => <button key={page.id} type="button" role="option" aria-selected={false} className="sp-menu-item" onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(""); page.onOpen(); }}>{page.icon}<span>{page.label}<small>{page.space}</small></span></button>)}{!findPages(pages, query).length && <div className="sp-menu-heading">No Matches</div>}</div>}
            </SearchExpand>
            <MenuButton icon={Power} label="Server Power" text={directory ? "Server Power" : undefined} items={power} />
            <div ref={launcherBox} className={directory ? "sp-tools sp-direct-tools" : undefined} hidden={!directory}>{launchers}</div>
            {(narrow || directory) && <>{language}{help}</>}
          </div>
        </header>
        {!singleRow && community}
        {known && pageItems.length > 1 && <Segments key={space.id} className="sp-page-tabs" label="Pages" items={pageItems}
          value={activePage} panelId="sp-active-page" onChange={(id) => space.pages.find((page) => page.id === id)?.onOpen()} />}
        <div className="sp-sky" key={`sky-${space?.id}`} data-section={space?.id} aria-hidden="true" />
        <main className="sp-page" id="sp-active-page"><DetailPage>{children}</DetailPage></main>
        {footer}
        {!directory && <div className="sp-compact-version">{versionBadge}</div>}
      </div>
    </div>
    {palette && <Palette pages={pages} onClose={() => setPalette(false)} />}
    {overlays}
  </>;
}

type PaletteEntry = ShellPage & { space: string };
const findPages = (pages: PaletteEntry[], query: string) => pages.filter((page) => `${page.label} ${page.space}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);

function Palette({ pages, onClose }: { pages: PaletteEntry[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const hits = findPages(pages, query);
  const pick = (page?: PaletteEntry) => { if (page) { onClose(); page.onOpen(); } };
  return <Dialog title="Command Palette" className="sp-palette" width={600} onClose={onClose}>
    <input autoFocus value={query} placeholder="Go to a Page" aria-label="Go to a Page" onChange={(event) => { setQuery(event.target.value); setIndex(0); }} onKeyDown={(event) => {
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && hits.length) { event.preventDefault(); setIndex((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length); }
      if (event.key === "Enter") { event.preventDefault(); pick(hits[index]); }
    }} />
    <div className="sp-palette-list" role="listbox" aria-label="Pages">{hits.map((page, at) => <button key={page.id} type="button" role="option" aria-selected={at === index} onMouseMove={() => setIndex(at)} onClick={() => pick(page)}>{page.icon}<span>{page.label}</span><small>{page.space}</small></button>)}{!hits.length && <p className="sp-empty">No Matches</p>}</div>
  </Dialog>;
}
