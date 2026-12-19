import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../../api/client";
import { adminApi, type PlayerLoginMessage } from "../../api/admin";
import { playersApi } from "../../api/players";
import { PlayerLoginMessages } from "./PlayerLoginMessages";

vi.mock("../../api/admin", () => ({ adminApi: { playerLoginMessages: vi.fn(), queuePlayerLoginMessage: vi.fn(), cancelPlayerLoginMessage: vi.fn() } }));
vi.mock("../../api/players", () => ({ playersApi: { list: vi.fn() } }));

beforeEach(() => vi.resetAllMocks());

test("searches while typing, selects and removes recipients, and queues the remaining players together", async () => {
  const text = "Ask me for the updated .ini file.";
  const row: PlayerLoginMessage = { id: "message-1", recipientName: "Fixture Player", message: text, status: "pending", createdAt: "2026-12-09T10:00:00Z" };
  let queue: PlayerLoginMessage[] = [];
  vi.mocked(adminApi.playerLoginMessages).mockImplementation(async () => ({ messages: queue }));
  vi.mocked(playersApi.list).mockImplementation(async ({ q } = {}) => ({
    rows: q === "Another" ? [{ actor_id: 44, character_name: "Another Player", online_status: "Offline" }] : [
      { actor_id: 42, character_name: "Fixture Player", online_status: "Offline" },
      { actor_id: 43, character_name: "Fixture Two", online_status: "Online" }
    ], totalCount: 3, totalPlayers: 3, capabilities: { players: true }
  }));
  vi.mocked(adminApi.queuePlayerLoginMessage).mockImplementation(async () => ({ messages: queue = [row] }));
  vi.mocked(adminApi.cancelPlayerLoginMessage).mockImplementation(async () => ({ messages: queue = [{ ...row, status: "cancelled", message: "" }] }));
  render(<PlayerLoginMessages />);

  const form = screen.getByRole("region", { name: "Message on Next Login" });
  const submit = within(form).getByRole("button", { name: "Queue Message" });
  expect(submit).toBeDisabled();
  const recipient = within(form).getByRole("combobox", { name: "Recipients" });
  await waitFor(() => expect(recipient).toBeEnabled());
  fireEvent.change(recipient, { target: { value: "Fi" } });
  fireEvent.change(recipient, { target: { value: "Fixture" } });
  const first = await within(form).findByRole("option", { name: /Fixture Player/ });
  expect(playersApi.list).toHaveBeenCalledTimes(1);
  fireEvent.click(first);
  expect(first).toHaveAttribute("aria-selected", "true");
  fireEvent.click(within(form).getByRole("option", { name: /Fixture Two/ }));
  fireEvent.change(recipient, { target: { value: "Another" } });
  await within(form).findByRole("option", { name: /Another Player/ });
  fireEvent.keyDown(recipient, { key: "ArrowDown" });
  fireEvent.keyDown(recipient, { key: "Enter" });
  fireEvent.keyDown(recipient, { key: "Escape" });
  fireEvent.click(within(form).getByRole("button", { name: "Remove Fixture Two" }));
  expect(within(form).queryByRole("button", { name: "Remove Fixture Two" })).toBeNull();
  expect(within(form).getByRole("button", { name: "Remove Fixture Player" })).toBeVisible();
  expect(within(form).getByRole("button", { name: "Remove Another Player" })).toBeVisible();
  fireEvent.change(within(form).getByRole("textbox", { name: "Message" }), { target: { value: text } });
  fireEvent.click(submit);
  expect(await within(form).findByText("Pending", { exact: true })).toBeVisible();
  expect(adminApi.queuePlayerLoginMessage).toHaveBeenCalledWith(["42", "44"], text);
  expect((await within(form).findByText(text)).closest("[data-no-translate]")).not.toBeNull();
  fireEvent.click(within(form).getByRole("button", { name: "Cancel Message" }));
  expect(await within(form).findByText("Cancelled", { exact: true })).toBeVisible();
  expect(adminApi.cancelPlayerLoginMessage).toHaveBeenCalledWith(row.id);
  expect(within(form).queryByText(text)).toBeNull();
});

test("ignores an older response after the live query changes", async () => {
  vi.mocked(adminApi.playerLoginMessages).mockResolvedValue({ messages: [] });
  type Response = Awaited<ReturnType<typeof playersApi.list>>;
  let finishOld: (value: Response) => void = () => undefined;
  const old = new Promise<Response>((resolve) => { finishOld = resolve; });
  vi.mocked(playersApi.list).mockImplementation(async ({ q } = {}) => q === "Old" ? old : ({
    rows: [{ actor_id: 52, character_name: "Current Result" }], totalCount: 1, totalPlayers: 1, capabilities: { players: true }
  }));
  render(<PlayerLoginMessages />);
  const input = screen.getByRole("combobox", { name: "Recipients" });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: "Old" } });
  await waitFor(() => expect(playersApi.list).toHaveBeenCalledTimes(1));
  const oldSignal = vi.mocked(playersApi.list).mock.calls[0][1]?.signal;
  fireEvent.change(input, { target: { value: "Current" } });
  expect(oldSignal?.aborted).toBe(true);
  expect(await screen.findByRole("option", { name: "Current Result" })).toBeVisible();
  await act(async () => finishOld({ rows: [{ actor_id: 51, character_name: "Outdated Result" }], totalCount: 1, totalPlayers: 1, capabilities: { players: true } }));
  expect(screen.queryByRole("option", { name: "Outdated Result" })).toBeNull();
});

test("hides the queue when the session cannot read it", async () => {
  vi.mocked(adminApi.playerLoginMessages).mockRejectedValue(new ApiError("Permission denied", 403));
  const view = render(<PlayerLoginMessages />);
  await vi.waitFor(() => expect(view.container).toBeEmptyDOMElement());
});
