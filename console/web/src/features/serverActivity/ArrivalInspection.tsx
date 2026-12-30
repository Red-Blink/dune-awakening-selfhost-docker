import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Backpack, BookOpen, Brain, ChevronLeft, ChevronRight, ClipboardList, ScanSearch, X } from "lucide-react";
import { api } from "../../api/client";
import { cycleDialogFocus } from "../../components/common/accessibility";
import { PageTabBar, type PageTab } from "../../components/common/PageTabs";
import "./arrivalInspection.css";

export type ArrivalSummary = {
  arrival_id?: string | null;
  previous_arrival_id?: string | null;
  arrival_status?: "pending" | "captured" | "unavailable" | "expired" | "restricted" | null;
};

type Item = {
  template: string;
  name?: string;
  quantity: string | null;
  equipped: boolean | null;
  augments: { name: string; grade: number | null; rolls: (number | null)[]; review: boolean }[];
};
type Profile = {
  name: string;
  level: number | null;
  xp: string | null;
  wallet: { currency: string; balance: string | null }[] | null;
  coins: string | null;
  inventory: Item[] | null;
  skills: string[] | null;
  research: string[] | null;
  truncated: string[];
};
type Snapshot = {
  id: string;
  count: number;
  captured_at: string;
  detected_at: string;
  arrival: Profile;
  current: Profile | null;
  previous_id: string | null;
  next_id: string | null;
};

const tabs: PageTab[] = [
  { id: "overview", label: "Overview", icon: ClipboardList, widgets: [] },
  { id: "inventory", label: "Inventory", icon: Backpack, widgets: [] },
  { id: "skills", label: "Skills", icon: Brain, widgets: [] },
  { id: "research", label: "Research", icon: BookOpen, widgets: [] }
];
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const numbers = new Intl.NumberFormat();

function amount(value: string | number | null) {
  if (value == null || !/^-?\d+$/.test(String(value))) return <span className="muted">Unavailable</span>;
  const n = BigInt(value);
  return <span className={n < 0n ? "activity-review" : undefined}>
    <bdi data-no-translate>{numbers.format(n)}</bdi>{n < 0n && <> · <span>Check Amount</span></>}
  </span>;
}

function itemNeedsReview(item: Item) {
  return !!item.quantity?.startsWith("-") || item.augments.some((aug) => aug.review || aug.rolls.includes(null));
}

function ItemStack({ item }: { item: Item }) {
  return <div className="arrival-stack">
    <strong>× {amount(item.quantity)}</strong>
    {item.equipped === true && <span className="arrival-equipped">Equipped</span>}
    {item.equipped === false && <span className="muted">Carried</span>}
    {item.augments.map((augment, index) => <div key={index} className="arrival-augment">
      <strong data-no-translate>{augment.name}</strong>
      {augment.grade !== null && <> · <span>Grade</span> {augment.grade}</>}
      {augment.rolls.length > 0 && <div><span>Rolls</span> <bdi data-no-translate>{augment.rolls.map((v) => v ?? "—").join(", ")}</bdi></div>}
      {(augment.review || augment.rolls.includes(null)) && <strong className="activity-review">Check Roll Data</strong>}
    </div>)}
  </div>;
}

// A missing field or a bounded sample cannot establish that an item was absent.
function missing(profile: Profile, field: "inventory" | "wallet" | "skills" | "research") {
  return profile[field] == null || profile.truncated.includes(field)
    ? <span className="muted">Unavailable</span> : <span className="muted">None</span>;
}

type Row = { key: string; title: ReactNode; value: (profile: Profile) => ReactNode; search?: string; review?: boolean };
function comparisonRows(section: string, arrival: Profile, current: Profile | null): Row[] {
  const profiles = current ? [arrival, current] : [arrival];
  if (section === "skills" || section === "research") {
    const sets = new Map(profiles.map((p) => [p, new Set(p[section])]));
    return [...new Set(profiles.flatMap((p) => p[section] ?? []))].map((name) => ({
      key: name, title: <span data-no-translate>{name}</span>, search: name,
      value: (p) => sets.get(p)?.has(name) ? <span>Unlocked</span> : missing(p, section)
    }));
  }
  if (section === "inventory") {
    // Preserve individual stacks and their rolls, even for duplicate templates.
    const items = new Map<string, Map<Profile, Item[]>>();
    for (const profile of profiles) {
      for (const item of profile.inventory ?? []) {
        const sides = items.get(item.template) ?? new Map<Profile, Item[]>();
        const stacks = sides.get(profile) ?? [];
        stacks.push(item);
        sides.set(profile, stacks);
        items.set(item.template, sides);
      }
    }
    return [...items].map(([template, sides]): Row => {
      const stacks = [...sides.values()].flat();
      const name = stacks.find((item) => item.name)?.name;
      return {
        key: template,
        title: <div data-no-translate>{name || template}{name && name !== template && <small className="muted">{template}</small>}</div>,
        search: [template, name, ...stacks.flatMap((item) => item.augments.map((a) => a.name))].join(" "),
        review: stacks.some(itemNeedsReview),
        value: (p) => sides.get(p)?.map((item, i) => <ItemStack key={i} item={item} />) ?? missing(p, "inventory")
      };
    }).sort((a, b) => Number(b.review) - Number(a.review));
  }
  const metrics: Row[] = [
    { key: "name", title: <span>Character</span>, value: (p) => <bdi data-no-translate>{p.name}</bdi> },
    { key: "level", title: <span>Level</span>, value: (p) => amount(p.level) },
    { key: "xp", title: <span>XP</span>, value: (p) => amount(p.xp) },
    { key: "coins", title: <span>Carried Solari Coins</span>, value: (p) => amount(p.coins) }
  ];
  const currencies = new Set(profiles.flatMap((p) => p.wallet?.map((w) => w.currency) ?? []));
  for (const currency of currencies) {
    metrics.push({ key: "wallet-" + currency, title: currency, value: (p) => {
      const wallet = p.wallet?.find((w) => w.currency === currency);
      return wallet ? amount(wallet.balance) : missing(p, "wallet");
    } });
  }
  if (!currencies.size) metrics.push({ key: "wallet", title: <span>Wallet</span>, value: (p) => missing(p, "wallet") });
  return metrics;
}

function Comparison({ data, section }: { data: Snapshot; section: string }) {
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(50);
  const { arrival, current } = data;
  const rows = useMemo(() => comparisonRows(section, arrival, current), [section, arrival, current]);
  const term = filter.trim().toLowerCase();
  const visible = term ? rows.filter((row) => row.search?.toLowerCase().includes(term)) : rows;
  const field = section === "inventory" || section === "skills" || section === "research" ? section : null;
  const partial = (p: Profile) => field ? p.truncated.includes(field) : p.truncated.length > 0;
  return <>
    {field && rows.length > 0 && <label className="arrival-filter">
      <span>Filter Results</span>
      <input type="search" value={filter} onChange={(event) => { setFilter(event.target.value); setLimit(50); }} />
    </label>}
    {partial(arrival) && <small className="activity-review">The arrival snapshot is partial.</small>}
    {current && partial(current) && <small className="activity-review">The current profile is partial.</small>}
    {field && arrival[field] == null && <small className="muted">Arrival data unavailable for this section.</small>}
    {field && current && current[field] == null && <small className="muted">Current data unavailable for this section.</small>}
    {visible.length > 0 ? <div className="arrival-comparison" role="table" aria-label="Character Comparison">
      <div role="row" className="arrival-head">
        <span role="columnheader">{tabs.find((tab) => tab.id === section)?.label}</span>
        <span role="columnheader">First Observed</span>
        {current && <span role="columnheader">Current</span>}
      </div>
      {visible.slice(0, limit).map((row) => <div role="row" key={row.key}>
        <div role="rowheader">{row.title}</div>
        <div role="cell">{row.value(arrival)}</div>
        {current && <div role="cell">{row.value(current)}</div>}
      </div>)}
    </div> : <p className="activity-empty">{term ? "No matching results." : "No entries recorded."}</p>}
    {limit < visible.length && <button type="button" className="secondary" onClick={() => setLimit(limit + 50)}>Show More</button>}
  </>;
}

function SnapshotDetails({ data, select }: { data: Snapshot; select: (id: string) => void }) {
  const id = useId();
  const [section, setSection] = useState("overview");
  const { arrival, current, detected_at, captured_at, previous_id, next_id } = data;
  const review = [arrival, current].some((p) => p?.inventory?.some(itemNeedsReview));
  return <>
    <div className="arrival-heading">
      <h4 data-no-translate>{arrival.name}</h4>
      <span className="muted"><span>Recorded Transfers</span> · {numbers.format(data.count)}</span>
    </div>
    <dl className="arrival-times">
      <div><dt>Detected</dt><dd><time dateTime={detected_at}>{clock.format(new Date(detected_at))}</time></dd></div>
      <div><dt>Captured</dt><dd><time dateTime={captured_at}>{clock.format(new Date(captured_at))}</time></dd></div>
    </dl>
    <small className="muted">The Console recorded this character on your server. They may have played before the snapshot was captured.</small>
    {(previous_id || next_id) && <nav className="arrival-history" aria-label="Arrival History">
      {previous_id && <button type="button" className="secondary" onClick={() => select(previous_id)}>
        <ChevronLeft size={16} aria-hidden="true" /> Previous Arrival
      </button>}
      {next_id && <button type="button" className="secondary" onClick={() => select(next_id)}>
        Next Arrival <ChevronRight size={16} aria-hidden="true" />
      </button>}
    </nav>}
    {!current && <small className="muted">Current character data is unavailable. Only the arrival snapshot is shown.</small>}
    {review && <small className="activity-review">Review the highlighted inventory values. Unusual values alone do not prove cheating.</small>}
    <PageTabBar tabs={tabs} active={section} onSelect={setSection} label="Inspection Sections" idPrefix={id} panelId={id + "-panel"} />
    <div role="tabpanel" tabIndex={0} id={id + "-panel"} aria-labelledby={id + "-" + section} className="arrival-results">
      <Comparison key={section} data={data} section={section} />
    </div>
  </>;
}

export function ArrivalInspection({ arrivalId, onClose }: { arrivalId: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [id, setId] = useState(arrivalId);
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api<Snapshot>(`/api/server-activity?view=arrival&id=${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [id, retry]);

  function dismiss() {
    dialog.current?.close();
    onClose();
  }
  function select(target: string) {
    setData(null);
    setError("");
    if (target === id) setRetry((n) => n + 1);
    else setId(target);
    closeButton.current?.focus();
  }
  return <dialog ref={dialog} onKeyDown={cycleDialogFocus} className="confirm-modal arrival-inspection" aria-label="Arrival Inspection"
    onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <div className="confirm-modal-title">
      <h3><ScanSearch size={20} aria-hidden="true" /> Arrival Inspection</h3>
      <button type="button" className="icon-action" aria-label="Close dialog" ref={closeButton} onClick={dismiss}><X size={18} /></button>
    </div>
    <div className="arrival-body" key={id}>
      {error && <div role="alert" className="result-panel result-fail">{error} <button type="button" onClick={() => select(id)}>Retry</button></div>}
      {!data && !error && <p role="status" className="loading-dots">Loading Arrival Snapshot</p>}
      {data && <SnapshotDetails data={data} select={select} />}
    </div>
  </dialog>;
}
