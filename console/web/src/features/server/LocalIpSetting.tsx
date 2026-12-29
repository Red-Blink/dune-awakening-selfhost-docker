import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { serverApi } from "../../api/server";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";

type Inventory = Awaited<ReturnType<typeof serverApi.localIps>>;

// Display names only. Keep interface identifiers and IPs intact in the API.
const interfaceNames: Record<string, string> = {
  tailscale: "Tailscale", dunets: "Tailscale", vpn: "VPN", openvpn: "OpenVPN", wg: "WireGuard",
  wireguard: "WireGuard", zerotier: "ZeroTier", tun: "TUN", tap: "TAP",
  lan: "LAN", wlan: "Wi-Fi", eth: "Ethernet"
};

function interfaceLabel(name: string) {
  return name.replace(/[a-z]+\d*/gi, token => {
    const kind = token.replace(/\d+$/, "").toLowerCase();
    const number = token.slice(kind.length);
    if (!Object.hasOwn(interfaceNames, kind)) return token[0].toUpperCase() + token.slice(1);
    return interfaceNames[kind] + (number && number !== "0" ? ` ${number}` : "");
  });
}

export function useLocalIp(enabled: boolean) {
  const [inventory, setInventory] = useState<Inventory>();
  const [draft, setDraft] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoading(true);
    setFailed(false);
    serverApi.localIps().then(result => {
      if (!Array.isArray(result.addresses) || !result.selected) throw new Error();
      if (active) setInventory(result);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [enabled, refresh]);

  const saved = inventory?.selected ?? "auto";
  const value = draft ?? saved;
  const addresses = inventory?.addresses ?? [];
  const missing = value !== "auto" && !addresses.some(item => item.address === value);
  return {
    value, addresses, missing, failed, loading, select: setDraft,
    changed: enabled && value !== saved,
    ready: !!inventory && !loading && !failed && !missing,
    refresh: () => setRefresh(previous => previous + 1),
    saved: (address: string) => {
      setInventory(previous => previous && { ...previous, selected: address });
      setDraft(undefined);
    }
  };
}

export function LocalIpSetting({ ip, disabled, onSetup }: { ip: ReturnType<typeof useLocalIp>; disabled: boolean; onSetup?: () => void }) {
  const current = ip.addresses.find(item => item.address === ip.value);
  return <div className="server-local-ip">
    <div className="server-hostname-label">
      <label htmlFor="local-game-ip">Local IP</label>
      <InfoTooltip id="local-game-ip-help" label="About Local IP" portal>
        Automatic uses LAN detection. A selected address is used for both the server listing and game connections. Connect your VPN on the server first, then refresh. All players must be able to reach this address.
      </InfoTooltip>
      {ip.missing ? <small>Unavailable</small> : current && <small dir="ltr">{interfaceLabel(current.interface)}</small>}
      {onSetup && !current && <button type="button" className="pn-shortcut" onClick={onSetup}>Private Network</button>}
    </div>
    <div className="server-local-ip-controls">
      <select id="local-game-ip" dir="ltr" value={ip.value} disabled={disabled || ip.loading || ip.failed}
        onChange={event => ip.select(event.target.value)}>
        <option value="auto">Automatic</option>
        {ip.missing && <option value={ip.value} disabled>{ip.value}</option>}
        {ip.addresses.map(item => <option key={item.address} value={item.address}>
          {item === current ? item.address : `${item.address} (${interfaceLabel(item.interface)})`}
        </option>)}
      </select>
      <button type="button" className="secondary" aria-label="Refresh Local IP Addresses" title="Refresh Local IP Addresses"
        disabled={disabled || ip.loading} onClick={ip.refresh}><RefreshCw size={17} aria-hidden="true" /></button>
    </div>
    {ip.failed ? <span role="alert">Could not load local addresses. Try refreshing.</span>
      : ip.missing ? <span role="alert">Reconnect the interface and refresh, or choose Automatic.</span>
      : ip.loading ? <span role="status" className="loading-dots">Loading Addresses</span> : null}
  </div>;
}
