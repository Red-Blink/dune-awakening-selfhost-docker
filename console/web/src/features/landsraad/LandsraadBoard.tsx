import { useState, type ReactNode } from "react";
import { Landmark } from "lucide-react";
import type { LandsraadTask } from "../../api/admin";
import { GAME_PICTURE_FALLBACK } from "../../components/common/GamePicture";
import { housePicture } from "../../lib/gamePictures";
import { Empty, Expand, Segments, openable } from "../../spatial";

export type FactionAmounts = { atreides: number; harkonnen: number };
type HouseFilter = "all" | "open" | "close" | "won";
type Side = "Atreides" | "Harkonnen";

export function houseName(task: LandsraadTask) {
  return task.display_name || task.house_name || `Task ${task.task_id}`;
}
const goalOf = (task: LandsraadTask) => Math.max(0, Number(task.goal_amount) || 0);
const share = (amount: number, goal: number) => goal > 0 ? Math.min(100, amount / goal * 100) : 0;
export const sideClass = (faction: string) => faction === "Atreides" ? "atre" : faction === "Harkonnen" ? "hark" : "";

/** A house is won when the game marked it completed; the faction may still be unnamed. */
const wonBy = (task: LandsraadTask) => task.completed ? task.winning_faction || "" : "";
const leader = (amounts: FactionAmounts): Side | "" => amounts.atreides === amounts.harkonnen ? "" : amounts.atreides > amounts.harkonnen ? "Atreides" : "Harkonnen";
function isClose(task: LandsraadTask, amounts: FactionAmounts | undefined) {
  return !task.completed && Boolean(amounts) && amounts!.atreides + amounts!.harkonnen > 0 && goalOf(task) > 0 && Math.abs(amounts!.atreides - amounts!.harkonnen) / goalOf(task) < .08;
}

/** Both factions race to the goal on their own bar. Without the split there is one bar for all contributions. */
export function Race({ task, amounts, big = false }: { task: LandsraadTask; amounts?: FactionAmounts; big?: boolean }) {
  const goal = goalOf(task);
  const bar = (label: string, amount: number, side: string) => <div className={`sp-landsraad-track ${side}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(goal, Math.floor(amount))} title={`${label}: ${Math.floor(amount).toLocaleString()}`}><i style={{ width: `${share(amount, goal)}%` }} /></div>;
  return <div className={`sp-landsraad-race ${big ? "big" : ""}`}>{amounts
    ? <>{bar("Atreides", amounts.atreides, "atre")}{bar("Harkonnen", amounts.harkonnen, "hark")}</>
    : bar("Progress", Number(task.faction_progress) || 0, "atre")}</div>;
}

function Face({ task, amounts, unsaved }: { task: LandsraadTask; amounts?: FactionAmounts; unsaved: boolean }) {
  const [failed, setFailed] = useState(false);
  const winner = wonBy(task), first = amounts && leader(amounts);
  return <>
    <div className="sp-landsraad-house-top">
      <img className="sp-landsraad-crest" src={failed ? GAME_PICTURE_FALLBACK : housePicture(task.house_name) || GAME_PICTURE_FALLBACK} alt="" loading="lazy" onError={() => setFailed(true)} />
      <div className="sp-landsraad-house-name"><strong>{houseName(task)}</strong>
        <small className={winner ? `won-${sideClass(winner)}` : ""}>{task.completed ? winner ? <>{winner}<span className="word"> won</span></> : "Completed" : isClose(task, amounts) ? "Close Race" : first ? <>{first}<span className="word"> leads</span></> : "No Leader Yet"}</small></div>
      {unsaved && <i className="sp-landsraad-unsaved" role="img" aria-label="Unsaved" title="Unsaved" />}
    </div>
    <Race task={task} amounts={amounts} />
  </>;
}

/** All houses of the term in board order; a house grows into its contributions, rewards and goal. */
export function LandsraadBoard({ tasks, amounts, unsaved, details }: {
  tasks: LandsraadTask[];
  // By task id; missing while the database keeps no split between the factions.
  amounts: Map<string, FactionAmounts>;
  unsaved: (task: LandsraadTask) => boolean;
  details: (task: LandsraadTask) => ReactNode;
}) {
  const [filter, setFilter] = useState<HouseFilter>("all");
  const [open, setOpen] = useState<{ id: string; origin: HTMLElement } | null>(null);
  const opened = open && tasks.find((task) => task.task_id === open.id);
  const matches: Record<HouseFilter, (task: LandsraadTask) => boolean> = { all: () => true, open: (task) => !task.completed, close: (task) => isClose(task, amounts.get(task.task_id)), won: (task) => Boolean(task.completed) };
  const won = (side: Side) => tasks.filter((task) => wonBy(task) === side).length;
  const atreides = won("Atreides"), harkonnen = won("Harkonnen"), left = tasks.length - atreides - harkonnen;
  return <section className="sp-card">
    <div className="sp-card-head"><h2>Houses</h2>{tasks.length > 0 && <div className="sp-push"><Segments label="Highlight Houses" value={filter} onChange={setFilter} items={[
      { id: "all", label: "All" }, { id: "open", label: "Open" }, { id: "close", label: "Close Races", count: tasks.filter(matches.close).length }, { id: "won", label: "Won", count: tasks.filter(matches.won).length }
    ]} /></div>}</div>
    {tasks.length ? <>
      <div className="sp-landsraad-score">
        <div><span className="sp-landsraad-swatch atre" />Atreides<strong>{atreides}</strong></div>
        <div className="sp-landsraad-score-bar" role="img" aria-label={`${atreides} houses for Atreides, ${harkonnen} for Harkonnen, ${left} open`}><i className="atre" style={{ flexGrow: atreides }} /><i className="open" style={{ flexGrow: left }} /><i className="hark" style={{ flexGrow: harkonnen }} /></div>
        <div><strong>{harkonnen}</strong>Harkonnen<span className="sp-landsraad-swatch hark" /></div>
      </div>
      <div className="sp-landsraad-board">{tasks.map((task) => <article key={task.task_id} className={`sp-landsraad-house ${task.completed ? `won ${sideClass(wonBy(task))}` : ""} ${matches[filter](task) ? "" : "off"}`}
        {...openable((origin) => setOpen({ id: task.task_id, origin }), `Open House ${houseName(task)}`)}><Face task={task} amounts={amounts.get(task.task_id)} unsaved={unsaved(task)} /></article>)}</div>
    </> : <Empty icon={Landmark} title="No Houses Yet">Houses appear once the game generates the tasks of this term.</Empty>}
    {open && opened && <Expand inline origin={open.origin} label={houseName(opened)} width={860} height={640} className="sp-landsraad-open" onClose={() => setOpen(null)} header={<div className="sp-landsraad-open-head"><Face task={opened} amounts={amounts.get(opened.task_id)} unsaved={unsaved(opened)} /></div>}>{details(opened)}</Expand>}
  </section>;
}
