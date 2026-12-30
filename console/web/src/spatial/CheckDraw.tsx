/** A check that draws itself. Big adds the circle, for finished flows. */
export function CheckDraw({ big = false }: { big?: boolean }) {
  return <svg className={`sp-check ${big ? "big" : ""}`} viewBox="0 0 24 24" aria-hidden="true">
    {big && <circle cx="12" cy="12" r="10" pathLength={1} />}
    <path pathLength={1} d={big ? "m7.5 12.3 3 3 6-6.4" : "M4.5 12.5 10 18 20 6.5"} />
  </svg>;
}
