import { useState } from "react";
import { CatalogItemThumb } from "../../components/common/ItemCatalog";
import { Menu, type MenuItem } from "../../spatial";
import "./slots.css";

export type BoardSlot = { itemId: string; templateId: string; name: string; image?: string; quantity: number };

/**
 * One container's slots as squares. Pressing an item opens its actions from
 * the item itself; the filter dims what does not match, so slots keep their place.
 */
export function SlotBoard<T extends BoardSlot>({ cells, label, filter = "", menu, onEmpty }: {
  cells: (T | null)[];
  label: string;
  filter?: string;
  menu: (slot: T) => (MenuItem | null | false | undefined)[];
  // When set, an empty slot is a button that offers to fill it.
  onEmpty?: (index: number) => void;
}) {
  const [open, setOpen] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const query = filter.trim().toLocaleLowerCase();
  const picked = open && cells.find((slot) => slot?.itemId === open.id);
  return <>
    <div className="sp-slots" role="group" aria-label={label}>{cells.map((slot, index) => slot
      ? <button type="button" key={slot.itemId} className={`sp-slot ${query && !slot.name.toLocaleLowerCase().includes(query) ? "dim" : ""}`} aria-haspopup="menu" aria-expanded={open?.id === slot.itemId}
        aria-label={`${slot.name} ×${slot.quantity.toLocaleString()}, slot ${index}`} title={slot.name} onClick={(event) => setOpen({ id: slot.itemId, anchor: event.currentTarget })}>
        <CatalogItemThumb item={{ id: slot.templateId, itemId: slot.templateId, name: slot.name, image: slot.image || "" }} />{slot.quantity > 1 && <b>{slot.quantity.toLocaleString()}</b>}
      </button>
      : onEmpty
        ? <button type="button" key={`empty-${index}`} className="sp-slot free" aria-label={`Add an item to slot ${index}`} onClick={() => onEmpty(index)} />
        : <span key={`empty-${index}`} className="sp-slot free" aria-hidden="true" />)}</div>
    {open && picked && <Menu anchor={open.anchor} label={picked.name} onClose={() => setOpen(null)} items={[{ heading: `${picked.name}, ${picked.quantity.toLocaleString()}` }, ...menu(picked)]} />}
  </>;
}
