import { ExperimentalFeatures } from "../settings/ExperimentalFeatures";
import { PageHead } from "../../spatial";
import "./spatial.css";

type Confirm = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

/** The cards themselves; the Experimental tab in Settings shows the same ones. */
export function ExperimentalCards({ confirmAction }: { confirmAction: Confirm }) {
  return <>
    <p className="sp-feat-intro">These features work, but can change or stop after a game update.</p>
    <div className="sp-feats"><ExperimentalFeatures confirmAction={confirmAction} /></div>
  </>;
}

// Experimental, opt-in features that are not part of the core console. They keep
// their own nav entry so they stay clearly separated from stable tools.
export function ExperimentalFeaturesPanel({ confirmAction }: { confirmAction: Confirm }) {
  return <section className="sp-stack">
    <PageHead title="Experimental Features" intro="Opt-in extras for self-hosted servers. Each one can be turned on or off on its own." />
    <ExperimentalCards confirmAction={confirmAction} />
  </section>;
}
