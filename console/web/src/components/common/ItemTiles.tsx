import { useEffect, useMemo, useState } from "react";
import { ListFilter, Search } from "lucide-react";
import { Empty, MenuButton } from "../../spatial";
import { titleCase } from "../../lib/display";
import { CatalogItemThumb, loadFullCatalog, type CatalogItem } from "./ItemCatalog";
import "./itemTiles.css";

const SHOWN = 96;
// What is given most often comes first.
const ORDER = ["resources", "consumables", "weapons", "clothing", "vehicles"];
const place = (item: CatalogItem) => { const at = ORDER.indexOf(item.category || ""); return at < 0 || /augment/i.test(item.id) ? ORDER.length : at; };

/** Search field and picture tiles of the whole item catalog. */
export function ItemTiles({ picked, onPick, disabled }: { picked: (item: CatalogItem) => boolean; onPick: (item: CatalogItem) => void; disabled?: boolean }) {
  const [catalog, setCatalog] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  useEffect(() => {
    let current = true;
    loadFullCatalog().then((rows) => { if (current) setCatalog([...rows].sort((a, b) => place(a) - place(b))); }, (failure) => { if (current) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { current = false; };
  }, []);
  const categories = useMemo(() => [...new Set((catalog || []).map((item) => item.category || "").filter(Boolean))].sort(), [catalog]);
  const text = query.trim().toLowerCase();
  const found = useMemo(() => (catalog || []).filter((item) => (!category || item.category === category) && (!text || `${item.name} ${item.id}`.toLowerCase().includes(text))), [catalog, category, text]);
  return <>
    <div className="sp-item-search"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Items" aria-label="Search Items" autoComplete="off" />
      {categories.length > 1 && <MenuButton icon={ListFilter} label={category ? `Category: ${titleCase(category)}` : "Choose a Category"} className={category ? "picked" : ""} items={["", ...categories].map((value) => ({ label: value ? titleCase(value) : "All Categories", checked: category === value, run: () => setCategory(value) }))} />}</div>
    <div className="sp-item-tiles">{error ? <p className="sp-note bad" role="alert">{error}</p> : !catalog ? <p className="muted loading-dots" role="status">Loading Items</p>
      : !found.length ? <Empty icon={Search} title="No Items Found">Try another item name.</Empty>
        : found.slice(0, SHOWN).map((item) => <button type="button" key={item.id} title={item.id} aria-pressed={picked(item)} disabled={disabled} onClick={() => onPick(item)}><CatalogItemThumb item={item} /><span>{item.name}</span></button>)}
      {found.length > SHOWN && <p className="muted sp-small">{(found.length - SHOWN).toLocaleString()} more items. Search to find them.</p>}</div>
  </>;
}
