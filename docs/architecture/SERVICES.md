# Services Reference

**Status:** Observed — verified against game build 2196818-0-shipping (December 2026). Re-verify after a game update.

A running deployment is a dozen-plus containers. Some are defined by this
repo; most are the closed-source Funcom server image under different command
lines. [`SYSTEM-OVERVIEW.md`](SYSTEM-OVERVIEW.md) covers the ones this repo
owns — the orchestrator, the console, the metrics stack, the public probe.
This document covers the rest: the closed-source services, what each is
responsible for, and the trust boundaries between them.

**Out of scope:** the game servers themselves (Survival sietches, Overmap,
Deep Desert, Polar Sink, the social hubs, story and dungeon instances) and how
they are spawned, despawned and autoscaled. Each runs as its own container,
`dune-server-<map>-<partition>` (lower-cased map name, e.g.
`dune-server-deepdesert-1-8`, `dune-server-sh-arrakeen-3`), except the two core
maps, `dune-server-survival-1` and `dune-server-overmap`. Those
are a moving population, not fixed infrastructure — see the autoscaler
material in [`SYSTEM-OVERVIEW.md` §1.5](SYSTEM-OVERVIEW.md#15-the-gameplay-containers-raw-docker-run-not-compose). This document is
about the services that are *always* there and hold the others up.

Related: [`DATABASE.md`](DATABASE.md) for the database every service shares,
[`WORLD-MODEL.md`](WORLD-MODEL.md) for the maps and partitions those game
servers host,
[`MULTI-SERVER-SINGLE-PUBLIC-IP.md`](../runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md)
for the authoritative host-port matrix (not repeated here).

---

## 1. Ours versus Funcom's

Two origins, and the distinction matters when something breaks — you can read
and change ours, but a closed-source service can only be configured and
observed.

| Container | Image origin | Documented in |
|---|---|---|
| `dune-orchestrator` | this repo | [SYSTEM-OVERVIEW.md §1.1](SYSTEM-OVERVIEW.md#11-the-orchestrator-container) |
| `dune-coriolis-coordinator` | this repo (orchestrator image) | [§4](#4-coriolis-coordinator-dune-coriolis-coordinator) below |
| `dune-autoscaler` | this repo (orchestrator image) | [SYSTEM-OVERVIEW.md §1.5](SYSTEM-OVERVIEW.md#15-the-gameplay-containers-raw-docker-run-not-compose) |
| `redblink-dune-docker-console` | this repo | [SYSTEM-OVERVIEW.md §1.2](SYSTEM-OVERVIEW.md#12-the-console-redblink-dune-docker-console) |
| `dune-public-probe` | this repo (opt-in) | [SYSTEM-OVERVIEW.md §1.4](SYSTEM-OVERVIEW.md#14-the-public-probe-opt-in) |
| `dune-prometheus`, `dune-node-exporter`, `dune-cadvisor`, `dune-postgres-exporter` | upstream images (opt-in) | [SYSTEM-OVERVIEW.md §1.3](SYSTEM-OVERVIEW.md#13-the-metrics-stack-opt-in) |
| `dune-tls-front`, `dune-realtime-agent`, `dune-docker-socket-proxy` | this repo / upstream image (opt-in) | [SYSTEM-OVERVIEW.md §1.4.1](SYSTEM-OVERVIEW.md#141-other-opt-in-compose-files) |
| `dune-private-tailscale` | upstream Tailscale image (opt-in, started by the console) | [private-network.md](../console/private-network.md) |
| `dune-postgres` | Funcom (`igw-postgres`) | [DATABASE.md](DATABASE.md) |
| `dune-rmq-game`, `dune-rmq-admin` | Funcom (`seabass-server-rabbitmq`) | [§2](#2-the-closed-source-services), [§3](#3-messaging-authorization-topology) |
| `dune-text-router` | Funcom (`seabass-server-text-router`) | [§2](#2-the-closed-source-services) |
| `dune-director` | Funcom (`seabass-server-bg-director`) | [§2](#2-the-closed-source-services) |
| `dune-server-gateway` | Funcom (`seabass-server-gateway`) | [§2](#2-the-closed-source-services) |
| game servers | Funcom (`seabass-server`) | out of scope |

The Funcom infrastructure services, Postgres included, run on the `dune-net`
bridge network and reach each other by container name (`dune-postgres:5432`,
`dune-rmq-game:5672`, `dune-rmq-admin:5672`, `dune-text-router:5059`). The game
servers, orchestrator, console, autoscaler, Coriolis
coordinator, TLS front (`dune-tls-front`) and realtime agent
(`dune-realtime-agent`) use host networking, so they reach the `dune-net`
services through the ports those publish on the host — Postgres on
`127.0.0.1:${POSTGRES_PORT}` (default 15432), the brokers on the ports in [§2](#rabbitmq-split-in-two-dune-rmq-game-dune-rmq-admin),
the Director on `127.0.0.1:${DIRECTOR_PORT}`. The metrics stack joins `dune-net`
and publishes only Prometheus, on host loopback; the Docker socket proxy
publishes only on host loopback
(`docker-compose.metrics.yml`, `docker-compose.socket-proxy.yml`); the public
probe uses host networking only with `docker-compose.public-probe-host.yml`.

Docker health checks exist only where this repo defines them: both brokers
(`rabbitmq-diagnostics -q ping`, every 30s), Postgres (`pg_isready`), the
orchestrator (`docker info`), the console (`node /app/src/healthcheck.js`), the
TLS front and the public probe. TextRouter, the Director, the Gateway, the game servers, the
autoscaler and the Coriolis coordinator have none, so `docker ps` shows them
`Up` even when wedged.

---

## 2. The closed-source services

### TextRouter (`dune-text-router`)

A .NET service on `dune-net`, listening on `:5059`, which is also published on
host loopback only (`127.0.0.1:${TEXT_ROUTER_PORT}`, default 5059). It is the **authorization
authority for the entire messaging layer** — see [§3](#3-messaging-authorization-topology). It also holds battlegroup
identity (region, language, display name) and its own database connection. It
is configured with the hostnames of both RabbitMQ brokers, and
`start-text-router.sh` waits (up to two minutes, then starts anyway) for the
game broker's TLS listener before launching it.

Because both message brokers delegate every authentication and authorization
decision to it, **TextRouter is a hard dependency for all messaging.** If it
is down or wedged, RabbitMQ rejects every login — game and admin alike — even
though the brokers themselves are healthy. A "RabbitMQ auth failing across the
board" symptom points here first, not at RabbitMQ.

### The Director (`dune-server-bg-director` → `dune-director`)

A .NET service on `dune-net`, with container port 11717 published only to host
loopback (`127.0.0.1:${DIRECTOR_PORT}`, default 11717). Its configuration is dominated
by backend-login settings — server login secrets, username secrets, a
login-password skew tolerance — so it is the battlegroup's login/session
coordination point. It also decides travel and admission: `start-director.sh`
generates its `director_config.ini` with each map's instancing mode, player
caps, party rules and queue-failure destination, and every game server is
started with `-battlegroup-director-url=127.0.0.1:${DIRECTOR_PORT}`. It holds
its own database connection and is passed the hostnames of both brokers.
Loopback-only: it is not reachable from outside the host.

### The Gateway (`dune-server-gateway`)

A Python service (`python -m service`) on `dune-net`. It holds a direct
Postgres connection and a Funcom live-services auth token, and is configured
with the game broker's *published* address (the server's public IP plus
`RMQ_GAME_PORT` and `RMQ_GAME_HTTP_PORT`) and a battlegroup authorization
preset. It is the edge between connecting clients and the battlegroup's
internal services. It publishes no ports and the image exposes none. It is the
last Funcom service to start — after the core maps ([§5](#5-startup-order)).

### RabbitMQ, split in two (`dune-rmq-game`, `dune-rmq-admin`)

There are two brokers on purpose, and the split is a security boundary, not
redundancy:

| | Listener | Exposure |
|---|---|---|
| `dune-rmq-game` | **TLS only** (`listeners.tcp = none`, `listeners.ssl.default = 5672`), self-signed cert | AMQPS on `${RMQ_GAME_PORT}` (default 31982) and management on `${RMQ_GAME_HTTP_PORT}` (default 31983), both on all interfaces; management also on `127.0.0.1:${RMQ_GAME_LOCAL_HTTP_PORT}` (default 15672) |
| `dune-rmq-admin` | plaintext AMQP **and** management HTTP | **loopback only**: AMQP on `127.0.0.1:${RMQ_ADMIN_PORT}` (default 32573), management on `127.0.0.1:${RMQ_ADMIN_HTTP_PORT}` (default 32574) |

Game traffic is encrypted and internet-facing; administrative traffic is
plaintext but never leaves the host. The two are not interchangeable: each
connection goes to one or the other deliberately. TextRouter, the Director and
every game server are given both — the game servers reach the game broker
through its published TLS port (on `127.0.0.1` by default) and the admin
broker through its loopback port.

The published game-broker management endpoint is expected and documented (see
[`MULTI-SERVER-SINGLE-PUBLIC-IP.md`](../runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md));
its HTTP API enforces authentication. By default `runtime/scripts/start-rabbitmq.sh`
publishes `${RMQ_GAME_HTTP_PORT}:15672/tcp` publicly alongside the loopback
shortcut `127.0.0.1:${RMQ_GAME_LOCAL_HTTP_PORT}:15672/tcp`; operators who want
to restrict the external `RMQ_GAME_HTTP_PORT` binding to a specific host
interface IP can opt in explicitly by setting `RMQ_GAME_HTTP_BIND_IP` in `.env`.

Both broker configs are generated by `runtime/scripts/start-rabbitmq.sh`.

#### Why the admin broker publishes its management API

`RMQ_ADMIN_HTTP_PORT` (default 32574) maps the admin broker's 15672 onto
loopback. It exists so the state publishers can reach the management API
directly, through `runtime/scripts/lib/rabbitmq.sh`, instead of running
`docker exec dune-rmq-admin rabbitmqadmin`.

This is not a new privilege: `rabbitmqadmin` is itself only an HTTP client for
that same API, authenticating as the same battlegroup administrator against the
same TextRouter-backed auth backend (§3). What changes is the number of
processes. `publish-sietch-overrides.sh` polls its filter queue every
`FORWARD_POLL_SECONDS` whether or not anything is waiting, and both publishers
publish once per payload; every one of those execs left a `conmon` pair resident
for the engine's exit delay. It is the same trade `lib/postgres.sh` makes for
queries, for the same reason, and the seam keeps the exec as its fallback so a
host whose broker predates the port mapping still works. Only `publish` and
`get` are translated — the route-setup verbs run rarely enough that an exec
costs nothing, and they stay on it.

The listener is bound to 127.0.0.1, so the admin broker's exposure is unchanged.

#### Why the game broker publishes one too

`RMQ_GAME_LOCAL_HTTP_PORT` (default 15672) is the loopback mirror of the game
broker's management endpoint, and predates this: it exists so host-side callers
have an address that does not move when `RMQ_GAME_HTTP_PORT` is remapped.
`lib/rabbitmq.sh` polls it for one question — which game servers are connected
and running — through `dune_rmq_game_connections`.

That question used to be `docker exec dune-rmq-game rabbitmqctl list_connections
user state`, asked from three places: `ready.sh` on every 30-second ready sweep
(retrying once), `status.sh` per run, and `publish-sietch-overrides.sh` every
`SNAPSHOT_REFRESH_SECONDS` (default 10). Together they were the largest standing
source of container execs on an otherwise idle farm.

Unlike the `rabbitmqadmin` verbs above, this one needs credentials — `rabbitmqctl`
authenticates with the Erlang cookie, the HTTP API does not — and finding them
must not itself cost an exec, or the trade is a wash.

The distinction that matters is between `docker exec`, which spawns a conmon
pair, and `docker logs`, which reads the engine's log and starts no process in
the container. Only the first is what this seam exists to remove. The lookup
tries `runtime/text-router/director-current.log` first, then falls through to
`docker logs dune-director`, reading line by line and stopping at the first
match — the announcement is the nineteenth line the director writes, so it
stops after about a kilobyte. The result is cached per process.

The file is tried first because it is free, but it usually misses: it is a
`tail -n 4000` of a log inside `dune-text-router`, and the credentials are
announced once at director startup, so they scroll out of the window within
minutes. A first version of this seam read only that file, on the theory that
any engine call was too expensive, and the result was a seam that declined
every time on a live host while the callers went on execing exactly as before.

Anything that goes wrong — no `curl`, no published port, no credentials in
either source, a non-2xx answer — returns `RMQ_HTTP_UNSUPPORTED` and the caller
runs the `rabbitmqctl` it always ran. A 401 is included in that, because
credentials rotate and there is nothing fresher to re-read, while the
cookie-authenticated exec still works.

---

## 3. Messaging authorization topology

The single most load-bearing fact about the services: **neither broker
authenticates against its own user database.** Each config sets exactly one
auth backend — a 5-second cache in front of an HTTP backend pointed at
TextRouter — with no `internal` fallback. Every decision (user, vhost,
resource, topic) is TextRouter's.

```mermaid
flowchart TD
    client["Game client / server"] -->|"AMQPS RMQ_GAME_PORT<br/>(default 31982 → 5672)"| rmqg["dune-rmq-game<br/>(TLS, published)"]
    gs["Game servers"] -->|"AMQP, loopback"| rmqa["dune-rmq-admin<br/>(plaintext)"]
    admin["Admin-side producers"] -->|"AMQP, loopback"| rmqa
    admin -->|"management HTTP, loopback<br/>(publish / get)"| rmqa

    rmqg -.->|"auth_http<br/>user / vhost / resource / topic"| tr["dune-text-router :5059"]
    rmqa -.->|"auth_http<br/>user / vhost / resource / topic"| tr
    tr --> db[("Postgres<br/>dune")]

    subgraph loopback ["host loopback only"]
        rmqa
        tr
    end

    style rmqg fill:#4a7,stroke:#2a5,color:#fff
    style rmqa fill:#47a,stroke:#25a,color:#fff
    style tr fill:#a74,stroke:#852,color:#fff
    style db fill:#555,stroke:#333,color:#fff
```

Two consequences fall out of this design:

- **The image's default `guest` user is inert.** It still appears in
  `rabbitmqctl list_users`, but because the internal database is never a
  configured backend, `guest` cannot authenticate — a login attempt is
  "Denied by the backing HTTP service." Its presence is cosmetic, not a
  standing credential.
- **There is no static broker username/password in this repo.** The scripts
  pass neither `RABBITMQ_DEFAULT_USER` nor `RABBITMQ_DEFAULT_PASS`; the
  credentials services actually use are minted and validated at TextRouter
  against the database.

---

## 4. Coriolis coordinator (`dune-coriolis-coordinator`)

Ours, built from the orchestrator image (`dune-orchestrator:dev`, host
networking, Docker socket mounted). It scans the Docker logs of the Survival_1
server containers for the signal
`LogCoriolis: Display: Coriolis Restart Farm` (polling every 2s by default)
and, on seeing it, drives the Deep Desert reset: it runs
`coriolis-data-cleanup.sh` and then `restart-game-farm.sh`, holding a lock file so
two resets cannot overlap. It is the bridge between an in-game reset event and
the host-side restart it requires. `DUNE_CORIOLIS_COORDINATOR_ENABLED=0`
disables it.

The game-farm restart replaces the Director, the Gateway and every game server
but keeps Postgres, both brokers, TextRouter, the console and the orchestrator
running (`start-all.sh` with `DUNE_START_KEEP_INFRA=1`).

---

## 5. Startup order

`runtime/scripts/start-all.sh` is the source of truth, and the real sequence
is longer than a simple dependency chain — about thirty timed steps, not the
handful the dependency order implies. In order, grouped:

1. Postgres
2. schema update (`update-db.sh`)
3. map-catalog refresh, world-partition reconciliation, dual Deep Desert
   repair (when configured)
4. spice-field overrides, public-IP sync, network-advertisement reconciliation
5. sietch-state sync, stale-world-server recycling, stopping non-core world
   servers
6. RabbitMQ (both brokers)
7. TextRouter
8. Director
9. the core world servers (Survival_1, Overmap) — out of scope here
10. post-core reconciliation: spice-field reapply and reconciler, Survival
    sietch reconcile, chat-exchange repair, network-address recheck, the sietch
    override and Deep Desert warm-up publishers
11. Gateway
12. local public-IP loopback optimization, one-shot state publishes
13. autoscaler, then Coriolis coordinator
14. deferred dimension reconcile (scheduled in the background)

With `DUNE_START_KEEP_INFRA=1` (the game-farm restart, [§4](#4-coriolis-coordinator-dune-coriolis-coordinator)) steps 1, 2,
6 and 7 are skipped and the running Postgres, brokers and TextRouter are kept;
the start refuses to continue if any of them is not running.

The ordering constraint that matters: **RabbitMQ starts before TextRouter,
but neither can authenticate a client until TextRouter is up** ([§3](#3-messaging-authorization-topology)), and the
Director starts after both brokers because it connects to them. The Gateway
starts only after the core maps.

`runtime/scripts/stop-all.sh` tears the stack down; each service also has its
own `start-*.sh`.

---

## 6. Failure-to-symptom map

| Symptom | Look first at |
|---|---|
| RabbitMQ auth failing for everything, brokers otherwise healthy | TextRouter down/wedged ([§3](#3-messaging-authorization-topology)) |
| Clients cannot connect but internal services are fine | Gateway, or the game broker's TLS/published port |
| Login/session problems specific to a battlegroup | Director |
| A Deep Desert reset event fires in-game but the host never restarts | Coriolis coordinator ([§4](#4-coriolis-coordinator-dune-coriolis-coordinator)) |
| A published game-broker management port is unreachable | host firewall / port mapping — see [MULTI-SERVER-SINGLE-PUBLIC-IP.md](../runtime/MULTI-SERVER-SINGLE-PUBLIC-IP.md) |
| A player sits in an endless login queue after logging out inside Deep Desert | [Deep Desert login queue](#deep-desert-login-queue) below |

### Deep Desert login queue

Deep Desert servers are on-demand and despawn when idle. A player who logged out inside a Deep Desert
dimension and logs back in after that dimension's server despawned is refused by the Director and
queued for a partition that has no server. The Director logs, once per login attempt,
`Player <FLS id> requested WorldPartition {...}. Teleport not allowed, returning to WorldPartition { PartitionId = N, ServerId = , Map = DeepDesert_1, ...`,
and `Failed to process travel queue for partition N` about once a second.

The autoscaler starts that partition itself: it reads the refusal, checks that partition `N` has no live
server and no container, and runs `spawn-server.sh N`. Look in the autoscaler log for
`SPAWN login-resume map=<map> partition=N`, then `DONE login-resume map=<map> partition=N rc=0 elapsed=<n>s` (the script finished; it also
exits 0 when a spawn for that partition was already in progress) or `ERROR failed to spawn <map> partition=N for login resume rc=<code> elapsed=<n>s`.
The same recovery runs for Polar Sink (`PolarCap_1`).
`SKIP login-resume map=<map> reason=map-disabled` means that map is disabled;
`reason=container-present-unbound` means no spawn is running, yet a container for the partition exists and is not
bound to it (a spawn that did not finish binding), which needs an operator (`docker logs dune-server-deepdesert-1-N`, then `dune despawn N` and `dune spawn N`).

What the player does: the spawn takes about a minute. If the loading screen times out first, wait a minute and log in
again. The server then exists and the Director routes the login normally. If it never starts, `dune spawn N` starts the
partition by hand. A refusal that was not seen within 150 seconds (the autoscaler's log follower was down, for example)
is recovered by the player's next login attempt. Each Deep Desert partition runs with a 16 GB memory limit and reservation by default (`default_memory_for_map` in
`runtime/scripts/runtime-env.sh`, overridable per partition, per map or globally with `dune memory`), and the host-memory
check (`runtime/scripts/host-memory-safety.sh`) requires that much free, plus its reserve, before starting one. Actual
use is usually well below the limit.
