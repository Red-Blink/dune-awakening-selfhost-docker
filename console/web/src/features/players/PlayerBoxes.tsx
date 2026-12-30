import type { ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import "./overview.css";

/** A titled box of the player view. Boxes beside each other share one height. */
export function Box({ title, icon: Icon, side, className = "", tool, children }: { title: string; icon: LucideIcon; side?: ReactNode; className?: string; tool?: string; children: ReactNode }) {
  return <section className={`sp-ov-box ${className}`} aria-label={title} data-tool={tool}>
    <header><Icon size={17} aria-hidden="true" /><h3>{title}</h3>{side}</header>
    {children}
  </section>;
}

export type PlayerTool = { id: string; title: string; icon: LucideIcon; count?: string | number; open: boolean; toggle: () => void; content: () => ReactNode };

/** Larger tools of a section: a tile each, all in one place. What is open stands below them in a box of its own. */
export function PlayerTools({ tools }: { tools: (PlayerTool | false | null | undefined)[] }) {
  const shown = tools.filter((tool): tool is PlayerTool => Boolean(tool));
  return <div className="sp-ov-tools">
    <div className="sp-ov-tiles">{shown.map(({ id, title, icon: Icon, count, open, toggle }) => <button type="button" className="sp-ov-tile" key={id} data-tool={id} aria-label={title} aria-expanded={open} onClick={toggle}>
      <Icon size={18} aria-hidden="true" /><span><strong>{title}</strong>{count !== undefined && count !== "" && <small className="sp-num">{count}</small>}</span><ChevronDown className="turn" size={16} aria-hidden="true" />
    </button>)}</div>
    {shown.filter((tool) => tool.open).map((tool) => <section className="sp-ov-box" key={tool.id} data-tool-panel={tool.id} aria-label={tool.title}>
      <header><tool.icon size={17} aria-hidden="true" /><h3>{tool.title}</h3></header>
      {tool.content()}
    </section>)}
  </div>;
}
