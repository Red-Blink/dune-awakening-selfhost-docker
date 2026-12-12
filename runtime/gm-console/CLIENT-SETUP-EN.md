# GM Ingame Console — Client Setup (Windows)

This is the mod package that opens the in-game **GM Interface** on your own PC.
It does **not** change your game files permanently and can be removed at any time.
You only need it if the server admin has added your **FLS ID** to the server's
allow-list — without that, pressing the menu key does nothing.

> You download this because an admin asked you to test or help game-master a
> **self-hosted** Dune: Awakening server. It has no effect on official servers.

---

## 1. Download & unzip

1. The server admin picks your name in the GM Ingame Console tab and clicks
   **Download Client Files**. You get a ZIP made for your account only.
2. Unzip it into a new, empty folder first (so you can see what is inside):
   `dwmapi.dll` and a `ue4ss\` folder.

## 2. Find your game's Win64 folder

Open the folder that contains **`DuneSandbox-Win64-Shipping.exe`**:

- Default: `…\Steam\steamapps\common\DuneAwakening\DuneSandbox\Binaries\Win64\`
- Or in Steam: right-click *Dune: Awakening* → **Manage → Browse local files**,
  then open `DuneSandbox\Binaries\Win64\`.

## 3. Copy the files in

Copy **the contents** of the ZIP (both `dwmapi.dll` **and** the `ue4ss\` folder)
directly into that `Win64\` folder, next to `DuneSandbox-Win64-Shipping.exe`:

```
…\DuneAwakening\DuneSandbox\Binaries\Win64\
├── DuneSandbox-Win64-Shipping.exe   (already there)
├── dwmapi.dll                        ← from the ZIP
└── ue4ss\                            ← from the ZIP
```

> Copy the **contents** of the ZIP, not the ZIP's wrapper folder.

## 4. Launch without BattlEye

In Steam: right-click *Dune: Awakening* → **Properties → Launch Options** and add:

```
-nobattleye
```

(or pick the official **"Play without BattlEye"** option). The mod loader cannot
start while BattlEye is active.

## 5. In the game

1. Join the self-hosted server as normal.
2. Press the GM menu key (your admin will tell you which — typically **F8**).
   The server checks your FLS ID against its allow-list.
   - **Allowed** → the GM Interface opens.
   - **Not allowed** → nothing happens; ask the admin to add your FLS ID.
3. Press **Esc** to close the interface and return to normal play.

## Commands from the server console

The package includes a small helper (`DuneGmRelay.dll` + `gm-relay.ini`) that lets
the server admin switch GM effects on or off for you from the Dune Docker Console.
It only talks to the console of the server you downloaded the package from and
only runs commands for your own account. The package is bound to your account:
do not pass it on. If you play on several servers, use the package from the
server you are currently on.

## How to find your own FLS ID

Open `%LOCALAPPDATA%\DuneSandbox\Saved\Logs\DuneSandbox.log` and search for `sh-`.
Example: `sh-a1b2c3d4e5f60718-…` → your FLS ID is `A1B2C3D4E5F60718` (upper-case).
Send that 16-character ID to the server admin.

## Remove it later

Delete `dwmapi.dll` and the `ue4ss\` folder from `Win64\`, or add
`--disable-ue4ss` to the Steam launch options to switch it off temporarily.
No original game files are modified.

## Safety

- Only use this on a server you were invited to test on. The server decides who
  may use GM features; the client package alone grants nothing.
- BattlEye must be off, so do not use this on official/anti-cheat servers.
