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
- The player's backpack must have room for the item, by free slots and volume: the grant asks the same capacity decision as every other give. A full backpack is refused before anything is sent: the call fails with the reason ("Not enough free backpack slots for ..." or "Not enough backpack volume for ...") and no receipt is written, so the addon may retry the same `requestId` once there is room. The check is best effort (the game can change the backpack before delivery); a player the Console cannot resolve, or a backpack it cannot read, does not block the grant. Reward deliveries (`rewards.deliver`) and building-unlock rewards are not checked: they behave as before.
- The console mutation and addon bridge rate limits apply.
- Successful grants are audited with the addon ID and grant details.
- Successful request receipts are stored under `runtime/addons/grant-receipts` for retry protection; the 10,000 most recent are kept per addon.
- Addon Testing previews cannot call `admin.items.grant`.

This operation performs delivery only. Scheduling, eligibility, and reward queue state remain the addon's responsibility.

See [addon-provenance.md](../security/addon-provenance.md) for the addon
discovery and code-signing threat model this permission model assumes.
