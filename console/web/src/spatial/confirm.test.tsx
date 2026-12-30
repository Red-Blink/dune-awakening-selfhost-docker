import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoldButton, PulseButton, RunButton } from "./confirm";
import { clearToasts, toast, ToastStack } from "./toasts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { act(() => clearToasts()); vi.useRealTimers(); });

describe("HoldButton", () => {
  it("cancels on a pointer leaving the target and on Escape during keyboard hold", () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to Delete</HoldButton>);
    const button = screen.getByRole("button");
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerLeave(button);
    act(() => { vi.advanceTimersByTime(1500); });
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: "Escape" });
    act(() => { vi.advanceTimersByTime(1500); });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([PulseButton, HoldButton])("does not retain a pending second click on Escape or after disable", (Button) => {
    const confirm = vi.fn();
    const { rerender } = render(<Button onConfirm={confirm}>Delete</Button>);
    const button = screen.getByRole("button");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Escape" });
    fireEvent.click(button);
    rerender(<Button onConfirm={confirm} disabled>Delete</Button>);
    rerender(<Button onConfirm={confirm}>Delete</Button>);
    fireEvent.click(button);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("confirms only after the full hold", () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm} holdMs={1000}>Hold to Delete</HoldButton>);
    const button = screen.getByRole("button");
    fireEvent.pointerDown(button, { button: 0 });
    act(() => { vi.advanceTimersByTime(900); });
    expect(confirm).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(150); });
    expect(confirm).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(window);
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("cancels when released early, also outside the button", () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm} holdMs={1000}>Hold to Delete</HoldButton>);
    fireEvent.pointerDown(screen.getByRole("button"), { button: 0 });
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.pointerUp(window);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not fire after it unmounts mid-hold", () => {
    const confirm = vi.fn();
    const { unmount } = render(<HoldButton onConfirm={confirm} holdMs={1000}>Hold to Delete</HoldButton>);
    fireEvent.pointerDown(screen.getByRole("button"), { button: 0 });
    unmount();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("can be held with the keyboard and stops on release", () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm} holdMs={1000}>Hold to Delete</HoldButton>);
    const button = screen.getByRole("button");
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: "Enter", repeat: true });
    fireEvent.keyUp(button, { key: "Enter" });
    act(() => { vi.advanceTimersByTime(1500); });
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(button, { key: " " });
    act(() => { vi.advanceTimersByTime(1100); });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks once more when it is clicked without a pointer", () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to Delete</HoldButton>);
    fireEvent.click(screen.getByRole("button"));
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Click Again to Confirm" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("PulseButton", () => {
  it("needs a second click and forgets the first after a while", () => {
    const confirm = vi.fn();
    render(<PulseButton ask="Restart Now?" onConfirm={confirm}>Restart Map</PulseButton>);
    fireEvent.click(screen.getByRole("button", { name: "Restart Map" }));
    act(() => { vi.advanceTimersByTime(4100); });
    fireEvent.click(screen.getByRole("button", { name: "Restart Map" }));
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restart Now?" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("RunButton", () => {
  it("never shows success for a failed action", async () => {
    const onError = vi.fn();
    render(<RunButton run={() => Promise.reject(new Error("Nope"))} onError={onError} doneLabel="Saved">Save</RunButton>);
    await act(async () => { fireEvent.click(screen.getByRole("button")); });
    expect(onError).toHaveBeenCalledWith("Nope");
    expect(screen.getByRole("button")).toHaveTextContent("Save");
    expect(screen.queryByText("Saved")).toBeNull();
  });
});

describe("toasts", () => {
  it("reports a failed undo instead of claiming it worked", async () => {
    render(<ToastStack />);
    act(() => { toast("Member Removed", { undo: () => Promise.reject(new Error("Database is busy")) }); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); await Promise.resolve(); });
    expect(screen.getByText("Undo Failed")).toBeInTheDocument();
    expect(screen.queryByText("Change Undone")).toBeNull();
  });
});

it("runs once when it is clicked again while the check still shows", async () => {
  const run = vi.fn().mockResolvedValue(undefined);
  render(<RunButton run={run} doneLabel="Sent">Send Now</RunButton>);
  await act(async () => { fireEvent.click(screen.getByRole("button")); });
  fireEvent.click(screen.getByRole("button", { name: "Sent" }));
  expect(run).toHaveBeenCalledTimes(1);
  act(() => { vi.advanceTimersByTime(1600); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send Now" })); });
  expect(run).toHaveBeenCalledTimes(2);
});

it("lets later messages go after the last one was closed below the pointer", () => {
  render(<ToastStack />);
  act(() => { toast("First"); });
  fireEvent.pointerEnter(screen.getByRole("region", { name: "Notifications" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  act(() => { vi.advanceTimersByTime(300); });
  act(() => { toast("Second", { ms: 1000 }); });
  act(() => { vi.advanceTimersByTime(1000); });
  act(() => { vi.advanceTimersByTime(300); });
  expect(screen.queryByText("Second")).toBeNull();
});

describe("HoldButton after a press that ended outside", () => {
  it("still answers the next click without a pointer", () => {
    render(<HoldButton onConfirm={() => {}}>Stop</HoldButton>);
    const button = screen.getByRole("button", { name: /Stop/ });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerLeave(button);
    fireEvent.pointerUp(window);
    act(() => { vi.advanceTimersByTime(1); });
    fireEvent.click(button);
    expect(button.textContent).toContain("Click Again to Confirm");
  });
});
