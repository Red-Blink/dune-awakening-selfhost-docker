import { describe, expect, it } from "vitest";
import { notAcceptedManyMessage, notAcceptedNotice, notAcceptedNothingMessage, notAcceptedOneMessage } from "./notAccepted";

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
});
