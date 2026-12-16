// Fictional, public fixtures for Experimental Features -> GM Ingame Console.

// Short stand-in for runtime/gm-console/CLIENT-SETUP-EN.md (the test server
// does not allow ?raw imports from outside console/web).
const clientSetup = '# GM Ingame Console \u2014 Client Setup (Windows)\n\n1. Download & unzip the client package.\n2. Copy dwmapi.dll and the ue4ss folder next to DuneSandbox-Win64-Shipping.exe.\n3. Launch the game with -nobattleye and join the server.\n4. Press F8 to open the GM interface.\n';

const ASTER = '5A1E9C37B04D2F18';
const KESTREL = '7B3D91A0E4C2F856';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

export function gmConsoleData(url: URL): unknown {
  const path = url.pathname;
  if (path === '/api/gm-console/status') return { ok: true, installed: true, preloadConfigured: true, liveLoaded: 'loaded', active: true, buildId: '5084bf6342d8', whitelistCount: 2, vaultPresent: true, hookHealth: { overall: 'OK', checkedAt: new Date().toISOString(), maps: [{ map: 'survival-1', state: 'OK', buildId: '5084bf6342d8', reason: 'all vtable slots and helpers found', nextStep: null }] } };
  if (path === '/api/gm-console/whitelist') return { ok: true, entries: [
    { fls: ASTER, found: true, name: 'Aster Vale', online: 'Online' },
    { fls: KESTREL, found: true, name: 'Kestrel', online: 'Offline' },
  ] };
  if (path === '/api/gm-console/client-status') return { ok: true, staged: true, fileCount: 26, bytes: 23371606 };
  if (path === '/api/gm-console/client-setup') return { ok: true, markdown: clientSetup };
  if (path === '/api/gm-console/player-lookup') return { ok: true, fls: (url.searchParams.get('fls') || '').toUpperCase(), found: true, name: 'Aster Vale', online: 'Online', whitelisted: true };
  if (path === '/api/gm-console/activity') return {
    ok: true, installed: true, collectedAt: minutesAgo(0), error: null,
    players: [
      { fls: ASTER, map: 'survival-1', grantedAt: minutesAgo(12), elevated: true, lastCommandAt: minutesAgo(1), live: { checkedAt: minutesAgo(1), cheats: [3] }, lastSet: ['demigod', 'fly'] },
    ],
    events: [
      { type: 'exec', at: minutesAgo(1), map: 'survival-1', fls: ASTER, allowed: true, priv: 255, cheats: [3], command: 'Fly' },
      { type: 'exec', at: minutesAgo(3), map: 'survival-1', fls: ASTER, allowed: true, priv: 255, cheats: [3], command: 'Demigod 1' },
      { type: 'granted', at: minutesAgo(12), map: 'survival-1', fls: ASTER, priv: 255 },
      { type: 'denied', at: minutesAgo(40), map: 'survival-1', fls: KESTREL },
    ],
  };
  return undefined;
}
