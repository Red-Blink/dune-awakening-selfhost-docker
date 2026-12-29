import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Info, TriangleAlert, X } from "lucide-react";
import { CheckDraw } from "./CheckDraw";

export type ToastOptions = { text?: string; tone?: "success" | "danger" | "info"; undo?: () => void | Promise<unknown>; ms?: number };
type ToastItem = ToastOptions & { id: number; title: string; leaving?: boolean };

let items: ToastItem[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const publish = (next: ToastItem[]) => { items = next; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function dismissToast(id: number) {
  if (!items.some((item) => item.id === id && !item.leaving)) return;
  publish(items.map((item) => item.id === id ? { ...item, leaving: true } : item));
  window.setTimeout(() => publish(items.filter((item) => item.id !== id)), 260);
}

/** Brief confirmation in the corner. Only pass undo when the change can really be reverted on the server. */
export function toast(title: string, options: ToastOptions = {}) {
  const id = ++nextId;
  publish([{ ...options, id, title }, ...items].slice(0, 8));
  return id;
}
export function clearToasts() { publish([]); }

function Toast({ item, index, fanned, offset, onHeight }: { item: ToastItem; index: number; fanned: boolean; offset: number; onHeight: (height: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (ref.current) onHeight(ref.current.offsetHeight);
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
    // Measured once: a toast never changes its text.
  }, []);
  useEffect(() => {
    if (fanned || item.leaving) return undefined;
    const timer = window.setTimeout(() => dismissToast(item.id), item.ms ?? (item.tone === "danger" ? 9000 : 5200));
    return () => window.clearTimeout(timer);
  }, [fanned, item.id, item.leaving, item.ms, item.tone]);
  const tone = item.tone || "success";
  const style = { zIndex: 50 - index, "--sp-y": `${fanned ? offset : index * 13}px`, "--sp-s": fanned ? 1 : 1 - index * .05, opacity: fanned || index < 3 ? undefined : 0 } as React.CSSProperties;
  return <div ref={ref} className={`sp-toast ${tone} ${entered ? "" : "enter"} ${item.leaving ? "leaving" : ""}`} style={style} role={tone === "danger" ? "alert" : "status"}>
    <span className="sp-toast-mark">{tone === "success" ? <CheckDraw /> : tone === "danger" ? <TriangleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}</span>
    <div><strong>{item.title}</strong>{item.text && <small>{item.text}</small>}</div>
    {item.undo && <button type="button" className="sp-btn sm" onClick={() => {
      dismissToast(item.id);
      void Promise.resolve().then(item.undo).then(() => toast("Change Undone", { tone: "info", ms: 2600 }), (error) => toast("Undo Failed", { tone: "danger", text: error instanceof Error ? error.message : String(error) }));
    }}>Undo</button>}
    <button type="button" className="sp-btn ghost square sm" aria-label="Dismiss" onClick={() => dismissToast(item.id)}><X size={15} aria-hidden="true" /></button>
  </div>;
}

export function ToastStack() {
  const list = useSyncExternalStore(subscribe, () => items, () => items);
  const [fanned, setFanned] = useState(false);
  const heights = useRef(new Map<number, number>());
  // The last message is removed below the pointer, so leaving it is never reported.
  useEffect(() => { if (!list.length) setFanned(false); }, [list.length]);
  if (!list.length) return null;
  let offset = 0;
  return createPortal(<div className="sp-toasts" role="region" aria-label="Notifications" onPointerEnter={() => setFanned(true)} onPointerLeave={() => setFanned(false)}
    onFocus={() => setFanned(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFanned(false); }}>
    {list.map((item, index) => {
      const at = offset;
      if (!item.leaving) offset += (heights.current.get(item.id) || 64) + 10;
      return <Toast key={item.id} item={item} index={index} fanned={fanned} offset={at} onHeight={(height) => heights.current.set(item.id, height)} />;
    })}
  </div>, document.body);
}
