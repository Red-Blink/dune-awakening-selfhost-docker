import { lazy, useState } from "react";
import { Palette } from "lucide-react";
import { LazyDialogBoundary } from "../components/common/LazyTabBoundary";

const ThemePanel = lazy(() => import("./ThemePanel").then((module) => ({ default: module.ThemePanel })));

/** The header button and its lazy dialog. State lives here so the picker is testable without the whole App. */
export function ThemeLauncher({ onOpen }: { onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button
      className="community-button language-shortcut"
      type="button"
      data-launch="theme"
      title="Console Theme"
      aria-label="Console Theme"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => {
        setOpen(true);
        onOpen?.();
      }}
    ><Palette size={19} aria-hidden="true" /></button>
    {open && <LazyDialogBoundary label="Loading Themes" onDismiss={() => setOpen(false)}>
      <ThemePanel onClose={() => setOpen(false)} />
    </LazyDialogBoundary>}
  </>;
}
