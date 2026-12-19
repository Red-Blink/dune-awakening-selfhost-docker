// "Server Transfer System" guide shown above the Server Transfer Import.
// The long form lives in docs/console/server-transfer.md.

export function ServerTransferGuide() {
  return (
    <details className="action-section server-transfer-guide" open>
      <summary><strong>Server Transfer System — Guide</strong></summary>

      <h5>How it works</h5>
      <p>The CubeCoders AMP Dune: Awakening template runs Funcom's own server stack inside the AMP instance, including its own PostgreSQL game database. Both servers use the same database layout, so this console reads the AMP database directly and copies players and bases with the game's own transfer functions. The AMP database is never changed.</p>

      <h5>1. Prepare</h5>
      <ul>
        <li>Update both servers to the same game build. The analysis compares the database patch level and blocks the import when it differs.</li>
        <li>Ask the affected players to log out on both servers.</li>
        <li>Optional: create a backup in AMP (Backups → Take Backup) as an extra safety net.</li>
      </ul>

      <h5>2. Connect to the AMP database</h5>
      <ul>
        <li><strong>AMP on the same host (recommended):</strong> AMP's Dune database listens on <code>127.0.0.1:15532</code>, user <code>postgres</code>, database <code>dune</code>, without a password. The port is stored in the AMP instance at <code>duneawakening/server/state/ports.env</code> (<code>DUNE_PG_PORT</code>) and changes when AMP restarts the instance.</li>
        <li><strong>AMP on another server:</strong> choose "On another server (SSH tunnel)" and enter the SSH host, user and private key of the AMP server. The console opens the tunnel itself for each analysis and import, and reads the current database port from the AMP instance. AMP's database stays closed to the outside.</li>
        <li><strong>Offline copy:</strong> extract an AMP backup archive, start the folder <code>duneawakening/server/state/pg/data</code> with the same igw-postgres image on a free port, and enter that port here.</li>
      </ul>

      <h5>3. Analyze and decide</h5>
      <ul>
        <li>Players are matched by FLS ID. A player that already exists here is marked, and the source character is not created a second time.</li>
        <li>For an existing player, choose which items, skills, specializations and building sets are given to the existing character, and whether their bases are assigned to that character or imported without an owner.</li>
        <li>Bases that overlap a base on this server are flagged. The import moves them to the nearest free position; the height is kept.</li>
      </ul>

      <h5>4. Dry run, import, finish</h5>
      <ul>
        <li>Start a dry run first: it executes everything and then rolls it back.</li>
        <li>The real import creates a database safety backup first and runs in one transaction.</li>
        <li>Restart the map server (for example Survival) so it spawns bases placed in the world.</li>
        <li>Bases imported without an owner belong to the reserved Server identity. Assign them on the Bases page (Permissions or Base Backups).</li>
      </ul>
    </details>
  );
}
