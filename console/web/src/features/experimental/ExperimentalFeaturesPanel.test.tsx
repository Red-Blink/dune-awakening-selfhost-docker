import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExperimentalFeaturesPanel } from "./ExperimentalFeaturesPanel";

vi.mock("../settings/ExperimentalFeatures", () => ({ ExperimentalFeatures: () => <h2>Regis Tanks</h2> }));

it("only presents supported experiments", () => {
  render(<ExperimentalFeaturesPanel confirmAction={vi.fn()} />);
  expect(screen.getAllByRole("heading")).toEqual([
    screen.getByRole("heading", { level: 1, name: "Experimental Features" }),
    screen.getByRole("heading", { level: 2, name: "Regis Tanks" }),
  ]);
});
