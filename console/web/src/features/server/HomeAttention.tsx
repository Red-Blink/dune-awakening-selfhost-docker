import { useState } from "react";
import { Download, HardDrive, TriangleAlert } from "lucide-react";
import { CheckDraw, RunButton, toast } from "../../spatial";
import { readLater, storeLater, tomorrow } from "./homeGlanceData";

export type AttentionItem = {
  id: string; kind: "update" | "storage" | "health"; title: string; text: string; bad?: boolean;
  /** With busy, the action runs in its button; otherwise it opens a page. */
  action?: { label: string; run: () => void | Promise<unknown>; busy?: string; done?: string };
};
const ICONS = { update: Download, storage: HardDrive, health: TriangleAlert };

/** What needs the admin, or one line that says nothing does. */
export function HomeAttention({ items, checked }: { items: AttentionItem[]; checked: boolean }) {
  const [later, setLater] = useState(() => readLater());
  const open = items.filter((item) => !(later[item.id] > Date.now()));
  if (!open.length && !checked) return null;
  const keep = (next: Record<string, number>) => { setLater(next); storeLater(next); };
  return <section className="sp-home-attention" aria-label="Needs Attention">
    {open.map((item) => { const Icon = ICONS[item.kind]; return <div className={`sp-home-todo ${item.bad ? "bad" : ""}`} key={item.id}>
      <span className="sp-home-todoicon"><Icon size={18} aria-hidden="true" /></span><div><strong>{item.title}</strong><p>{item.text}</p></div>
      <div className="sp-home-todoact">{item.action && (item.action.busy
        ? <RunButton className="sp-btn sm" busyLabel={item.action.busy} doneLabel={item.action.done} run={async () => item.action?.run()} onError={(message) => toast(`${item.title}`, { text: message, tone: "danger" })}>{item.action.label}</RunButton>
        : <button type="button" className="sp-btn sm" onClick={() => { void item.action?.run(); }}>{item.action.label}</button>)}
        {!item.bad && <button type="button" className="sp-btn sm ghost" onClick={() => { const before = later; keep({ ...later, [item.id]: tomorrow() }); toast("Reminder Moved to Tomorrow", { undo: () => keep(before) }); }}>Later</button>}</div>
    </div>; })}
    {!open.length && <div className="sp-home-todo clear"><span className="sp-home-todoicon"><CheckDraw /></span><div><strong>Nothing Needs Your Attention</strong><p>{items.length ? "Anything you set to Later comes back tomorrow." : "Services, updates and storage have no open findings."}</p></div></div>}
  </section>;
}
