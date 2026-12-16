import { describe, expect, it } from "vitest";
import { notAcceptedAcceptsLead, notAcceptedManyMessage, notAcceptedNotice, notAcceptedNothingMessage, notAcceptedOneMessage } from "./notAccepted";

describe("notAcceptedNotice", () => {
  it("says nothing when nothing was skipped", () => {
    expect(notAcceptedNotice(undefined, false)).toBe("");
    expect(notAcceptedNotice([], true)).toBe("");
  });

  it("names one skipped item and says nothing was added", () => {
    expect(notAcceptedNotice([{ templateId: "SpiceSand", name: "Spice Sand" }], false))
      .toBe(`${notAcceptedOneMessage} Spice Sand. ${notAcceptedNothingMessage}`);
  });

  it("names every skipped item and drops the nothing-added line when something went in", () => {
    expect(notAcceptedNotice([{ templateId: "Stone", name: "Granite Stone" }, { templateId: "X", name: "" }], true))
      .toBe(`${notAcceptedManyMessage} Granite Stone, X.`);
  });

  it("names what a type-restricted container takes, with how many more there are", () => {
    const skipped = [{ templateId: "SpiceSand", name: "Spice Sand" }];
    expect(notAcceptedNotice(skipped, false, { names: ["Schematic A", "Schematic B"], total: 629 }))
      .toBe(`${notAcceptedOneMessage} Spice Sand. ${notAcceptedNothingMessage} ${notAcceptedAcceptsLead} Schematic A, Schematic B, +627.`);
    expect(notAcceptedNotice(skipped, true, { names: ["Spice Sand"], total: 1 }))
      .toBe(`${notAcceptedOneMessage} Spice Sand. ${notAcceptedAcceptsLead} Spice Sand.`);
    expect(notAcceptedNotice(skipped, false, { names: [], total: 0 })).toBe(`${notAcceptedOneMessage} Spice Sand. ${notAcceptedNothingMessage}`);
  });
});
