# Play with friends using Tailscale

**Status:** Current | **Last Updated:** December 2026

Use **Server Control → Private Network** when friends outside your home need to join your server. Each player needs Tailscale on their gaming device. The machine that runs Dune needs its own connection, too.

If you run Dune inside an Ubuntu VM on Windows, open the Console in your usual browser. The setup runs inside the VM. You can keep Windows connected to Tailscale while you do this.

## Connect the server

1. Sign in as the Console owner over a trusted connection. Keep your usual LAN access to the Console available.
2. Choose **Set Up Tailscale** and review the installation prompt. This installs a separate Docker container on the Linux server. You can keep playing while you set it up.
3. Choose **Sign In With Tailscale**. Open the sign-in link or scan the QR code yourself. Keep both private. Never send this code to friends or post it in a support request.
4. Approve the server in Tailscale if asked. Wait for **Connected** and check that a Tailscale IP appears.
5. When players are ready to disconnect, choose **Apply and Restart**. This changes the game to Local mode, saves the Tailscale address and restarts the running Director, Gateway, Survival_1 and Overmap services. Other running map instances may need a separate restart.

If the server already has Tailscale, the Console shows **Managed on Host**. Connect that installation on the server, then choose **Check Connection**. The Console leaves the existing installation under your control.

## Invite players

Open **Tailscale Dashboard**, find the server device and use **Share**. For the managed installation, look for a device named `dune-server` or a numbered variant. Match the IP shown in the Console. Share the server VM, even if you also have a Windows device in the list.

Review access rules before inviting anyone. Limit access to the game TCP and UDP ports in the Console. Keep the management interface, SSH and database private. See [Tailscale machine sharing](https://tailscale.com/docs/features/sharing).

Send the invitation privately and use **Copy Instructions** for the joining steps. If the browser restricts clipboard access, choose **Show Instructions** and copy the text manually. Players should keep Tailscale connected while playing, including those on your LAN.

**Check Connection** checks the server and compares the configured addresses of running Survival_1 and Overmap containers. Have a player on another network join through the in-game browser to verify access from their device.

## Disconnect or recover

- If the tunnel goes offline, choose **Reconnect**. If the service has stopped, choose **Start Tailscale**. After reconnecting, check the addresses again.
- To go back to LAN play, choose **Switch to Automatic** and confirm the restart. You can also choose a different Local IP under **Manage**. If the server was public, restore Public mode under **Manage** instead.
- After switching the game away from the tunnel, wait for both game servers to finish restarting. Choose **Disconnect** to keep the saved sign-in. **Remove Tailscale** deletes the managed container and its local sign-in. By default, the device stays in your account.

## Remove the device from your account

### HTTP or local-only removal

1. Choose **Remove Tailscale** and confirm. The Console removes the local container and its saved sign-in.
2. Choose **Remove From Tailscale Account**. This opens the official [Machines page](https://login.tailscale.com/admin/machines) in a new tab. Search for the Tailscale IP shown in the Console. If the address was unavailable, verify the device in Tailscale before taking action. Server names can be similar.
3. Open the device menu, choose **Remove** and confirm in Tailscale. Return to the Console and choose **Done** to dismiss the instructions. The Console cannot verify manual removal.

HTTP users do not need an API token, a token file or a separate certificate. The IP stays visible on this panel until dismissed or a new installation is detected. Leaving the panel or refreshing the browser clears it.

### Automatic removal over HTTPS

1. Before removing the local installation, choose **Check Connection**. If the managed service is stopped, start it so the Console can read its identity. An installation without a verifiable identity can only be removed locally.
2. Select **Also remove this device from my Tailscale account**. Check the displayed IP. Removing this device ends access for friends who use it. They'll need a new invitation if you set it up again.
3. Enter a short-lived [Tailscale API access token](https://login.tailscale.com/admin/settings/keys) with [permission to remove devices](https://tailscale.com/docs/features/access-control/device-management/how-to/remove). A sign-in auth key won't work. An API token can grant access to other devices too. Keep it private. The Console uses it for this request only.
4. Choose **Remove From Server and Account**, then **Remove Both**. The Console verifies the current device ID and IP with Tailscale before deleting that device, then removes the local installation. Revoke the token after use.

An HTTPS Console can also use an existing private server token file. To set up this optional alternative, run the following in Bash as the Console host user from the project directory. Paste the token only at the hidden prompt.

```bash
(
  set -e
  umask 077
  mkdir -p runtime/private-network
  read -r -s -p 'Tailscale API access token: ' token
  printf '\n'
  set -C
  printf '%s\n' "$token" > runtime/private-network/tailscale-api-token
)
```

The file must be owned by the user running the Console, with mode 600. Choose **Check Connection** after creating it, then select the removal option. The Console never displays the file contents. Delete the file after use. The file is excluded from Git, Docker builds and Dune system backups.

If Tailscale refuses the request or the device changes, the Console keeps the local installation. If deletion times out, check [Machines](https://login.tailscale.com/admin/machines) before retrying. If the device is already gone, leave the option unchecked and remove locally. If you removed the local installation earlier, use Machines to remove the old entry yourself. The Console never searches for devices by hostname.

## Host requirements

The managed option needs a Linux Docker host with host networking, `/dev/net/tun`, the ability to grant `NET_ADMIN` to the Tailscale container and support for IPv4 and IPv6 nftables rules. It uses a pinned Tailscale image and starts with Docker. No Tailscale password or reusable auth key is required in the Console.

The managed tunnel filters inbound traffic to the configured game ports. Host firewall and Tailscale access rules still apply. If you change game ports, switch off the tunnel for gameplay and reinstall the managed connection to refresh its rules. External installations need their own firewall rules.
