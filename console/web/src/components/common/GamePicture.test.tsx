import { fireEvent, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { GAME_PICTURE_FALLBACK, GamePicture } from "./GamePicture";

it("keeps a failed image on the placeholder and retries when the source changes", () => {
  const { container, rerender } = render(<GamePicture src="/buggy.webp" />);
  const image = () => container.querySelector("img")!;

  fireEvent.error(image());
  expect(image()).toHaveAttribute("src", GAME_PICTURE_FALLBACK);
  rerender(<GamePicture src="/buggy.webp" wide />);
  expect(image()).toHaveAttribute("src", GAME_PICTURE_FALLBACK);
  rerender(<GamePicture src="/bike.webp" />);
  expect(image()).toHaveAttribute("src", "/bike.webp");
  rerender(<GamePicture src="/buggy.webp" />);
  expect(image()).toHaveAttribute("src", "/buggy.webp");
});
