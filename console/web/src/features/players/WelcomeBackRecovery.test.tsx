// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, post } from "../../api/client";
import { WelcomeBackRecovery } from "./WelcomeBackRecovery";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));
const review = { id: "incident", state: "review", suggested: 2, options: [
  { tier: 2, types: 1, units: 40, items: [{ name: "Copper Ingot", quantity: 40 }] }
] };
const confirm = vi.fn();
const props = { playerId: "15", playerName: "Example", offline: true, confirm };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(api).mockResolvedValue(review); });
afterEach(cleanup);
describe("Welcome Back recovery", () => {
  it("requires explicit approval after preview and locks the tier once queued", async () => {
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const result = { id: "incident", state: "partial", remaining: 20, total: 40, tier: 2 };
    vi.mocked(post).mockResolvedValue({ result });
    render(<WelcomeBackRecovery {...props} />);
    const button = await screen.findByText("Recover Package");
    expect(screen.getByText("Copper Ingot")).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await screen.findByText("Recover Package");
    expect(post).not.toHaveBeenCalled();
    vi.mocked(api).mockResolvedValue(result);
    fireEvent.click(button);
    expect(await screen.findByText("20 of 40 units delivered")).toBeTruthy();
    expect(post).toHaveBeenCalledWith("/api/players/15/welcome-back", { id: "incident", tier: 2, confirmation: "RECOVER WELCOME BACK", emptyConfirmed: true });
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("cannot queue a grant for an online player", async () => {
    render(<WelcomeBackRecovery {...props} offline={false} />);
    expect((await screen.findByRole("button") as HTMLButtonElement).disabled).toBe(true);
  });
  it("does not show a grant control for a healthy player", async () => {
    vi.mocked(api).mockResolvedValue({ state: "none" });
    const { container } = render(<WelcomeBackRecovery {...props} />);
    await waitFor(() => expect(api).toHaveBeenCalledOnce());
    expect(container.childElementCount).toBe(0);
  });
});
