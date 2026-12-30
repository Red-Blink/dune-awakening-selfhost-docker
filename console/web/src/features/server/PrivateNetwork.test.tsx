import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, post } from "../../api/client";
import { PrivateNetwork } from "./PrivateNetwork";

vi.mock("../../api/client", () => ({ api: vi.fn(), post: vi.fn() }));
const read = vi.mocked(api), write = vi.mocked(post);
const base = { state: "absent", managed: false, ip: null, selected: "auto", ports: { tcp: [31982,31983], udp: [7777,7840] } };
const ip = "100.88.77.66";
const connected = { ...base, managed: true, state: "connected", ip, binding: "different" };
const apply = vi.fn(), confirm = vi.fn().mockResolvedValue(true);
const show = () => render(<PrivateNetwork apply={apply} confirm={confirm} disabled={false} result={null}/>);
beforeEach(() => { vi.stubGlobal("location", new URL("https://console.example")); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); read.mockReset(); write.mockReset(); vi.useRealTimers(); });
const button = (name: string) => screen.getByRole("button", { name });
const removal = { ...connected, removalProof: "device-proof" };
const choice = () => screen.getByRole("checkbox", { name: /Also remove this device/ });
const both = () => button("Remove From Server and Account");

it.each([true, false])("HTTP removal stays local, including with server token availability %s", async serverToken => {
  vi.stubGlobal("location", new URL("http://192.168.1.10:8088"));
  read.mockResolvedValueOnce({ ...removal, serverToken }).mockResolvedValue(base);
  write.mockResolvedValueOnce({ ...base, removedIp: ip });
  show();
  await statusShown();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(document.querySelector("input[type=password]")).toBeNull();
  expect(screen.queryByText(/secure page|certificate|token/i)).toBeNull();
  confirm.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(button("Remove Tailscale")); });
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button("Remove Tailscale"));
  const link = await screen.findByRole("link", { name: "Remove From Tailscale Account" });
  expect(link).toHaveAttribute("href", "https://login.tailscale.com/admin/machines");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  expect(write).toHaveBeenCalledExactlyOnceWith("/api/server/private-network", { action: "remove" });
  await act(async () => { fireEvent.click(button("Check Connection")); });
  expect(screen.getByText(ip)).toBeVisible();
  fireEvent.click(button("Done"));
  expect(button("Set Up Tailscale")).toBeVisible();
  expect(screen.queryByText(ip)).toBeNull();
});

// The removal form resets once the first status is in. Wait for that before using it.
const statusShown = async () => { await screen.findByText("Connected"); await act(async () => undefined); };

it("keeps local removal the default even when a server token is configured", async () => {
  read.mockResolvedValue({ ...removal, serverToken: true });
  write.mockResolvedValueOnce(base);
  show();
  await statusShown();
  expect(choice()).not.toBeChecked();
  fireEvent.click(button("Remove Tailscale"));
  await screen.findByText("Tailscale removed from this server.");
  expect(write).toHaveBeenCalledWith("/api/server/private-network", { action: "remove" });
  expect(screen.getByRole("link", { name: /Remove From Tailscale Account/ })).toBeVisible();
  expect(screen.getByText(/Only remove a device/)).toBeVisible();
  expect(screen.queryByText(ip)).toBeNull();
});

it("requires a separate confirmation, clears the password and never sends a device ID", async () => {
  read.mockResolvedValue(removal);
  write.mockResolvedValueOnce(base);
  show();
  await statusShown();
  fireEvent.click(choice());
  const field = screen.getByLabelText("Tailscale API Access Token");
  expect(field).toHaveAttribute("type", "password");
  expect(both()).toBeDisabled();
  fireEvent.change(field, { target: { value: "dummy" } });
  confirm.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(both()); });
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining(ip), expect.objectContaining({ danger: true }));
  expect(write).not.toHaveBeenCalled();
  expect(field).toHaveValue("");
  fireEvent.change(field, { target: { value: "dummy" } });
  fireEvent.click(both());
  await screen.findByText("Tailscale removed from this server and your account.");
  expect(screen.queryByRole("link", { name: /Remove From Tailscale Account/ })).toBeNull();
  expect(write).toHaveBeenCalledWith("/api/server/private-network",
    { action: "remove-device", removalProof: "device-proof", apiToken: "dummy" });
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("keeps a failed account removal separate from the local-only action", async () => {
  read.mockResolvedValue({ ...removal, serverToken: true });
  write.mockRejectedValueOnce(new Error("Tailscale denied access."));
  show();
  await statusShown();
  fireEvent.click(choice());
  expect(screen.queryByLabelText("Tailscale API Access Token")).toBeNull();
  fireEvent.click(both());
  expect(await screen.findByRole("alert")).toHaveTextContent("Tailscale denied access.");
  expect(write).toHaveBeenCalledExactlyOnceWith("/api/server/private-network",
    { action: "remove-device", removalProof: "device-proof", useServerToken: true });
  expect(choice()).toBeChecked();
  fireEvent.click(choice());
  expect(button("Remove Tailscale")).toBeEnabled();
});

it("clears the opt-in when a refresh detects a different device", async () => {
  read.mockResolvedValueOnce(removal).mockResolvedValue({ ...removal, removalProof: "new-device" });
  show();
  await statusShown();
  fireEvent.click(choice());
  fireEvent.click(button("Check Connection"));
  await waitFor(() => expect(choice()).not.toBeChecked());
  expect(write).not.toHaveBeenCalled();
});

it("never installs on page load or cancelled confirmation", async () => {
  read.mockResolvedValue(base);
  confirm.mockResolvedValueOnce(false);
  show();
  await screen.findByRole("button", { name: "Set Up Tailscale" });
  await act(async () => { fireEvent.click(button("Set Up Tailscale")); });
  expect(confirm).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
});
it("presents a private QR and watches approval without applying a game restart", async () => {
  vi.useFakeTimers();
  read.mockResolvedValueOnce(base).mockResolvedValue(connected);
  const sign = { ...base, managed: true, state: "login" };
  write.mockResolvedValueOnce(sign).mockResolvedValueOnce({ ...sign, loginUrl: "https://login.tailscale.com/a/example" });
  await act(async () => { show(); });
  await act(async () => { fireEvent.click(button("Set Up Tailscale")); });
  await act(async () => { fireEvent.click(button("Sign In With Tailscale")); });
  expect(screen.getByRole("link", { name: /Open Tailscale Sign-In/ })).toHaveAttribute("rel","noopener noreferrer");
  expect(document.querySelector(".pn-auth svg")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(document.querySelector(".pn-auth")).toBeNull();
  expect(apply).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button("Apply and Restart")); });
  expect(apply).toHaveBeenCalledWith(ip);
});
it("shows the saved address, verifies the game and protects an active tunnel", async () => {
  read.mockResolvedValue({ ...connected, selected: ip, binding: "matched" });
  show();
  const facts = await screen.findByText("Using Tailscale");
  fireEvent.click(screen.getByText("Connection Details"));
  expect(facts).toBeVisible();
  expect(button("Disconnect")).toBeDisabled();
  expect(button("Remove Tailscale")).toBeDisabled();
  expect(button("Copy Instructions")).toBeVisible();
  await act(async () => { fireEvent.click(button("Switch to Automatic")); });
  expect(apply).toHaveBeenCalledWith("auto");
});
it("can recover an inactive selection and never takes over another installation", async () => {
  read.mockResolvedValueOnce({ ...base, state: "offline", selected: ip, managed: true })
    .mockResolvedValue({ ...base, state: "external", ip });
  show();
  expect(await screen.findByText("Reconnect")).toBeVisible();
  expect(button("Remove Tailscale")).toBeDisabled();
  fireEvent.click(button("Check Connection"));
  await waitFor(() => expect(screen.queryByText("Remove Tailscale")).toBeNull());
  expect(button("Apply and Restart")).toBeEnabled();
});
it("shows an actionable owner-only message after a refusal", async () => {
  read.mockRejectedValue(new Error("Sign in as the Console owner."));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent(/owner/);
  expect(screen.queryByRole("button", { name: "Set Up Tailscale" })).toBeNull();
  expect(write).not.toHaveBeenCalled();
});
