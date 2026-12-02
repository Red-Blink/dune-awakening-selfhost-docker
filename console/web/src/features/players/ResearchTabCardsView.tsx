import type { ReactNode } from "react";
import { researchCardSections, type ResearchCard } from "./researchTabCards";

// The Water Discipline tab of the Research screen as sections of cards with "learned / total" counts, as the Tau editor draws
// it. A card is Purchased, Not purchased (a click unlocks it, and the card says so), or Locked by the game (no action, and the
// card says why). The card logic is in researchTabCards.ts; this component only draws it.
export function ResearchTabCardsView({
  cards,
  filterTerms,
  canAct,
  busyKey,
  onUnlock,
  renderResult
}: {
  cards: ResearchCard[];
  filterTerms: string[];
  canAct: boolean;
  busyKey: string;
  onUnlock: (card: ResearchCard) => void;
  renderResult: (resultKey: string) => ReactNode;
}) {
  const sections = researchCardSections(cards, filterTerms);
  if (!sections.length) return <p className="playerAdmin_note">{cards.length ? "No card matches the filter." : "No research cards found."}</p>;
  return (
    <div className="playerAdmin_researchSections">
      {sections.map((section) => (
        <section className="playerAdmin_researchSection" key={section.category} aria-label={section.category}>
          <h5 className="playerAdmin_researchSectionHead">
            <span className="playerAdmin_researchSectionName">{section.category}</span>
            <span className="playerAdmin_researchSectionCount">{section.learned} / {section.cards.length}</span>
          </h5>
          <ul className="playerAdmin_researchGrid" role="list">
            {section.shown.map((card) => {
              const inner = (
                <>
                  <span className="playerAdmin_researchCardName">{card.name}</span>
                  <span className="playerAdmin_researchCardState">{busyKey === `research:${card.key}` ? "Researching..." : card.label}</span>
                  {card.detail ? <span className="playerAdmin_researchCardMore">{card.detail}</span> : null}
                </>
              );
              const className = `playerAdmin_researchCard playerAdmin_researchCard--${card.kind}${card.partial ? " playerAdmin_researchCard--partial" : ""}`;
              return (
                <li key={card.key}>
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
