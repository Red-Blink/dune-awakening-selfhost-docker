import pg from "pg";
import { databaseRestoreMaintenanceActive, discoverDbConfig, poolLimits } from "../db.js";
import { observeActivityTransfers } from "./serverActivity.js";

// The native import increments transfer_count before loading the rest of the
// character. Listen on the low-volume import state table at the Complete step.
// PostgreSQL delivers NOTIFY only on commit. Keep profile queries and all
// writes to Console tables outside the game's transaction.
async function installWakeup(db) {
  return db.transaction(async (tx) => {
    await tx.query("set local lock_timeout = '150ms'");
    const { rows: [source] } = await tx.query(`
      select c.oid, exists (
        select from pg_trigger where tgrelid=c.oid and tgname='console_transfer_wakeup'
          and not tgisinternal and tgenabled in ('O','A')
      ) as installed
      from pg_class c join pg_attribute a on a.attrelid=c.oid
      where c.oid=to_regclass('dune.character_transfer_imports') and c.relkind in ('r','p')
        and a.attname='transfer_state' and not a.attisdropped`);
    if (!source || source.installed) return Boolean(source);
    await tx.query(`
      create or replace function dune.console_transfer_wakeup() returns trigger
      language plpgsql set search_path = pg_catalog as $body$
      begin
        if new.transfer_state::text = 'Complete' then
          perform pg_notify('dune_console_transfer', '');
        end if;
        return new;
      exception when others then
        return new;
      end
      $body$;
      create trigger console_transfer_wakeup after insert or update
        on dune.character_transfer_imports for each row
        execute function dune.console_transfer_wakeup()`);
    return true;
  });
}

// One dedicated connection for LISTEN, never a pooled connection with leaked
// session state. Polling also covers missed signals, restricted roles, restarts
// and schema upgrades. No caller-supplied notification payload is consumed.
export function startArrivalMonitor(getDb, {
  repoRoot, connection = () => discoverDbConfig(process.env, repoRoot),
  pollMs = 5000, onError = () => {}
} = {}) {
  let client, owner, stopped = false, listening = false, nextInstall = 0;
  let scanning = false, again = false, connecting = false, nextWarning = 0;
  const paused = () => stopped || databaseRestoreMaintenanceActive(repoRoot);

  async function scan() {
    if (paused()) return;
    if (scanning) { again = true; return; }
    scanning = true;
    try {
      do {
        again = false;
        await observeActivityTransfers(getDb());
      } while (again && !paused());
    } catch (error) {
      if (Date.now() >= nextWarning) {
        nextWarning = Date.now() + 60_000;
        onError(error);
      }
    } finally {
      scanning = false;
    }
  }

  function disconnect(socket) {
    if (socket === client) {
      client = null;
      listening = false;
    }
    return socket?.end().catch(() => {});
  }

  async function reconcile() {
    if (client && (paused() || owner !== getDb())) await disconnect(client);
    if (paused() || connecting) return;
    connecting = true;
    try {
      const db = getDb();
      if (Date.now() >= nextInstall) {
        nextInstall = Date.now() + 60_000;
        listening = await installWakeup(db);
      }
      if (!listening || client || paused()) return;
      owner = db;
      const socket = new pg.Client({ ...connection(), ...poolLimits(), application_name: "console-transfer-wakeup" });
      client = socket;
      socket.on("error", () => { void disconnect(socket); });
      socket.once("end", () => {
        if (socket === client) client = null;
        nextInstall = 0;
      });
      socket.on("notification", () => { void scan(); });
      await socket.connect();
      await socket.query("listen dune_console_transfer");
      await scan();
    } catch {
      // Installation is optional. For example, an external DB may only grant
      // SELECT on game tables. Continue observing independently of the hook.
      await disconnect(client);
      nextInstall = Date.now() + 60_000;
    } finally {
      connecting = false;
    }
  }

  async function tick() {
    await scan();
    await reconcile();
  }
  const timer = setInterval(tick, pollMs);
  timer.unref?.();
  const ready = tick();
  return { ready, async stop() {
    stopped = true;
    clearInterval(timer);
    await disconnect(client);
  } };
}
