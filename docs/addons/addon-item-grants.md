# Permissioned Addon Item Grants

**Status:** Current | **Last Updated:** December 2026

UI addons can request the `admin:grant-items` permission to deliver an item through the trusted Dune admin implementation. The permission does not provide shell, Docker socket, repository, or environment-file access.

The addon manifest must declare the permission:

```json
{
  "permissions": ["admin:grant-items"]
}
```

After the administrator approves the permission and enables the addon, send this bridge request:

```js
const result = await bridge("admin.items.grant", {
  requestId: "reward:12345",
  playerId: "PLAYER_FLS_ID",
  itemId: "WaterBottle_1",
  quantity: 2,
  quality: 0
});
```

`requestId` is required and must uniquely identify the reward delivery. Retrying the same request with identical grant details returns success with `duplicate: true` without granting the item again. Reusing it with different details is rejected.

Limits and validation:

- One player per request; wildcard grants are rejected.
- Quantity must be an integer from 1 through 1000.
- Quality must be an integer from 0 through 5.
- Player IDs, item IDs, and request IDs use strict character allowlists.
- `itemId` is a catalog item ID, not a display name. Item names the game renamed (`runtime/data/item-renames.json`) do not affect it; that list only explains Care Package items saved by name.
- If the backpack lacks slots or volume, the Console rejects the item before sending a command. It records no receipt, so you can retry the same `requestId` after the player frees space. This check uses the most recent stored inventory and cannot guarantee live delivery. If the player cannot be resolved or the backpack cannot be read, the command proceeds as before. Reward deliveries (`rewards.deliver`) and building unlocks are unchanged.
- The console mutation and addon bridge rate limits apply.
- Successful grants are audited with the addon ID and grant details.
- Successful request receipts are stored under `runtime/addons/grant-receipts` for retry protection; the 10,000 most recent are kept per addon.
- Addon Testing previews cannot call `admin.items.grant`.

This operation performs delivery only. Scheduling, eligibility, and reward queue state remain the addon's responsibility.

See [addon-provenance.md](../security/addon-provenance.md) for the addon
discovery and code-signing threat model this permission model assumes.
