import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { api, post } from "../../api/client";
import type { ReactNode } from "react";
import "./PrivateNetwork.css";

const endpoint = "/api/server/private-network";
const labels = {
  absent: "Not Installed", login: "Sign In Required", offline: "Disconnected", approval: "Approval Required",
  connected: "Connected", external: "Managed on Host", stopped: "Stopped", failed: "Needs Attention",
  starting: "Starting", waiting: "Waiting for Connection"
};
type Connection = {
  state: keyof typeof labels;
  managed: boolean;
  ip: string | null;
  selected: string;
  binding?: "matched" | "partial" | "different" | "stopped" | "unknown";
  loginUrl?: string;
  ports: { tcp: number[]; udp: number[] };
  outdated?: boolean;
  removalProof?: string;
  serverToken?: boolean;
  removedIp?: string | null;
  busy: boolean;
};
type Action = "install" | "connect" | "start" | "disconnect" | "remove" | "remove-device";
type Removal = { removalProof: string; apiToken?: string; useServerToken?: boolean };
type Props = {
  serverTitle?: string;
  apply: (ip: string) => Promise<void>;
  confirm: (message: string, options?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  result: ReactNode;
  disabled: boolean;
};

export function PrivateNetwork({ apply, confirm, result, disabled, serverTitle }: Props) {
  const [data, setData] = useState<Connection>();
  const [login, setLogin] = useState("");
  const [pending, setPending] = useState<Action | "apply" | "check" | "">("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [instructions, setInstructions] = useState(false);
  const [removeProof, setRemoveProof] = useState("");
  const [removedIp, setRemovedIp] = useState<string | null>();
  const [removedBoth, setRemovedBoth] = useState(false);
  const token = useRef<HTMLInputElement>(null);
  const [entered, setEntered] = useState(false);
  const serial = useRef(0);
  const state = data?.state;
  const online = !!data?.ip && (state === "connected" || state === "external");
  const selected = !!data && !!data.ip && data.ip === data.selected;
  const usingTunnel = selected || (!data?.ip && !!data?.selected.startsWith("100."));
  const stillBound = data?.binding === "matched" || data?.binding === "partial";
  const locked = !!pending || disabled || data?.busy;
  const canRemoveDevice = location.protocol === "https:" && !!data?.managed && !!data.removalProof && !usingTunnel && !stillBound;
  const removeDevice = canRemoveDevice && removeProof === data?.removalProof;
  const credentialReady = data?.serverToken || entered;
  function resetRemoval() {
    if (token.current) token.current.value = "";
    setEntered(false);
    setRemoveProof("");
  }
  useEffect(() => {
    resetRemoval();
  }, [data?.removalProof, data?.serverToken, usingTunnel, stillBound]);
  useEffect(() => {
    if (!removedBoth) return;
    const timer = window.setTimeout(() => setRemovedBoth(false), 10400);
    return () => window.clearTimeout(timer);
  }, [removedBoth]);
  const step = !data || state === "absent" ? 0 : !online ? 1 : !selected || data.binding === "different" || data.binding === "partial" ? 2 : 3;

  async function update(action?: Action | "apply" | "check", ip?: string, removal?: Removal) {
    const ticket = ++serial.current;
    if (action) {
      setPending(action);
      setRemovedBoth(false);
      setError("");
      setChecked(false);
      setCopied(false);
    }
    try {
      if (action === "apply" && ip) await apply(ip);
      const next = action && action !== "apply" && action !== "check"
        ? await post<Connection>(endpoint, { action, ...removal }) : await api<Connection>(endpoint, { cache: "no-store" });
      if (ticket !== serial.current) return;
      if (!next || !Object.hasOwn(labels, next.state)) throw new Error("Could not read the network status.");
      if (next.loginUrl && /^https:\/\/login\.tailscale\.com\/a\/[\w-]+$/.test(next.loginUrl)) setLogin(next.loginUrl);
      else if (next.state !== "login" || action === "disconnect") setLogin("");
      setData(next);
      if (action === "remove" && !next.managed) setRemovedIp(next.removedIp ?? null);
      else if (next.managed || action === "remove-device") setRemovedIp(undefined);
      if (action === "remove-device") setRemovedBoth(true);
      setError("");
      if (action === "check") setChecked(true);
    } catch (e) {
      if (ticket === serial.current) {
        setLogin("");
        setError(e instanceof Error ? e.message : "Check the connection and try again.");
      }
    } finally {
      if (ticket === serial.current && action) setPending("");
    }
  }
  useEffect(() => {
    void update();
    return () => { serial.current++; };
  }, []);
  useEffect(() => {
    if (pending || !data || error) return;
    const timer = window.setTimeout(() => void update(), login || data.busy || ["starting", "approval", "waiting"].includes(data.state) ? 3000 : 20000);
    return () => window.clearTimeout(timer);
  }, [data, login, pending, error]);
  useEffect(() => {
    if (!login) return;
    const timer = window.setTimeout(() => setLogin(""), 300000);
    return () => window.clearTimeout(timer);
  }, [login]);

  async function change(action: Action) {
    if (action === "remove" && removeDevice && data) {
      if (!credentialReady || !removeProof) return;
      const removal: Removal = data.serverToken ? { removalProof: removeProof, useServerToken: true }
        : { removalProof: removeProof, apiToken: token.current?.value.trim() };
      if (token.current) token.current.value = "";
      setEntered(false);
      const accepted = await confirm("Remove this device (" + data.ip + ") from your Tailscale account and delete its local sign-in? Friends will lose access. Reconnecting requires a new sign-in and new invitations.",
        { danger: true, confirmLabel: "Remove Both" });
      if (accepted) await update("remove-device", undefined, removal);
      return;
    }
    const message = action === "install"
      ? "Install the Tailscale container on this Linux server? It needs host networking and permission to manage its tunnel and traffic rules. Your game address will stay the same."
      : action === "disconnect" ? "Disconnect this server from Tailscale? Anyone using this connection will lose access."
      : action === "remove" ? "Remove Tailscale and its saved sign-in from this server? You can remove the device from your Tailscale account afterwards." : "";
    if (!message || await confirm(message, { danger: action !== "install" })) await update(action);
  }

  const invite = "Install Tailscale from https://tailscale.com/download and sign in. Accept my server invite, connect Tailscale and open Dune: Awakening. Search for " +
    (serverTitle?.trim() || "our server") + " in the server browser and join. Keep Tailscale connected while you play.";
  async function copyInvite() {
    try { await navigator.clipboard.writeText(invite); setCopied(true); }
    catch { setInstructions(true); }
  }

  return <section className="sp-card private-network">
    <div className="pn-heading">
      <div><h2><ShieldCheck size={18} aria-hidden="true" />Private Network</h2>
        <p>Let friends join through Tailscale, without opening ports on your router.</p>
      </div>
      <span className={online ? "pn-status connected" : "pn-status"} role="status">
        {pending === "install" ? "Installing" : pending === "connect" ? "Connecting" : state ? labels[state] : error ? "Unavailable" : "Checking"}
      </span>
    </div>
    {error && <div className="pn-error" role="alert">{error}</div>}
    {removedIp !== undefined && !data?.managed ? <div className="pn-removal pn-local-result">
      <h5 role="status"><Check size={18} aria-hidden="true"/>Tailscale removed from this server.</h5>
      {removedIp ? <>
        <p>To remove it from your account too, find this IP on the Machines page and choose Remove from the device menu.</p>
        <p className="pn-last-ip">Tailscale IP <code dir="ltr">{removedIp}</code></p>
      </> : <p>If you signed in, check the Machines page. Only remove a device you can identify as this server.</p>}
      <div className="pn-buttons">
        <a className="pn-account-link" href="https://login.tailscale.com/admin/machines" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          Remove From Tailscale Account <ExternalLink size={16} aria-hidden="true"/>
        </a>
        <button type="button" className="secondary" onClick={() => setRemovedIp(undefined)}>Done</button>
      </div>
    </div> : data && <>
      <ol aria-label="Private Network Setup" className="pn-steps">
        {["Set Up Tailscale", "Sign In", "Apply to Server", "Invite Friends"].map((label, i) =>
          <li key={label} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : ""}>
            <span className="pn-step-marker">{i < step ? <Check size={15} aria-label="Complete" /> : <span>{i + 1}</span>}</span>{label}
          </li>)}
      </ol>
      <div className="pn-body">
        <div className="pn-content">
          {state === "absent" && <>
            <h5>Connect this server</h5>
            <p>Running Dune in a virtual machine? Set up Tailscale here, even if your desktop is already connected. The server gets its own address.</p>
            <p>You’ll sign in with Tailscale in your browser. You decide when to switch the game over.</p>
          </>}
          {state === "login" && <>
            <h5>Sign in to Tailscale</h5>
            <p>Use the account you want to manage this server with. Your password stays with Tailscale.</p>
            {login && <div className="pn-auth">
              <QRCodeSVG value={login} size={152} marginSize={4} title="Scan to sign in to Tailscale" />
              <div><a href={login} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open Tailscale Sign-In <ExternalLink size={15}/></a>
                <p>Open the link or scan the code on your phone. Keep both private. This page updates after approval.</p>
              </div>
            </div>}
          </>}
          {state === "approval" && <p>Approve this machine in the Tailscale dashboard. This page checks automatically.</p>}
          {state === "offline" && <p>Reconnect Tailscale to use this server’s private address again.</p>}
          {state === "external" && <p>Tailscale is installed outside the Console. Manage its connection and access rules on the host.</p>}
          {state === "external" && !online && <p>Connect Tailscale on the server, then check again.</p>}
          {state === "waiting" && <p>Waiting for Tailscale to come online with an active IPv4 address.</p>}
          {state === "starting" && <p>Waiting for the Tailscale service to start.</p>}
          {state === "stopped" && <p>The managed Tailscale service is stopped.</p>}
          {state === "failed" && <p>Check Linux TUN support and Docker permissions for IPv4 and IPv6 traffic rules.</p>}
          {data.outdated && <p role="alert">Game ports changed. Switch to Automatic and reinstall the managed connection to update its rules.</p>}
          {online && !data.outdated && (step === 2 ? <>
            <h5>Use Tailscale for Dune</h5>
            <p>Switch to Local mode and use the Tailscale IP for the server listing and game traffic. All players will need access to this network.</p>
            <p>Applying this change restarts running game services and disconnects players on affected maps.</p>
          </> : <>
            <h5><Users size={18} aria-hidden="true"/> Invite friends</h5>
            <p>Open the Tailscale dashboard, find this server and choose Share. Send each friend their own invitation and the instructions below.</p>
            <p>Check access rules before sharing. Allow only the game ports listed here. Keep the Console, SSH and database private.</p>
            <div className="pn-buttons"><button type="button" className="secondary" onClick={copyInvite}><Copy size={16}/>{copied ? "Instructions Copied" : "Copy Instructions"}</button>
              <button type="button" className="secondary" aria-expanded={instructions} onClick={() => setInstructions(!instructions)}>{instructions ? "Hide Instructions" : "Show Instructions"}</button>
            </div>
            {instructions && <p className="pn-invite" dir="auto">{invite}</p>}
          </>)}
          <div className="pn-buttons">
            {state === "absent" && <button disabled={locked} onClick={() => change("install")}>Set Up Tailscale</button>}
            {state === "stopped" && <button disabled={locked} onClick={() => change("start")}>Start Tailscale</button>}
            {state === "login" && !login && <button disabled={locked} onClick={() => change("connect")}>Sign In With Tailscale</button>}
            {state === "offline" && <button disabled={locked} onClick={() => change("connect")}>Reconnect</button>}
            {step === 2 && !data.outdated && <button disabled={locked} onClick={() => update("apply", data.ip!)}>Apply and Restart</button>}
            {usingTunnel && <button className="secondary" disabled={locked} onClick={() => update("apply", "auto")}>Switch to Automatic</button>}
            {(online || state === "approval") && <a target="_blank" rel="noopener noreferrer" href="https://login.tailscale.com/admin/machines">Tailscale Dashboard <ExternalLink size={15}/></a>}
          </div>
          {result}
        </div>
      </div>
    </>}
    {checked && !error && online && <p role="status">Server check complete. A player joining from another network is the final connection test.</p>}
    {removedBoth && <div className="pn-removal-result" role="status">Tailscale removed from this server and your account.</div>}
    <details className="sp-more"><summary>Connection Details</summary><div className="pn-more">
    {data && removedIp === undefined && <dl className="pn-facts">
          <div><dt>Tailscale IP</dt><dd dir="ltr">{data.ip || "—"}</dd></div>
          <div><dt>Saved Local IP</dt><dd dir="ltr">{data.selected === "auto" ? "Automatic" : data.selected}</dd></div>
          <div><dt>Game Servers</dt><dd>{!online ? "Not Connected" : data.binding === "matched" ? "Using Tailscale" : data.binding === "different" ? "Different Address" : data.binding === "stopped" ? "Stopped" : "Unverified"}</dd></div>
          <div><dt>Game Ports</dt><dd dir="ltr">TCP {data.ports.tcp.join(", ")}<br/>UDP {data.ports.udp.join("–")}</dd></div>
          {data.managed && <div><dt>Start With Docker</dt><dd>Enabled</dd></div>}
        </dl>}
    {canRemoveDevice && data && <div className="pn-removal">
      <label className="pn-choice">
        <input type="checkbox" checked={removeDevice} disabled={locked}
          onChange={event => event.target.checked ? setRemoveProof(data.removalProof!) : resetRemoval()}/>
        Also remove this device from my Tailscale account
      </label>
      {removeDevice && <>
        <p>Only the device at <bdi dir="ltr">{data.ip}</bdi> will be removed. Friends will need a new invitation.</p>
        {data.serverToken ? <p>The Console will use the API token configured on this server.</p> : <>
          <label className="pn-token">Tailscale API Access Token
            <input type="password" autoComplete="off" spellCheck={false} ref={token} dir="ltr"
              disabled={locked} maxLength={512} onChange={event => setEntered(!!event.target.value.trim())}/>
          </label>
          <p>Use a short-lived token with device removal permission. The Console won’t save it. Revoke it after use.</p>
          <a href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noopener noreferrer">Create API Access Token <ExternalLink size={15}/></a>
        </>}
      </>}
    </div>}
    <div className="pn-buttons pn-footer">
      <button className="secondary" disabled={locked} onClick={() => update("check")}><RefreshCw size={16}/>{pending === "check" ? "Checking" : "Check Connection"}</button>
      {data?.managed && <>
        {(online || login || state === "approval") && <button className="secondary" disabled={locked || usingTunnel || stillBound} onClick={() => change("disconnect")}>Disconnect</button>}
        <button className="secondary pn-remove" disabled={locked || usingTunnel || stillBound || (removeDevice && !credentialReady)} onClick={() => change("remove")}>
          {pending === "remove" || pending === "remove-device" ? <>Removing<span aria-hidden="true" className="loading-dots"/></>
            : removeDevice ? "Remove From Server and Account" : "Remove Tailscale"}
        </button>
      </>}
    </div>
    </div></details>
    {usingTunnel && data?.managed && <p>Switch the game to another address before disconnecting or removing Tailscale.</p>}
    {!usingTunnel && stillBound && data?.managed && <p>Game servers are still using Tailscale. Wait for the restart to finish, then check the connection.</p>}
  </section>;
}
