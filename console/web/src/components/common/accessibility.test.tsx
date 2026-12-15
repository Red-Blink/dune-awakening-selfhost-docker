import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { dismissModal, modalFocus, moveOptionFocus, returnFocusAfterCancel } from "./accessibility";

describe("keyboard access", () => {
  it("moves focus in reading order in RTL without changing a saved selection", () => {
    const choose = vi.fn();
    render(<div style={{ direction: "rtl" }} role="tablist" onKeyDown={moveOptionFocus}>
      <button role="tab" aria-selected="true">First</button>
      <button role="tab" disabled>Unavailable</button>
      <button role="tab" onClick={choose}>Last</button>
    </div>);
    const [first, , last] = screen.getAllByRole("tab");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    expect(choose).not.toHaveBeenCalled();
  });

  it("waits for a pending trigger to be enabled without stealing the next focus", async () => {
    render(<><button disabled>Restart</button><button>Other</button></>);
    const [trigger, other] = screen.getAllByRole<HTMLButtonElement>("button");
    returnFocusAfterCancel(trigger);
    trigger.disabled = false;
    await new Promise(requestAnimationFrame);
    expect(trigger).toHaveFocus();
    returnFocusAfterCancel(trigger);
    other.focus();
    await new Promise(requestAnimationFrame);
    expect(other).toHaveFocus();
  });

  it("returns focus to the opener and does not dismiss a parent with a child dialog", () => {
    const cancel = vi.fn();
    const view = render(<><button>Open</button></>);
    const opener = screen.getByRole("button");
    opener.focus();
    view.rerender(<><button>Open</button><div className="modal-overlay" ref={modalFocus}
      onKeyDown={(event) => dismissModal(event, cancel)}>
      <button>Close</button>
      <div className="modal-overlay"><button>Nested</button></div>
    </div></>);
    fireEvent.keyDown(screen.getByText("Nested"), { key: "Escape" });
    expect(cancel).not.toHaveBeenCalled();
    const close = screen.getByText("Close");
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(cancel).toHaveBeenCalledTimes(1);
    view.rerender(<><button>Open</button></>);
    expect(opener).toHaveFocus();
  });
});
