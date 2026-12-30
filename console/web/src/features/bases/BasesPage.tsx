import { type ComponentProps, useEffect, useState } from "react";
import { baseBackupsApi } from "../../api/baseBackups";
import { Segments } from "../../spatial";
import { BasesPanel } from "./BasesPanel";
import { BaseBackupsView } from "./BaseBackupsView";

// The Bases tab: live bases, or the bases players have picked up with the
// in-game base backup tool. Backups are not live bases (they are hidden from
// the Bases list), so they get their own view rather than a per-base tab.

type BasesView = "bases" | "backups";

const VIEW_STORAGE_KEY = "bases_view";

function storedView(): BasesView {
  try {
    return sessionStorage.getItem(VIEW_STORAGE_KEY) === "backups" ? "backups" : "bases";
  } catch {
    return "bases";
  }
}

export function BasesPage(props: ComponentProps<typeof BasesPanel>) {
  const [view, setView] = useState<BasesView>(storedView);
  const [bases, setBases] = useState<number>();
  const [backups, setBackups] = useState<number>();

  // Only the count beside the toggle; the view itself reports its own errors.
  useEffect(() => {
    let active = true;
    baseBackupsApi.list("").then((result) => { if (active) setBackups((current) => current ?? result.rows?.length); }).catch(() => {});
    return () => { active = false; };
  }, []);

  // Opening a base from elsewhere (Players, Live Map) must land on the list.
  useEffect(() => {
    if (props.focusRequest?.nonce) setView("bases");
  }, [props.focusRequest?.nonce]);

  function changeView(next: BasesView) {
    setView(next);
    try {
      sessionStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {}
  }

  const viewSwitch = <Segments label="Section" value={view} onChange={changeView} items={[{ id: "bases", label: "Bases", count: bases }, { id: "backups", label: "Base Backups", count: backups }]} />;

  return view === "backups"
    ? <BaseBackupsView onError={props.onError} confirmAction={props.confirmAction} viewSwitch={viewSwitch} onCount={setBackups} />
    : <BasesPanel {...props} viewSwitch={viewSwitch} onCount={setBases} onOpenBackups={() => changeView("backups")} />;
}
