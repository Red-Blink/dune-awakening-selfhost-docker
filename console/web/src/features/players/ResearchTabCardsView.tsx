import { useEffect, useRef, useState, type ReactNode } from "react";
import { researchCardSections, type ResearchCard } from "./researchTabCards";
import { researchPictureFor } from "./researchTabPictures";

// A tab of the Research screen (Water Discipline) as sections of cards with "learned / total" counts. A card is Purchased, Not
// purchased (a click unlocks it, and the card says so), Needs repair (purchased but missing its recipe or building; a click
// repairs it), or Locked by the game (no action, and the card says why). The card logic is in researchTabCards.ts; this
// component only draws it.
export type ResearchCardFocusRequest = { key: string; nonce: number };
export type ResearchCardResultState = { key: string; tone: "success" | "danger"; lines: string[] };

// The outcome of a card action, one phrase per line so each line can be translated on its own.
export function ResearchCardResult({ result, resultKey }: { result: ResearchCardResultState | null; resultKey: string }) {
  if (!result || result.key !== resultKey) return null;
  return (
    <span className="inline-action-result-wrap">
      <span className={`inline-action-result ${result.tone}`}>
        {result.lines.map((line) => <span key={line} className="playerAdmin_researchResultLine">{line}</span>)}
      </span>
    </span>
  );
}

// "3 / 7" for the eye and "3 of 7 purchased" for a screen reader, which would read the slash aloud.
function SectionCount({ learned, total }: { learned: number; total: number }) {
  const count = learned;
  return (
    <span className="playerAdmin_researchSectionCount">
      <span aria-hidden="true">{count} / {total}</span>
      <span className="sr-only">{`${count} of ${total} purchased`}</span>
    </span>
  );
}

// The game's picture of a card. The box has a fixed size, so the grid does not shift when the picture loads; a card without a
// picture, or whose picture fails to load, keeps an empty box (no broken-image icon). The card's text already names the entry,
// so the picture is decoration for a screen reader.
function ResearchCardPicture({ pictureKey }: { pictureKey: string }) {
  const src = researchPictureFor(pictureKey);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="playerAdmin_researchCardPic playerAdmin_researchCardPic--none" aria-hidden="true" data-research-picture="none" />;
  return <img className="playerAdmin_researchCardPic" src={src} alt="" width={44} height={44} loading="lazy" decoding="async" data-research-picture="game" onError={() => setFailed(true)} />;
}

export function ResearchTabCardsView({
  cards,
  sections: sectionOrder,
  filterTerms,
  canAct,
  busyKey,
  onUnlock,
  renderResult,
  announcement = "",
  focusRequest = null
}: {
  cards: ResearchCard[];
  // The sections in the game's order, as the listing gives them.
  sections: string[];
  filterTerms: string[];
  canAct: boolean;
  busyKey: string;
  onUnlock: (card: ResearchCard) => void;
  renderResult: (resultKey: string) => ReactNode;
  // The text of the latest result, for the live region that announces it.
  announcement?: string;
  // Moves keyboard focus to a card after a write: the card the page acted on, whose button is gone or was disabled meanwhile.
  focusRequest?: ResearchCardFocusRequest | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusRequest) return;
    const target = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-research-card]") || []).find((element) => element.dataset.researchCard === focusRequest.key);
    target?.focus();
  }, [focusRequest]);
  const sections = researchCardSections(cards, filterTerms, sectionOrder);
  return (
    <div className="playerAdmin_researchSections" ref={root}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      {!sections.length
        ? <p className="playerAdmin_note">{cards.length ? "No card matches the filter." : "No research cards found."}</p>
        : sections.map((section) => (
          <section className="playerAdmin_researchSection" key={section.category} aria-label={section.category}>
            <h5 className="playerAdmin_researchSectionHead">
              <span className="playerAdmin_researchSectionName">{section.category}</span>
              <SectionCount learned={section.learned} total={section.cards.length} />
            </h5>
            <ul className="playerAdmin_researchGrid" role="list">
              {section.shown.map((card) => {
                const busy = busyKey === `research:${card.key}`;
                const inner = (
                  <>
                    <ResearchCardPicture pictureKey={card.key} />
                    <span className="playerAdmin_researchCardText">
                      <span className="playerAdmin_researchCardName">{card.name}</span>
                      <span className="playerAdmin_researchCardState">{busy ? (card.kind === "fix" ? "Repairing..." : "Researching...") : card.label}</span>
                      {card.detail ? <span className="playerAdmin_researchCardMore">{card.detail}</span> : null}
                    </span>
                  </>
                );
                const className = `playerAdmin_researchCard playerAdmin_researchCard--${card.kind}${card.partial ? " playerAdmin_researchCard--partial" : ""}`;
                return (
                  <li key={card.key} data-research-card={card.key} tabIndex={-1}>
                    {card.unlockKeys.length
                      ? <button type="button" className={className} title={card.title} disabled={!canAct} onClick={() => onUnlock(card)}>{inner}</button>
                      : <div className={className} title={card.title}>{inner}</div>}
                    {renderResult(card.key)}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
    </div>
  );
}
