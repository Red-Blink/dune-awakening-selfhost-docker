import { createContext, useContext, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronDown, Ellipsis, EllipsisVertical, X, type LucideIcon } from "lucide-react";
import { dismissModal, modalFocus } from "../components/common/accessibility";
import { animate, cssZoom, prefersReducedMotion } from "./behaviors";
import { isLively, useFloatingFrame } from "../skins/frame";
import { HoldButton } from "./confirm";

/* ---------- Origin Aware Menu ---------- */
export type MenuItem =
  | "-"
  | { heading: string }
  | { label: string; note?: string; icon?: LucideIcon; kbd?: string; checked?: boolean; danger?: boolean; disabled?: boolean; title?: string; href?: string; /** Still loading: shows moving dots behind the label. */ busy?: boolean; /** Reads the page again: keeps its place and, on phones, its symbol. */ refresh?: boolean;
      /** Must be held; for actions that cannot be undone. */ hold?: boolean; run?: (trigger: HTMLElement | null) => void };
type Point = { x: number; y: number };

export function Menu({ items, anchor, at, onClose, label = "Actions" }: { items: (MenuItem | null | false | undefined)[]; anchor?: HTMLElement | null; at?: Point; onClose: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const box = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y, width: 0, height: 0 } : anchor?.getBoundingClientRect() || { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
    const zoom = cssZoom(menu);
    const width = menu.offsetWidth * zoom, height = menu.offsetHeight * zoom, gap = at ? 2 : 8, edge = 12;
    let left = box.left + width > window.innerWidth - edge ? box.right - width : box.left;
    let top = box.bottom + gap;
    if (top + height > window.innerHeight - edge && box.top - gap - height > edge) top = box.top - gap - height;
    left = Math.max(edge, Math.min(left, window.innerWidth - width - edge));
    top = Math.max(edge, Math.min(top, window.innerHeight - height - edge));
    setPlace({ left: left / zoom, top: top / zoom, transformOrigin: `${(box.left + box.width / 2 - left) / zoom}px ${(box.top + box.height / 2 - top) / zoom}px` });
  }, [anchor, at?.x, at?.y]);
  // Position before paint, then focus a visible item. A hidden menu cannot receive Escape.
  const positioned = place.left !== undefined;
  useLayoutEffect(() => {
    if (!positioned) return;
    const menu = ref.current;
    const first = menu?.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)");
    (first ?? menu)?.focus({ preventScroll: true });
  }, [positioned]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { const target = event.target as Node; if (!ref.current?.contains(target) && !anchor?.contains(target)) close.current(); };
    // Only when the button really moved away: pages scroll by a pixel or refresh a list for many reasons.
    const start = anchor?.getBoundingClientRect(), startX = window.scrollX, startY = window.scrollY;
    const move = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      const now = anchor?.getBoundingClientRect();
      const distance = start && now ? Math.abs(now.left - start.left) + Math.abs(now.top - start.top) : Math.abs(window.scrollX - startX) + Math.abs(window.scrollY - startY);
      if (distance > 8) close.current();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", move);
    window.addEventListener("scroll", move, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", move); window.removeEventListener("scroll", move, true); };
  }, [anchor]);
  function finish(run?: (trigger: HTMLElement | null) => void) { close.current(); anchor?.focus({ preventScroll: true }); run?.(anchor || null); }
  function onKeyDown(event: KeyboardEvent) {
    const options = [...(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") || [])];
    const index = options.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1 + options.length, Home: 0, End: options.length - 1 }[event.key];
    if (next !== undefined && options.length) { event.preventDefault(); options[next % options.length].focus(); }
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); finish(); }
  }
  return createPortal(<div ref={ref} className="sp-menu" role="menu" tabIndex={-1} aria-label={label} style={place} onKeyDown={onKeyDown} onClick={(event) => event.stopPropagation()}>
    {items.map((item, index) => {
      if (!item) return null;
      if (item === "-") return <hr key={index} />;
      if ("heading" in item) return <div className="sp-menu-heading" key={index}>{item.heading}</div>;
      const Icon = item.icon;
      const content = <>{Icon && <Icon size={17} aria-hidden="true" />}<span className={item.busy ? "loading-dots" : undefined}>{item.label}{item.note && <small>{item.note}</small>}</span>{item.kbd && <kbd>{item.kbd}</kbd>}{item.checked && <Check className="sp-menu-check" size={16} aria-hidden="true" />}</>;
      const className = `sp-menu-item ${item.danger ? "danger" : ""}`;
      if (item.hold) return <HoldButton key={index} role="menuitem" className={className} disabled={item.disabled} title={item.title} onConfirm={() => finish(item.run)}>{content}</HoldButton>;
      if (item.href) return <a key={index} role="menuitem" className={className} href={item.href} target="_blank" rel="noreferrer" onClick={() => finish()}>{content}</a>;
      return <button key={index} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked} className={className} disabled={item.disabled} title={item.title} onClick={() => finish(item.run)}>{content}</button>;
    })}
  </div>, document.body);
}

/** Button with a menu that grows out of it. Without text it is a square "more" button. */
export function MenuButton({ items, label = "More Actions", text, icon: Icon, className = "", disabled }: { items: (MenuItem | null | false | undefined)[]; label?: string; text?: string; icon?: LucideIcon; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The floating frame keeps menus small: a text that only repeats the name of the menu becomes dots.
  const floating = useFloatingFrame();
  const symbol = floating && !Icon && (text === "Actions" ? EllipsisVertical : text === label ? Ellipsis : undefined);
  if (symbol) text = undefined;
  const Shown = Icon || symbol || (text ? undefined : Ellipsis);
  return <>
    <button ref={button} type="button" className={`sp-btn ${text ? "" : "square"} ${className}`} aria-haspopup="menu" aria-expanded={open} aria-label={text && text !== "Actions" ? undefined : label} title={text ? undefined : label} disabled={disabled} onClick={(event) => { event.stopPropagation(); setOpen((current) => !current); }}>
      {Shown && <Shown size={17} aria-hidden="true" />}{text}{text && <ChevronDown size={15} aria-hidden="true" />}
    </button>
    {open && <Menu items={items} anchor={button.current} label={label} onClose={() => setOpen(false)} />}
  </>;
}

/** Right-click menu: const menu = useContextMenu(); <div onContextMenu={menu.open(items)}/> {menu.element} */
export function useContextMenu() {
  const [state, setState] = useState<{ at: Point; items: MenuItem[] } | null>(null);
  return {
    open: (items: MenuItem[]) => (event: React.MouseEvent) => { event.preventDefault(); setState({ at: { x: event.clientX, y: event.clientY }, items }); },
    element: state && <Menu items={state.items} at={state.at} onClose={() => setState(null)} />
  };
}

/* ---------- Dialog ---------- */
/** Modal that grows from the last pressed point. Children are the body. */
export function Dialog({ title, onClose, footer, width = 520, className = "", children, dismissable = true }: { title: string; onClose: () => void; footer?: ReactNode; width?: number; className?: string; children: ReactNode; dismissable?: boolean }) {
  const id = useId();
  const close = () => { if (dismissable) onClose(); };
  return createPortal(<div ref={modalFocus} className="modal-overlay sp-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }} onKeyDown={(event) => dismissModal(event, close)}>
    <section className={`sp-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={id} style={{ "--sp-w": `${width}px` } as CSSProperties}>
      <header><h2 id={id}>{title}</h2>{dismissable && <button type="button" className="sp-btn ghost square sm" aria-label="Close dialog" onClick={onClose}><X size={17} aria-hidden="true" /></button>}</header>
      {children}
      {footer && <footer>{footer}</footer>}
    </section>
  </div>, document.body);
}

/** Place for a bar fixed to the window. On body, because the frame behind an open dialog gets a filter that would carry it along. */
export function FloatingBar({ className = "", children }: { className?: string; children: ReactNode }) {
  return createPortal(<div className={`sp-shell sp-floating ${className}`}>{children}</div>, document.body);
}

/* ---------- Details of a row or card ---------- */
// The list stays mounted behind the detail route so queries, filters and pagination survive Back.
const DetailHost = createContext<HTMLDivElement | null>(null);
export function DetailPage({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <DetailHost.Provider value={host}>{children}<div ref={setHost} className="sp-detail-outlet" /></DetailHost.Provider>;
}

type ExpandProps = {
  inline?: boolean;
  origin: HTMLElement | null; label: string; header: ReactNode; onClose: () => void; width?: number; height?: number; className?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
};

export function Expand(props: ExpandProps) {
  const host = useContext(DetailHost);
  const floating = useFloatingFrame();
  if (props.inline && host && !floating) return createPortal(<DetailHost.Provider value={null}><DetailView {...props} /></DetailHost.Provider>, host);
  return <OverlayExpand {...props} />;
}

function DetailView({ origin, label, header, onClose, className = "", children }: ExpandProps) {
  const back = useRef<HTMLButtonElement>(null);
  const from = useRef(origin);
  const scroll = useRef(window.scrollY);
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    back.current?.focus({ preventScroll: true });
  }, []);
  function close() {
    onClose();
    requestAnimationFrame(() => {
      if (from.current?.isConnected && !back.current) {
        window.scrollTo({ top: scroll.current, behavior: "instant" });
        from.current.focus({ preventScroll: true });
      }
    });
  }
  return <section className={`sp-expanded sp-record ${className}`} aria-label={label} role="region"
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
      if ((event.target as HTMLElement).closest("input, select, textarea, [contenteditable=true], [role=dialog], [role=menu]")) return;
      event.stopPropagation();
      close();
    }}>
    <div className="sp-record-nav"><button ref={back} type="button" className="sp-btn" onClick={close}>
      <ArrowLeft size={16} aria-hidden="true" />Back
    </button></div>
    <div className="sp-expanded-head">{header}</div>
    <div className="sp-expanded-body">{typeof children === "function" ? children(close) : children}</div>
  </section>;
}

/** Where a row or card will stand once the receded frame behind the overlay is back at full size. */
function settledRect(element: Element) {
  const shell = document.querySelector<HTMLElement>(".sp-shell");
  const overlays = document.querySelectorAll("body > .sp-overlay:not(.leaving)");
  const only = overlays.length === 1 ? overlays[0] : null;
  if (!shell?.contains(element) || !only) return rectOf(element);
  shell.style.transition = "none";
  only.classList.add("leaving");
  const box = rectOf(element);
  only.classList.remove("leaving");
  void shell.offsetWidth;
  shell.style.transition = "";
  return box;
}
function rectOf(element: Element) {
  const box = element.getBoundingClientRect();
  return { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` };
}

function OverlayExpand({ origin, label, header, onClose, width = 900, height = 700, className = "", children }: ExpandProps) {
  const panel = useRef<HTMLElement>(null);
  const closing = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onClose);
  done.current = onClose;
  // Lively skins grow the panel out of the pressed row and shrink it back into it.
  const [grows] = useState(() => Boolean(origin) && isLively() && !prefersReducedMotion());
  useLayoutEffect(() => {
    const element = panel.current;
    if (!grows || !element || !origin) return undefined;
    origin.setAttribute("data-expand-origin", "");
    animate(element, [rectOf(origin), rectOf(element)], { duration: 520, easing: "cubic-bezier(.22,1.12,.36,1)" });
    // The row fades out below while the detail view fades in above it, so neither look switches within one frame.
    animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: 170, easing: "ease-out" });
    return () => { origin.removeAttribute("data-expand-origin"); origin.getAnimations?.().forEach((item) => { if (!(item instanceof CSSAnimation) && !(item instanceof CSSTransition)) item.cancel(); }); };
  }, [origin, grows]);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const element = panel.current;
    const back = grows && element && origin?.isConnected ? animate(element, [rectOf(element), settledRect(origin)], { duration: 340, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }) : null;
    if (back) {
      setLeaving(true);
      origin?.setAttribute("data-expand-origin", "back");
      animate(element, [{ opacity: 1 }, { opacity: 1, offset: .35 }, { opacity: 0, offset: .92 }, { opacity: 0 }], { duration: 340, fill: "forwards" });
      animate(origin, [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1, offset: .8 }, { opacity: 1 }], { duration: 340, fill: "forwards" });
      back.onfinish = () => done.current();
      back.oncancel = () => done.current();
      return;
    }
    const fade = animate(panel.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 130, easing: "ease-in", fill: "forwards" });
    if (!fade || prefersReducedMotion()) { done.current(); return; }
    setLeaving(true);
    fade.onfinish = () => done.current();
    fade.oncancel = () => done.current();
  }, [grows, origin]);
  return createPortal(<div ref={modalFocus} className={`modal-overlay sp-overlay sp-expand-overlay ${leaving ? "leaving" : ""}`} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }} onKeyDown={(event) => dismissModal(event, close)}>
    <section ref={panel} className={`sp-expanded ${className}`} role="dialog" aria-modal="true" aria-label={label} style={{ "--sp-w": `${width}px`, "--sp-h": `${height}px` } as CSSProperties}>
      <div className="sp-expanded-head">{header}<button type="button" className="sp-btn ghost square sm sp-expanded-close" aria-label="Close Details" onClick={close}><X size={17} aria-hidden="true" /></button></div>
      <div className="sp-expanded-body">{typeof children === "function" ? children(close) : children}</div>
    </section>
  </div>, document.body);
}

/** Props for a non-button row or card that opens on click, Enter and Space, but not from controls inside it. */
export function openable(open: (origin: HTMLElement) => void, label?: string) {
  const inside = (event: React.SyntheticEvent) => event.target !== event.currentTarget && event.target instanceof Element && Boolean(event.target.closest("button, a, input, select, textarea, label, summary, [role=menu], .modal-overlay"));
  return {
    role: "button" as const, tabIndex: 0, "aria-label": label, "data-expand": "",
    onClick: (event: React.MouseEvent<HTMLElement>) => { if (!inside(event) && event.currentTarget.contains(event.target as Node)) open(event.currentTarget); },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); open(event.currentTarget); } }
  };
}
