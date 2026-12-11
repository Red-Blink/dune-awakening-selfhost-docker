// Fictional, public fixtures for Experimental Features -> GM Ingame Console.
// gmConsoleCatalog.json is the console's real command catalog (no server data),
// regenerated from the API module with:
//   node -e 'import("./console/api/src/gmRelayCatalog.js").then(m=>require("fs").writeFileSync("console/web/preview/data/gmConsoleCatalog.json",JSON.stringify(m.publicCatalog(m.getRelayCatalog(process.cwd())))))'
import gmConsoleCatalog from './gmConsoleCatalog.json';

// Short stand-in for runtime/gm-console/CLIENT-SETUP-EN.md (the test server
// does not allow ?raw imports from outside console/web).
const clientSetup = '# GM Ingame Console \u2014 Client Setup (Windows)\n\n1. Download & unzip the client package.\n2. Copy dwmapi.dll and the ue4ss folder next to DuneSandbox-Win64-Shipping.exe.\n3. Launch the game with -nobattleye and join the server.\n4. Press F8 to open the GM interface.\n';

const ASTER = '5A1E9C37B04D2F18';
const KESTREL = '7B3D91A0E4C2F856';
const minutesAgo = (minutes: number) => Date.now() - minutes * 60000;

export function gmConsoleData(url: URL): unknown {
  const path = url.pathname;
  if (path === '/api/gm-console/status') return { ok: true, installed: true, preloadConfigured: true, liveLoaded: 'loaded', active: true, buildId: 'auto:2168446', whitelistCount: 2, vaultPresent: true };
  if (path === '/api/gm-console/whitelist') return { ok: true, entries: [
    { fls: ASTER, found: true, name: 'Aster Vale', online: 'Online' },
    { fls: KESTREL, found: true, name: 'Kestrel', online: 'Offline' },
  ] };
  if (path === '/api/gm-console/client-status') return { ok: true, staged: true, fileCount: 26, bytes: 23371606, zipReady: true, zipBytes: 9695921 };
  if (path === '/api/gm-console/client-setup') return { ok: true, markdown: clientSetup };
  if (path === '/api/gm-console/player-lookup') return { ok: true, fls: (url.searchParams.get('fls') || '').toUpperCase(), found: true, name: 'Aster Vale', online: 'Online', whitelisted: true };
  if (path === '/api/gm-console/relay/catalog') return { ok: true, categories: gmConsoleCatalog };
  if (path === '/api/gm-console/relay/recent') return {
    ok: true,
    clients: [{ fls: ASTER, name: 'Aster Vale', via: 'fls', at: Date.now(), secondsAgo: 2 }],
    entries: [
      { id: 'a1b2c3d4e5f6', target: ASTER, key: 'demigod', label: 'Demigod', kind: 'switch', action: 'on', createdAt: minutesAgo(1), expiresAt: minutesAgo(-4), expired: false, deliveries: [{ fls: ASTER, status: 'executed', at: minutesAgo(1), message: 'sent via ServerExecRPC' }] },
      { id: 'b2c3d4e5f6a1', target: ASTER, key: 'time_of_day', label: 'Set Time of Day (Hour: 18)', kind: 'action', action: 'on', createdAt: minutesAgo(3), expiresAt: minutesAgo(-2), expired: false, deliveries: [{ fls: ASTER, status: 'executed', at: minutesAgo(3), message: 'sent via ServerExecRPC' }] },
      { id: 'c3d4e5f6a1b2', target: KESTREL, key: 'fill_water', label: 'Fill Water', kind: 'action', action: 'on', createdAt: minutesAgo(9), expiresAt: minutesAgo(4), expired: true, deliveries: [] },
    ],
  };
  return undefined;
}
