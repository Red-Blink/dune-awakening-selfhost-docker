import { Gamepad2, Truck } from "lucide-react";
import { ExperimentalFeatures } from "../settings/ExperimentalFeatures";
import { GmIngameConsole } from "./GmIngameConsole";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";

type Confirm = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

// Experimental, opt-in features that are not part of the core console. Grouped
// under their own nav entry so they stay clearly separated from stable tools.
const EXPERIMENTAL_TABS: PageTab[] = [
  { id: "regis-tanks", label: "Regis Tanks", icon: Truck, widgets: ["experimental.tanks"] },
  { id: "gm-console", label: "GM Ingame Console", icon: Gamepad2, widgets: ["experimental.gmConsole"] },
];

export function ExperimentalFeaturesPanel({ confirmAction }: { confirmAction: Confirm }) {
  const { active, select, layoutEditMode, shows } = usePageTabs("arrakis.experimentalTab", EXPERIMENTAL_TABS);
  return (
    <section className="panel experimental-panel" aria-labelledby="experimental-panel-title">
      <header className="panel-header">
        <h2 id="experimental-panel-title">Experimental Features</h2>
        <p className="muted">Opt-in, community-contributed features for self-hosted servers. These are not part of the core console and can be turned on or off independently.</p>
      </header>
      {!layoutEditMode && <PageTabBar tabs={EXPERIMENTAL_TABS} active={active} onSelect={select} label="Experimental feature sections" idPrefix="experimental-tab" panelId="experimental-tab-panel" />}
      <div id="experimental-tab-panel" role={layoutEditMode ? undefined : "tabpanel"} aria-labelledby={layoutEditMode ? undefined : `experimental-tab-${active}`}>
        {shows("experimental.tanks") && <div className="experimental-tab-body"><ExperimentalFeatures confirmAction={confirmAction} /></div>}
        {shows("experimental.gmConsole") && <div className="experimental-tab-body"><GmIngameConsole confirmAction={confirmAction} /></div>}
      </div>
    </section>
  );
}
