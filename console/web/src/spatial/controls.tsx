import { LoadingStatus } from "./LoadingStatus";
import { isValidElement, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { EllipsisVertical, GripVertical, Search, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { moveOptionFocus } from "../components/common/accessibility";
import { SettingSwitch } from "../components/common/SettingSwitch";
import { animate, cssZoom, useMedia } from "./behaviors";
import { HoldButton } from "./confirm";
import { isLively, useFloatingFrame } from "../skins/frame";
import { useGlide } from "./glide";
import { MenuButton, type MenuItem } from "./overlays";

const isRefresh = (item: { label: string; refresh?: boolean }) => item.refresh ?? /^(Refresh|Reload)/.test(item.label);
function ActionButton({ item, className }: { item: Exclude<MenuItem, "-" | { heading: string }>; className: string }) {
  const Icon = item.icon;
  const content = <>{Icon && <Icon size={16} aria-hidden="true" />}<span className={item.busy ? "loading-dots" : "sp-btn-text"}>{item.label}</span></>;
  const look = `${className} ${item.danger || item.hold ? "sp-btn-danger" : ""} ${isRefresh(item) ? "sp-refresh" : ""}`;
  const title = item.title || (item.note ? `${item.label}: ${item.note}` : item.label);
  if (item.href && !item.disabled) return <a className={look} href={item.href} target="_blank" rel="noreferrer" title={title}>{content}</a>;
  if (item.hold) return <HoldButton className={look} title={title} disabled={item.disabled} onConfirm={(origin) => item.run?.(origin)}>{content}</HoldButton>;
  return <button type="button" className={look} title={title} disabled={item.disabled} aria-pressed={item.checked} onClick={(event) => { event.stopPropagation(); item.run?.(event.currentTarget); }}>{content}</button>;
}

/** The commands of one row or record, side by side. Nothing hides behind a menu. */
export function RowActions({ items, label, className = "" }: { items: (MenuItem | null | false | undefined)[]; label: string; className?: string }) {
  const floating = useFloatingFrame();
  if (floating) return items.some(Boolean) ? <MenuButton className="ghost sm" icon={EllipsisVertical} label={label} items={items} /> : null;
  return <div className={`sp-row-actions ${className}`} role="group" aria-label={label}>{items.map((item) => !item || item === "-" || "heading" in item ? null : <ActionButton key={item.label} item={item} className="sp-btn ghost sm" />)}</div>;
}

/**
 * The commands of a page. Routine commands are visible. Choices under a heading share a menu named after them, and
 * commands that remove data or disconnect players wait together in the Danger Zone.
 * With moreLabel, commands with a note share that menu as well: for rare maintenance work.
 */
export function Actions({ primary, secondary, more, moreLabel }: { primary?: ReactNode; secondary?: ReactNode; more?: (MenuItem | null | false | undefined)[]; moreLabel?: string }) {
  const floating = useFloatingFrame();
  // A phone shows the main commands. The others share one named menu, so the page itself stays in sight.
  const phone = useMedia("(max-width: 760px)");
  if (floating) {
    const items = more?.filter(Boolean);
    return <div className="sp-actions">{secondary}{primary}{items?.length ? <MenuButton items={items} label={moreLabel} /> : null}</div>;
  }
  const commands: MenuItem[] = [], refresh: ReactNode[] = [];
  const options: MenuItem[] = [], risky: MenuItem[] = [];
  let group = "";
  for (const item of more ?? []) {
    if (!item) continue;
    if (item === "-") {
      if (options.length && options.at(-1) !== "-") options.push(item);
      continue;
    }
    if ("heading" in item) group ||= item.heading;
    if (!("heading" in item) && (item.hold || item.danger)) { risky.push(item); continue; }
    if ("heading" in item || group || (moreLabel && item.note)) {
      options.push(item);
      continue;
    }
    // The label of a refresh button changes while it works; its key does not, so it keeps the focus.
    if (isRefresh(item)) refresh.push(<ActionButton key={`refresh-${refresh.length}`} item={item} className="sp-btn" />);
    else commands.push(item);
  }
  if (options.at(-1) === "-") options.pop();
  const label = moreLabel || group || "Options";
  const button = (item: MenuItem) => item !== "-" && !("heading" in item) && <ActionButton key={item.label} item={item} className="sp-btn" />;
  const room = primary && secondary ? 0 : primary || secondary ? 1 : 2;
  if (phone && commands.length + Number(options.length > 0) + Number(risky.length > 0) > room + 1) {
    const rest: MenuItem[] = [...commands.slice(room), ...(options.length ? ["-" as const, ...options] : []), ...(risky.length ? ["-" as const, ...risky] : [])];
    return <div className="sp-actions">{primary}{refresh}{secondary}{commands.slice(0, room).map(button)}<MenuButton items={rest} text="More" label="More" /></div>;
  }
  return <div className="sp-actions">{primary}{refresh}{secondary}{commands.map(button)}{options.length > 0 && <MenuButton items={options} text={label} label={label} />}{risky.length > 0 && <MenuButton className="sp-btn-danger" icon={TriangleAlert} items={risky} text="Danger Zone" label="Danger Zone" />}</div>;
}
export function PageHead({ title, intro, children }: { title: string; intro?: ReactNode; children?: ReactNode }) {
  return <div className="sp-page-head"><div><h1>{title}</h1>{intro && <p>{intro}</p>}</div>{children}</div>;
}

/* ---------- Tap Pill Glide ---------- */
export type SegmentItem<T extends string> = { id: T; label: string; count?: number | string; icon?: LucideIcon; /** Ready-made icon element, instead of icon. */ mark?: ReactNode; disabled?: boolean };
export function Segments<T extends string>({ items, value, onChange, label, idPrefix, panelId, className = "" }: { items: readonly SegmentItem<T>[]; value: T; onChange: (value: T) => void; label: string; idPrefix?: string; panelId?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useGlide(ref, `${value}|${items.map((item) => `${item.label}${item.count ?? ""}`).join("|")}`);
  return <div ref={ref} className={`sp-seg ${className}`} role="tablist" aria-label={label} onKeyDown={moveOptionFocus}>
    {items.map(({ id, label: text, count, icon: Icon, mark, disabled }) => <button key={id} type="button" role="tab" id={idPrefix ? `${idPrefix}-${id}` : undefined} aria-controls={panelId} aria-selected={value === id} tabIndex={value === id ? 0 : -1} disabled={disabled} onClick={() => onChange(id)}>
      {Icon ? <Icon size={16} aria-hidden="true" /> : mark}<span>{text}</span>{count !== undefined && <small>{count}</small>}
    </button>)}
  </div>;
}

/* ---------- Search Expand ---------- */
export function SearchExpand({ value, onChange, label = "Search", width = 280, persistent = false, inputRef, onKeyDown, children }: { value: string; onChange: (value: string) => void; label?: string; width?: number; persistent?: boolean; inputRef?: RefObject<HTMLInputElement | null>; onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void; children?: ReactNode }) {
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef || own;
  const [opened, setOpened] = useState(false);
  const floating = useFloatingFrame();
  persistent &&= !floating;
  const open = persistent || opened || Boolean(value);
  return <div className={`sp-search ${open ? "open" : ""}`} role="search" style={{ "--sp-w": `${width}px` } as CSSProperties} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpened(false); }}>
    {persistent ? <Search size={17} className="sp-search-symbol" aria-hidden="true" /> : <button type="button" className="sp-search-go" aria-label={open ? "Close Search" : `Open ${label}`} aria-expanded={open} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (open && !value) { setOpened(false); input.current?.blur(); } else { setOpened(true); input.current?.focus(); } }}><Search size={17} aria-hidden="true" /></button>}
    <input ref={input} type="search" value={value} placeholder={label} aria-label={label} autoComplete="off" onFocus={() => setOpened(true)} onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { onKeyDown?.(event); if (event.key === "Escape" && !event.defaultPrevented && (value || opened)) { event.stopPropagation(); onChange(""); event.currentTarget.blur(); } }} />
    {value && <button type="button" className="sp-search-x" aria-label="Clear Search" onClick={() => { onChange(""); input.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
    {children}
  </div>;
}

/* ---------- Toggle Squash ---------- */
/** Title, help text and switch in one row. */
export function Setting({ id, title, note, checked, disabled, onChange, children }: { id: string; title: string; note?: ReactNode; checked?: boolean; disabled?: boolean; onChange?: (checked: boolean) => void; children?: ReactNode }) {
  return <div className="sp-setting"><div><strong id={id}>{title}</strong>{note && <small>{note}</small>}</div>{children}{onChange && <SettingSwitch labelledBy={id} checked={Boolean(checked)} disabled={disabled} onChange={onChange} />}</div>;
}

/* ---------- Skeleton Handoff ---------- */
export type SkeletonKind = "stats" | "cards" | "rows" | "split" | "chart";
const bar = (width: string, height: number, top = 0) => <div className="sp-sk" style={{ width, height, marginTop: top }} />;
export function Skeleton({ kinds = ["cards"], label = "Loading" }: { kinds?: readonly SkeletonKind[]; label?: string }) {
  return <div className="sp-stack sp-skeleton"><LoadingStatus label={label} />{kinds.map((kind, index) => {
    if (kind === "stats") return <div className="sp-grid" style={{ "--sp-min": "200px" } as CSSProperties} key={index}>{[0, 1, 2, 3].map((n) => <div className="sp-card" key={n}>{bar("50%", 12)}{bar("70%", 24, 10)}</div>)}</div>;
    if (kind === "rows") return <div className="sp-card flush" key={index}>{[62, 48, 70, 55, 66, 44].map((n) => <div className="sp-row" style={{ "--sp-cols": "2fr 1fr 1fr 60px" } as CSSProperties} key={n}><div className="sp-cell">{bar("36px", 36)}{bar(`${n}%`, 13)}</div>{bar("70%", 12)}{bar("50%", 12)}{bar("60px", 26)}</div>)}</div>;
    if (kind === "split") return <div className="sp-cols" key={index}><div className="sp-card">{bar("100%", 320)}</div><div className="sp-card">{bar("100%", 320)}</div></div>;
    if (kind === "chart") return <div className="sp-card" key={index}>{bar("100%", 180)}</div>;
    return <div className="sp-grid" key={index}>{[0, 1, 2, 3, 4, 5].map((n) => <div className="sp-card" key={n}><div className="sp-cell">{bar("40px", 40)}<div style={{ flex: 1 }}>{bar("60%", 13)}{bar("40%", 11, 7)}</div></div>{bar("100%", 60, 16)}</div>)}</div>;
  })}</div>;
}
/** Shows the skeleton until ready, then lets the content arrive in its place. */
export function Handoff({ ready, kinds, label, children }: { ready: boolean; kinds?: readonly SkeletonKind[]; label?: string; children: ReactNode }) {
  return ready ? <div className="sp-stack sp-arrive">{children}</div> : <Skeleton kinds={kinds} label={label} />;
}

/* ---------- Display ---------- */
export function Avatar({ name, online }: { name: string; online?: boolean }) {
  return <span className={`sp-avatar ${online === undefined ? "" : online ? "online" : "offline"}`} aria-hidden="true" data-no-translate>{name.split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase() || "?"}</span>;
}
export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return <div className="sp-stat"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}
export function Meter({ value, tone = "", label }: { value: number; tone?: "" | "ok" | "bad" | "info"; label: string }) {
  const shown = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return <div className={`sp-meter ${tone}`} role="meter" aria-label={label} aria-valuenow={Math.round(shown)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${shown}%` }} /></div>;
}
const textOf = (value: ReactNode) => typeof value === "string" ? value : isValidElement<{ children?: ReactNode }>(value) && typeof value.props.children === "string" ? value.props.children : "";
/** Pairs of a label and its value. A long value takes a line of its own. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  const shown = items.filter(([, value]) => value !== undefined && value !== null && value !== "");
  return <dl className="sp-facts">{shown.map(([key, value]) => <div key={key} className={textOf(value).length > 32 ? "long" : undefined}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>;
}
/** Small drawn dunes for places without content yet. The icon stands in the sun. */
export function DuneArt({ children }: { children?: ReactNode }) {
  return <span className="sp-dune-art"><svg viewBox="0 0 220 84" aria-hidden="true"><circle className="sun" cx="110" cy="38" r="26" /><path className="far" d="M0 62C34 46 58 44 88 56s60 8 132-12v40H0Z" /><path className="near" d="M0 74c40-14 74-10 104-2s72 4 116-10v22H0Z" /></svg>{children}</span>;
}
export function Empty({ icon: Icon, title, children }: { icon?: LucideIcon; title: ReactNode; children?: ReactNode }) {
  const floating = useFloatingFrame();
  if (floating) return <div className="sp-empty">{Icon && <Icon size={28} aria-hidden="true" />}<strong>{title}</strong>{children && <p>{children}</p>}</div>;
  return <div className="sp-empty"><DuneArt>{Icon && <Icon size={22} aria-hidden="true" />}</DuneArt><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}
export function TrendChart({ values, label, height = 90, tone = "var(--accent)", min = 0, max }: { values: number[]; label: string; height?: number; tone?: string; min?: number; max?: number }) {
  if (values.length < 2) return null;
  const top = max ?? (Math.max(...values) * 1.1 || 1);
  const points = values.map((value, index) => `${(index / (values.length - 1) * 400).toFixed(1)} ${(height - 3 - (value - min) / (top - min || 1) * (height - 8)).toFixed(1)}`).join("L");
  return <svg className="sp-chart" viewBox={`0 0 400 ${height}`} preserveAspectRatio="none" style={{ height }} role="img" aria-label={label}><path d={`M${points}L400 ${height}L0 ${height}Z`} fill={tone} opacity=".13" /><path d={`M${points}`} fill="none" stroke={tone} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>;
}

/* ---------- Reordering ---------- */
/** Reorderable grid. The card follows the pointer; arrow keys on the handle work too. render gets the handle to place. */
export function SortableGrid<T extends { id: string }>({ items, onOrder, render, className = "sp-grid", style, itemClassName, handleLabel }: { items: T[]; onOrder: (ids: string[]) => void; render: (item: T, handle: ReactNode) => ReactNode; className?: string; style?: CSSProperties; itemClassName?: (item: T) => string; handleLabel: (item: T) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; ids: string[]; width: number; height: number } | null>(null);
  const before = useRef<Map<string, DOMRect> | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const gliding = useRef(new Map<HTMLElement, Animation>());
  useEffect(() => () => stop.current?.(), []);
  const ids = drag?.ids || items.map((item) => item.id);
  const nodes = () => [...(box.current?.querySelectorAll<HTMLElement>(":scope > [data-sort-id]") || [])];
  const remember = () => { before.current = new Map(nodes().map((node) => [node.dataset.sortId || "", node.getBoundingClientRect()])); };
  useEffect(() => {
    const old = before.current;
    before.current = null;
    if (!old) return;
    for (const node of nodes()) {
      gliding.current.get(node)?.cancel();
      gliding.current.delete(node);
      // Never the place of the dragged card: moving it would move the origin of the fixed card inside, away from the pointer.
      if (node.dataset.sortId === drag?.id) continue;
      const from = old.get(node.dataset.sortId || ""), to = node.getBoundingClientRect();
      if (!from || (from.left === to.left && from.top === to.top)) continue;
      const glide = animate(node, [{ translate: `${from.left - to.left}px ${from.top - to.top}px` }, { translate: "0 0" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
      if (!glide) continue;
      gliding.current.set(node, glide);
      glide.onfinish = () => { if (gliding.current.get(node) === glide) gliding.current.delete(node); };
    }
  });
  function press(event: React.PointerEvent, id: string) {
    const node = nodes().find((item) => item.dataset.sortId === id);
    const card = node?.firstElementChild as HTMLElement | null;
    if (event.button || !node || !card) return;
    event.preventDefault();
    const start = card.getBoundingClientRect();
    const dx = event.clientX - start.left, dy = event.clientY - start.top;
    let x = event.clientX, y = event.clientY, live = true;
    // On very large screens the page is enlarged; the fixed card is placed in the same enlarged units.
    const zoom = cssZoom(card);
    const lively = isLively();
    let lastX = x, speed = 0, angle = 0;
    let order = items.map((item) => item.id);
    let swapped = "";
    Object.assign(card.style, { position: "fixed", left: "0", top: "0", width: `${start.width / zoom}px`, height: `${start.height / zoom}px`, pointerEvents: "none" });
    card.classList.add("sp-dragging");
    setDrag({ id, ids: order, width: start.width, height: start.height });
    const loop = () => {
      if (!live) return;
      if (lively) {
        speed = speed * .8 + (x - lastX) * .2; lastX = x;
        angle += (Math.max(-14, Math.min(14, speed * 1.1)) - angle) * .22;
      }
      card.style.transform = `translate(${(x - dx) / zoom}px,${(y - dy) / zoom}px)${lively ? ` rotate(${angle}deg) scale(1.03)` : ""}`;
      requestAnimationFrame(loop);
    };
    loop();
    const move = (next: PointerEvent) => {
      x = next.clientX; y = next.clientY;
      // Cards still gliding pass under the pointer; only settled ones count.
      if (gliding.current.size) return;
      const over = nodes().find((item) => { const area = item.getBoundingClientRect(); return item !== node && x > area.left && x < area.right && y > area.top && y < area.bottom; })?.dataset.sortId;
      // After a swap the same card may still lie under the pointer (cards differ in size). It counts again once the pointer has left it.
      if (!over) { swapped = ""; return; }
      if (over === swapped) return;
      swapped = over;
      remember();
      const target = order.indexOf(over);
      order = order.filter((item) => item !== id);
      order.splice(target, 0, id);
      setDrag({ id, ids: order, width: start.width, height: start.height });
    };
    const clean = () => {
      live = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      stop.current = null;
    };
    const settle = () => { card.classList.remove("sp-dragging"); for (const key of ["position", "left", "top", "width", "height", "pointer-events", "transform"]) card.style.removeProperty(key); flushSync(() => { setDrag(null); onOrder(order); }); };
    const up = () => {
      clean();
      const slot = node.getBoundingClientRect();
      const landing = animate(card, [{ transform: card.style.transform }, { transform: `translate(${slot.left / zoom}px,${slot.top / zoom}px)${lively ? " rotate(0deg) scale(1)" : ""}` }], lively ? { duration: 280, easing: "cubic-bezier(.2,1.2,.4,1)", fill: "forwards" } : { duration: 180, easing: "ease-out", fill: "forwards" });
      if (landing) landing.onfinish = () => { landing.cancel(); settle(); }; else settle();
    };
    stop.current = clean;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  function key(event: React.KeyboardEvent, id: string) {
    if (!/^Arrow/.test(event.key)) return;
    event.preventDefault();
    const order = items.map((item) => item.id), index = order.indexOf(id), next = index + (/Left|Up/.test(event.key) ? -1 : 1);
    if (next < 0 || next >= order.length) return;
    remember();
    [order[index], order[next]] = [order[next], order[index]];
    onOrder(order);
  }
  return <div ref={box} className={className} style={style}>{ids.map((id) => {
    const item = items.find((entry) => entry.id === id);
    if (!item) return null;
    return <div key={id} data-sort-id={id} className={`sp-sort-item ${itemClassName?.(item) || ""} ${drag?.id === id ? "sp-sort-slot" : ""}`} style={drag?.id === id ? { minHeight: drag.height } : undefined}>
      {render(item, <button type="button" className="sp-grip" aria-label={handleLabel(item)} title={handleLabel(item)} onPointerDown={(event) => press(event, id)} onKeyDown={(event) => key(event, id)}><GripVertical size={16} aria-hidden="true" /></button>)}
    </div>;
  })}</div>;
}
