// The Discord messages of webhooks (webhookNotifier.js): "Components V2" cards
// with an accent color and pictures of the maps. Plain (not application-owned)
// webhooks may send these non-interactive components and link buttons, but only
// with ?with_components=true.
import { friendlyMapName, MAP_CATEGORY_LABELS, mapCategory } from "./mapCatalog.js";
import { formatDuration, restartTrigger } from "./restartHistory.js";
import { RESTART_PHASES } from "./restartProgress.js";
import { digestEntry } from "./webhookDigest.js";

export const COLORS = { ok: 0x2e9d5b, fail: 0xd64545, update: 0xe0a526, info: 0x4f7fd9, mapUp: 0x3aa6a0, mapDown: 0x8a8f98 };
// Discord loads all pictures from the public repository, so files that a
// released version refers to must stay at their path.
const REPOSITORY_FILES = "https://raw.githubusercontent.com/Red-Blink/dune-awakening-selfhost-docker/main/";
export const DISCORD_LOGO_URL = `${REPOSITORY_FILES}console/web/public/dune-docker-logo.png`;
const IS_COMPONENTS_V2 = 1 << 15;

// Pictures in assets/webhooks/maps. Several maps at the same kind of site share one.
export const MAP_PICTURES = Object.freeze({
  survival_1: "hagga-basin", overmap: "overland", deepdesert_1: "deep-desert", polarcap_1: "polar-sink",
  sh_arrakeen: "arrakeen", sh_harkovillage: "harko-village",
  cb_dungeon_thefacility: "facility", facilitydungeon: "facility", cb_dungeon_thepit: "quarry",
  cb_dungeon_hephaestus: "hephaestus", cb_dungeon_oldcarthag: "carthag",
  cb_ecolab_bronze_green_024: "testing-station", cb_ecolab_bronze_green_089: "testing-station",
  cb_ecolab_bronze_green_136: "testing-station", cb_ecolab_bronze_green_152: "testing-station",
  cb_ecolab_bronze_green_195: "testing-station",
  cb_halloween_event_shipwreck_01: "shipwreck", cb_overland_m_01: "shipwreck", cb_overland_s_04: "cavern",
  cb_overland_s_06: "canyon", cb_overland_s_07: "carthag", cb_overland_s_08: "canyon",
  cb_story_banditfortress01: "outpost", cb_story_destroyedzanovar: "zanovar", cb_story_orbitalmonitor: "orbital",
  cb_arrakis_story_paranoid_prayerroom: "interior", cb_arrakis_story_glutton_diningroom: "interior",
  cb_arrakis_generic_sietch_room: "sietch", story_artofkanly: "harko-village", story_heighlinerdungeon: "orbital",
  cb_story_hephaestus: "hephaestus", cb_story_waterfatmanor: "interior", cb_story_ecolab_carthag: "carthag",
  story_procesverbal: "interior", dlc_story_lostharvest_ecolaba: "ecolab", dlc_story_lostharvest_ecolabb: "ecolab",
  dlc_story_lostharvest_forgottenlab: "ecolab", story_faction_outpost_atre: "outpost", story_faction_outpost_hark: "outpost",
  sietchtabr: "sietch", standalone_story_sietchtabr: "sietch"
});

function mapPicture(map) {
  const key = String(map || "").trim().toLowerCase();
  return Object.hasOwn(MAP_PICTURES, key) ? `${REPOSITORY_FILES}assets/webhooks/maps/${MAP_PICTURES[key]}.webp` : DISCORD_LOGO_URL;
}

// Values from the journals (map names, reasons) are shown as text, never as
// Discord formatting. Cut before escaping, so an escape is never cut in half.
function plain(value, max = 160) {
  return String(value ?? "").slice(0, max).replace(/[\\*_`~|>[\]<#]/g, "\\$&");
}

// Discord shows it in each reader's own language and time zone, e.g. "2 minutes ago".
function when(timestamp) {
  const seconds = Math.floor(Date.parse(timestamp) / 1000);
  return Number.isFinite(seconds) ? `<t:${seconds}:R>` : "";
}

const text = (content) => ({ type: 10, content });
const small = (...parts) => `-# ${parts.filter(Boolean).join(" · ")}`;
const line = () => ({ type: 14, divider: true, spacing: 1 });
const banner = (scene) => ({ type: 12, items: [{ media: { url: `${REPOSITORY_FILES}assets/webhooks/scenes/${scene}.webp` } }] });
// Up to three lines of text beside a small picture.
const section = (url, ...lines) => ({ type: 9, components: lines.map(text), accessory: { type: 11, media: { url } } });
const card = (color, ...components) => ({ color, components });

function restartCard({ data, failed, timestamp }) {
  const title = `## ${plain(data.target)} ${failed ? "restart failed" : "restarted"}`;
  const lines = [`${failed ? "⚠️" : "✅"} **${plain(data.reason)}** · ${formatDuration(data.durationSeconds)}`, small(plain(restartTrigger(data.source)), when(timestamp))];
  if (data.scope === "battlegroup" && !failed) return card(COLORS.ok, banner("dusk"), text(title), ...lines.map(text));
  return card(failed ? COLORS.fail : COLORS.ok, section(mapPicture(data.map), title, ...lines));
}

const partition = (id) => id ? `Partition ${plain(id, 30)}` : "";
const mapType = (map) => MAP_CATEGORY_LABELS[mapCategory(map)];
const mapName = (map) => plain(friendlyMapName(map), 100);

function mapFailedCard({ data, timestamp }) {
  return card(COLORS.fail,
    section(mapPicture(data.map), `## ${mapName(data.map)}`, "⚠️ **Map failed to start**", small(plain(data.source, 80), partition(data.partitionId), when(timestamp))),
    ...(data.reason ? [line(), text(plain(data.reason))] : []));
}

function updateCard({ title, message, data }) {
  // Backticks are stripped so the values cannot break out of the code span.
  const code = (value) => `\`${String(value || "Unknown").replace(/`/g, "").slice(0, 60)}\``;
  return card(COLORS.update, banner("activity"), text(`## ${title}`), text(`### ${code(data.installed)} ➜ ${code(data.latest)}`), text(message),
    ...(data.releaseUrl ? [{ type: 1, components: [{ type: 2, style: 5, label: "View release", url: data.releaseUrl }] }] : []));
}

function dailyReportCard({ data }, footer) {
  const plural = (count, noun) => `**${count}** ${noun}${count === 1 ? "" : "s"}`;
  return card(data.failures ? COLORS.fail : COLORS.mapUp, banner("server"), text("## Daily report"),
    text([`${plural(data.mapsStarted, "map")} started`, plural(data.restarts, "restart"), plural(data.failures, "failure")].join(" · ")),
    ...(data.topMaps.length ? [line(), text(`**Most started maps**\n${data.topMaps.map(({ name, count }, index) => `${index + 1}. ${plain(name, 100)} · ${count}×`).join("\n")}`)] : []),
    text(small("Last 24 hours", plain(footer))));
}

function testCard({ title, message, timestamp }, footer) {
  return card(COLORS.info, section(DISCORD_LOGO_URL, `## 🔔 ${title}`, message, small(plain(footer), when(timestamp))));
}

export function eventCard(event, footer) {
  if (event.type === "serverRestart") return restartCard(event);
  if (event.type === "mapStarted" || event.type === "mapStopped") {
    return event.failed ? mapFailedCard(event) : mapsCard([digestEntry(event.data)], event.timestamp);
  }
  if (event.type === "dailyReport") return dailyReportCard(event, footer);
  if (event.type === "test") return testCard(event, footer);
  return updateCard(event);
}

// ---- Maps: one message for several maps, edited as they start and stop ----

const shared = (values) => new Set(values).size === 1 ? plain(values[0], 80) : "";

export function mapsCard(maps, updatedAt) {
  const running = maps.filter((entry) => !entry.stoppedAt);
  const color = running.length ? COLORS.mapUp : COLORS.mapDown;
  if (maps.length === 1) {
    const [entry] = maps;
    const state = entry.stoppedAt ? ["⚪ **Map stopped**", plain(entry.reason, 80)] : ["🟢 **Map started**", mapType(entry.map)];
    return card(color, section(mapPicture(entry.map), `### ${mapName(entry.map)}`, state.filter(Boolean).join(" · "),
      small(plain(entry.source, 80), partition(entry.partitionId), when(entry.stoppedAt || entry.startedAt))));
  }
  // Group only for display. A stop still belongs to one specific partition.
  const groups = new Map();
  for (const entry of maps) {
    const key = entry.map.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  if (groups.size < maps.length) {
    const title = !running.length ? `${maps.length} map instances stopped`
      : running.length === maps.length ? `${maps.length} map instances started`
      : `${running.length} of ${maps.length} map instances running`;
    return card(color, text(`## ${running.length ? "🟢" : "⚪"} ${title}`),
      text(small(shared(maps.map((entry) => entry.source)), `Updated ${when(updatedAt)}`)), line(),
      ...Array.from(groups.values(), (entries) => {
        const { map } = entries[0];
        const states = entries.map((entry) => {
          const status = entry.stoppedAt ? ["Stopped", plain(entry.reason, 80)] : ["Started"];
          const detail = [partition(entry.partitionId), ...status, when(entry.stoppedAt || entry.startedAt)].filter(Boolean).join(" · ");
          return `${entry.stoppedAt ? "⚪" : "🟢"} ${detail}`;
        });
        return section(mapPicture(map), `**${mapName(map)}**`, states.join("\n"), small(mapType(map)));
      }));
  }
  if (!running.length) {
    return card(color, text(`### ⚪ ${maps.length} maps stopped`), text(maps.map((entry) => mapName(entry.map)).join(" · ")),
      text(small(shared(maps.map((entry) => entry.reason)), when(updatedAt))));
  }
  const title = running.length === maps.length ? `${maps.length} maps started` : `${running.length} of ${maps.length} maps running`;
  return card(color, text(`## 🟢 ${title}`), text(small(shared(maps.map((entry) => entry.source)), `Updated ${when(updatedAt)}`)), line(),
    ...maps.map((entry) => section(mapPicture(entry.map), `**${mapName(entry.map)}**`,
      entry.stoppedAt ? ["⚪ Stopped", plain(entry.reason, 80), when(entry.stoppedAt)].filter(Boolean).join(" · ") : `🟢 Started ${when(entry.startedAt)}`,
      small(mapType(entry.map), partition(entry.partitionId)))));
}

// ---- A battlegroup restart: one message, edited from phase to phase ----

const PHASE_TEXTS = {
  stopping: ["Stopping servers", "Servers stopped"],
  services: ["Starting database and services", "Database and services started"],
  maps: ["Starting maps", "Maps started"],
  finishing: ["Starting gateway and autoscaler", "Gateway and autoscaler started"]
};

// `result` is "" while the restart runs, then "Succeeded", "Failed" or
// "Unknown" (it ended without a journal entry).
const RESTART_STATES = {
  "": { title: "Restarting battlegroup", color: COLORS.update, icon: "⏳" },
  Succeeded: { title: "Battlegroup restarted", color: COLORS.ok, icon: "✅" },
  Failed: { title: "Battlegroup restart failed", color: COLORS.fail, icon: "❌" },
  Unknown: { title: "Battlegroup restart did not report a result", color: COLORS.mapDown, icon: "❔" }
};

export function restartProgressCard({ phase, reason, result = "", durationSeconds, updatedAt }) {
  const { title, color, icon } = RESTART_STATES[result];
  const done = result === "Succeeded" ? RESTART_PHASES.length : RESTART_PHASES.indexOf(phase);
  const width = 4;
  return card(color, text(`## ${title}`),
    text(`\`${"█".repeat(done * width)}${"░".repeat((RESTART_PHASES.length - done) * width)}\` ${Math.round(done / RESTART_PHASES.length * 100)} %`),
    text(RESTART_PHASES.map((id, index) => index < done ? `✅ ${PHASE_TEXTS[id][1]}` : index === done ? `${icon} **${PHASE_TEXTS[id][0]}**` : `▫️ ${PHASE_TEXTS[id][0]}`).join("\n")),
    text(small(plain(reason), durationSeconds === undefined ? "" : `Took ${formatDuration(durationSeconds)}`, `${result ? "" : "Updated "}${when(updatedAt)}`)));
}

// The request body for a card. IS_COMPONENTS_V2 replaces content/embeds
// entirely, so everything is a component.
export function discordMessage({ color, components }, mentionRoleId = "") {
  // A role mention lives in its own line above the card; only that role may
  // be pinged, never @everyone from a map name or reason.
  const mention = mentionRoleId ? [text(`<@&${mentionRoleId}>`)] : [];
  return {
    username: "Dune Docker",
    avatar_url: DISCORD_LOGO_URL,
    flags: IS_COMPONENTS_V2,
    allowed_mentions: mentionRoleId ? { parse: [], roles: [mentionRoleId] } : { parse: [] },
    components: [...mention, { type: 17, accent_color: color, components }]
  };
}
