import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { serverApi } from "../../api/server";
import { LocalIpSetting, useLocalIp } from "./LocalIpSetting";

vi.mock("../../api/server", () => ({ serverApi: { localIps: vi.fn() } }));
const vpn = { address: "100.92.7.5", interface: "tailscale0" };
const scan = vi.mocked(serverApi.localIps);
afterEach(() => { cleanup(); scan.mockReset(); });

function Form({ local = true }) {
  const ip = useLocalIp(local);
  return local && <>
    <LocalIpSetting ip={ip} disabled={false} />
    <button disabled={!ip.ready || !ip.changed} onClick={() => ip.saved(ip.value)}>Save</button>
  </>;
}

it("keeps Public unchanged and supports explicit selection and a return to Automatic", async () => {
  scan.mockResolvedValue({ selected: "auto", addresses: [vpn] });
  const { rerender } = render(<Form local={false} />);
  expect(scan).not.toHaveBeenCalled();
  rerender(<Form />);
  await screen.findByText("100.92.7.5 (Tailscale)");
  const select = screen.getByLabelText("Local IP");
  const save = screen.getByText("Save");
  expect(select).toHaveValue("auto");
  expect(save).toBeDisabled();
  fireEvent.change(select, { target: { value: vpn.address } });
  expect(screen.getByText("Tailscale")).toBeVisible();
  expect(select).toHaveDisplayValue(vpn.address);
  fireEvent.click(save);
  expect(save).toBeDisabled();
  fireEvent.change(select, { target: { value: "auto" } });
  expect(save).toBeEnabled();
});

it.each([
  ["vpn0", "VPN"], ["vpn2", "VPN 2"], ["wg0", "WireGuard"], ["openvpn", "OpenVPN"],
  ["eth0", "Ethernet"], ["custom-vpn", "Custom-VPN"], ["ens33", "Ens33"]
])("formats %s consistently in the menu and selection", async (name, label) => {
  scan.mockResolvedValue({ selected: "auto", addresses: [{ ...vpn, interface: name }] });
  render(<Form />);
  await screen.findByText(`${vpn.address} (${label})`);
  fireEvent.change(screen.getByLabelText("Local IP"), { target: { value: vpn.address } });
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByLabelText("Local IP")).toHaveValue(vpn.address);
});

it("retains an unavailable saved address until the operator chooses another or the VPN returns", async () => {
  scan.mockResolvedValueOnce({ selected: vpn.address, addresses: [] })
    .mockResolvedValueOnce({ selected: vpn.address, addresses: [vpn] });
  render(<Form />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Reconnect");
  expect(screen.getByLabelText("Local IP")).toHaveValue(vpn.address);
  fireEvent.click(screen.getByRole("button", { name: "Refresh Local IP Addresses" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByLabelText("Local IP")).toHaveValue(vpn.address);
  expect(screen.getByText("Save")).toBeDisabled();
});

it("recovers from a failed scan without silently replacing a draft", async () => {
  scan.mockResolvedValue({ selected: "auto", addresses: [vpn] });
  render(<Form />);
  await screen.findByText("100.92.7.5 (Tailscale)");
  fireEvent.change(screen.getByLabelText("Local IP"), { target: { value: vpn.address } });
  scan.mockRejectedValueOnce(new Error("Offline"));
  const refresh = screen.getByRole("button", { name: "Refresh Local IP Addresses" });
  fireEvent.click(refresh);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load");
  expect(screen.getByText("Save")).toBeDisabled();
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.getByText("Save")).toBeEnabled());
  expect(screen.getByLabelText("Local IP")).toHaveValue(vpn.address);
});
