// First-run setup with sample data. Opened with ?setup in the address, nothing is installed.
import type { Check, Task } from '../../src/api/setup';
export const setupPreview = typeof location !== 'undefined' && new URLSearchParams(location.search).has('setup');
const seconds: Record<string, number> = { init: 24, updateInstallAssets: 10, backupSystemRestore: 5, start: 5 };
const started = new Map<string, { operation: string; at: number }>();
const check = (name: string, status: Check['status'], message: string): Check => ({ name, status, message });
const checks: Check[] = [
  check('Operating system', 'info', 'linux 6.8.0'), check('Architecture', 'pass', 'x64'), check('CPU features', 'pass', 'AVX2 available'),
  check('RAM', 'pass', '64 GiB total, 51 GiB free'), check('Disk space', 'pass', '412 GiB free'), check('Docker CLI', 'pass', 'Docker 29.1'),
  check('Docker Compose', 'pass', 'v5.0'), check('Docker socket', 'pass', 'Reachable'), check('Docker daemon', 'pass', 'Running'),
  check('Runtime directory', 'pass', 'Available'), check('docker-compose.yml', 'pass', 'Available'), check('dune command', 'pass', 'Available'),
  check('.env', 'info', 'Created during setup'), check('Funcom token', 'info', 'Created during setup'), check('Generated runtime files', 'info', 'Created during setup'),
  check('Backup directory', 'pass', 'Available'), check('Port 15432', 'pass', 'Free'), check('Port 31982', 'warn', 'In use by another process'), check('Port 7777', 'pass', 'Free')
];
const lines: Record<string, string[]> = {
  init: ['Preparing local settings', 'Downloading server assets', 'Loading images 1/4', 'Loading images 2/4', 'Loading images 3/4', 'Loading images 4/4', 'Updating the database', 'Starting Postgres', 'Starting RabbitMQ', 'Starting the Director', 'Starting Survival_1', 'Services are starting'],
  updateInstallAssets: ['Downloading server assets', 'Loading images 1/4', 'Loading images 4/4'], backupSystemRestore: ['Checking the archive', 'Archive is readable'], start: ['Starting services']
};
function task(id: string): Task {
  const { operation, at } = started.get(id) || { operation: 'init', at: 0 };
  const share = Math.min(1, (Date.now() - at) / 1000 / (seconds[operation] || 5)), shown = lines[operation] || lines.start, count = Math.max(1, Math.ceil(share * shown.length)), done = share === 1;
  return {
    id, type: 'setup', operation, status: done ? 'succeeded' : 'running', currentStep: done ? 'Complete' : shown[count - 1], progressMessage: done ? 'Sample run finished.' : shown[count - 1],
    logLines: shown.slice(0, count).map((line) => ({ timestamp: new Date(at).toISOString(), stream: 'stdout', line })), warnings: [], startedAt: new Date(at).toISOString(), finishedAt: done ? new Date().toISOString() : null, errorMessage: null
  };
}
function begin(operation: string) { const id = `setup-${operation}-${started.size}`; started.set(id, { operation, at: Date.now() }); return { task: task(id) }; }

export function setupResponse(path: string, method: string): unknown {
  if (!setupPreview) return undefined;
  if (method === 'POST') {
    if (path === '/api/setup/preflight') return { checks, summary: {} };
    if (path === '/api/setup/init') return begin('init');
    if (path === '/api/updates/install-assets') return begin('updateInstallAssets');
    if (/^\/api\/backups\/system\/.+\/restore$/.test(path)) return begin('backupSystemRestore');
    if (path === '/api/server/start') return begin('start');
    return { ok: true };
  }
  if (path === '/api/setup/state') return { files: { complete: [...started.values()].some(({ operation, at }) => operation === 'init' && Date.now() - at > seconds.init * 1000) }, config: {}, serverConfig: {} };
  if (path === '/api/setup/tasks') return { tasks: [] };
  if (path.startsWith('/api/setup/tasks/')) return { task: task(path.split('/').pop() || '') };
  if (path === '/api/setup/community-stats') return { available: true, total: 214, counted: 214, online: 171, playersOnline: 486, regions: { Europe: 96, 'North America': 71, Asia: 28, Oceania: 19 }, directoryUrl: 'https://dunedocker.app/#servers',
    featured: [{ name: 'Dawnspire Community', region: 'Europe', playersOnline: 21, capacity: 60 }, { name: 'Eastern Shield Wall', region: 'North America', playersOnline: 17, capacity: 60 }, { name: 'Deep Desert Traders', region: 'Asia', playersOnline: 12, capacity: 40 }, { name: 'Sandwardens', region: 'Oceania', playersOnline: 9, capacity: 40 }] };
  return undefined;
}

/** Answers the archive upload of the restore path without sending the file. */
export class SetupUpload extends EventTarget {
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null; ontimeout: (() => void) | null = null;
  status = 0; responseText = ''; withCredentials = false;
  open() {} setRequestHeader() {} abort() {}
  send() {
    let loaded = 0;
    const timer = window.setInterval(() => {
      loaded += 20; this.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 });
      if (loaded < 100) return;
      window.clearInterval(timer); this.status = 200; this.responseText = JSON.stringify({ backup: 'dune-system-sample.tar.gz.enc' }); this.onload?.();
    }, 150);
  }
}
