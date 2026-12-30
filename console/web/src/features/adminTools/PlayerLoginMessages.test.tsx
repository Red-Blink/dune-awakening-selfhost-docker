import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { adminApi, type PlayerLoginMessage } from "../../api/admin";
import { playersApi } from "../../api/players";
import { LoginMessageFlow, useLoginMessages } from "./PlayerLoginMessages";

vi.mock("../../api/admin", () => ({ adminApi: { playerLoginMessages: vi.fn(), queuePlayerLoginMessage: vi.fn(), cancelPlayerLoginMessage: vi.fn() } }));
vi.mock("../../api/players", () => ({ playersApi: { list: vi.fn() } }));

beforeEach(() => vi.resetAllMocks());

const people = (...rows: [number, string][]) => ({ rows: rows.map(([actor_id, character_name]) => ({ actor_id, character_name, online_status: "Offline" })), totalCount: 60, totalPlayers: 60, capabilities: { players: true } });
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));

test("queues one message for all chosen players, also those found by different searches", async () => {
  vi.mocked(playersApi.list).mockImplementation(async ({ q } = {}) => q === "Another" ? people([44, "Another Player"]) : people([42, "Fixture Player"], [43, "Fixture Two"]));
  const onQueue = vi.fn(async () => undefined);
  render(<LoginMessageFlow origin={null} onClose={vi.fn()} onQueue={onQueue} />);
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Private Message" }), { target: { value: "Ask me for the file." } });
  next();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: /Fixture Player/ }));
  fireEvent.click(screen.getByRole("button", { name: /Fixture Two/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Player" }), { target: { value: "Another" } });
  fireEvent.click(await screen.findByRole("button", { name: /Another Player/ }));
  // Chosen players stay visible under another search, so they can be taken out again.
  fireEvent.click(screen.getByRole("button", { name: /Fixture Two/ }));
  next();
  expect(screen.getByText("Ask me for the file.", { selector: ".sp-inset" })).toHaveAttribute("data-no-translate");
  fireEvent.click(screen.getByRole("button", { name: "Queue Message" }));
  expect(await screen.findByText("Message Queued")).toBeInTheDocument();
  expect(onQueue).toHaveBeenCalledExactlyOnceWith(["42", "44"], "Ask me for the file.");
});

test("ignores an older response after the live query changes", async () => {
  type Response = Awaited<ReturnType<typeof playersApi.list>>;
  let finishOld: (value: Response) => void = () => undefined;
  const old = new Promise<Response>((resolve) => { finishOld = resolve; });
  vi.mocked(playersApi.list).mockImplementation(async ({ q } = {}) => q === "Old" ? old : q === "Current" ? people([52, "Current Result"]) : people([1, "First Page"]));
  render(<LoginMessageFlow origin={null} onClose={vi.fn()} onQueue={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Private Message" }), { target: { value: "Hi" } });
  next();
  const input = await screen.findByRole("searchbox", { name: "Search Player" });
  fireEvent.change(input, { target: { value: "Old" } });
  await waitFor(() => expect(playersApi.list).toHaveBeenCalledTimes(2));
  const oldSignal = vi.mocked(playersApi.list).mock.calls[1][1]?.signal;
  fireEvent.change(input, { target: { value: "Current" } });
  expect(oldSignal?.aborted).toBe(true);
  expect(await screen.findByRole("button", { name: /Current Result/ })).toBeVisible();
  await act(async () => finishOld(people([51, "Outdated Result"])));
  expect(screen.queryByRole("button", { name: /Outdated Result/ })).toBeNull();
});

test("cancels a queued message and keeps the answer of the server", async () => {
  const row: PlayerLoginMessage = { id: "message-1", recipientName: "Fixture Player", message: "Hi", status: "pending", createdAt: "2026-12-09T10:00:00Z" };
  vi.mocked(adminApi.playerLoginMessages).mockResolvedValue({ messages: [row] });
  vi.mocked(adminApi.cancelPlayerLoginMessage).mockResolvedValue({ messages: [{ ...row, status: "cancelled", message: "" }] });
  const { result } = renderHook(() => useLoginMessages());
  await waitFor(() => expect(result.current.messages).toHaveLength(1));
  await act(async () => result.current.cancel("message-1"));
  expect(adminApi.cancelPlayerLoginMessage).toHaveBeenCalledWith("message-1");
  expect(result.current.messages?.[0].status).toBe("cancelled");
});

test("reports the queue as unavailable when the session cannot read it", async () => {
  vi.mocked(adminApi.playerLoginMessages).mockRejectedValue(new ApiError("Permission denied", 403));
  const { result } = renderHook(() => useLoginMessages());
  await waitFor(() => expect(result.current.available).toBe(false));
});
