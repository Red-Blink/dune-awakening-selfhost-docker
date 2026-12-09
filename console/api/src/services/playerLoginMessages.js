import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonAtomic } from "../jsonStore.js";
import { formatChatBodyMessage, listReadyRabbitQueues, publishCarePackageWhisper } from "../rmq.js";
import { CHAT_SESSION_CONTINUATION_GRACE_MS, isChatSessionMature, normalizeChatPlayer, onlineChatPlayers, parseChatSessionTime } from "./playerChatSession.js";

const MAX_PENDING = 100;
const MAX_RECENT = 50;
const INTERRUPTED = "The Console restarted during delivery. Check with the player before queuing the message again.";

export function createPlayerLoginMessages(config, {
  resolveRecipients,
  loadOnlinePlayers,
  resolveSender,
  listReadyQueues = listReadyRabbitQueues,
  publish = publishCarePackageWhisper
}) {
  const file = resolve(config.generatedDir || resolve(config.repoRoot, "runtime/generated"), "player-login-messages.json");
  const transportConfig = { ...config, commandTimeoutMs: Math.min(config.commandTimeoutMs || 30_000, 30_000) };
  let running = false;

  function read() {
    try {
      const state = JSON.parse(readFileSync(file, "utf8"));
      if (state.version !== 1 || !Array.isArray(state.messages)) throw new Error("Player login message storage has an unsupported format.");
      return state.messages;
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  function save(messages) {
    const pending = messages.filter(isOpen);
    const recent = messages.filter((entry) => !isOpen(entry))
      .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).slice(-MAX_RECENT);
    writeJsonAtomic(file, { version: 1, messages: [...pending, ...recent] });
  }

  return {
    list: () => read().sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.createdAt.localeCompare(a.createdAt)).map(publicMessage),

    async queue({ playerIds, message } = {}, now = new Date()) {
      if (!Array.isArray(playerIds) || !playerIds.length || playerIds.length > MAX_PENDING) {
        throw messageError("Select between 1 and 100 players.", 400);
      }
      const actorIds = [...new Set(playerIds.map((id) => typeof id === "string" || (typeof id === "number" && Number.isSafeInteger(id)) ? String(id).trim() : ""))];
      if (actorIds.some((id) => !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n)) {
        throw messageError("Select valid players before queuing a message.", 400);
      }
      let text;
      try { text = formatChatBodyMessage(typeof message === "string" ? message : ""); }
      catch { throw messageError("Enter a message of 1 to 500 printable characters.", 400); }
      if (!text) throw messageError("Enter a message of 1 to 500 printable characters.", 400);

      const rows = new Map((await resolveRecipients(actorIds)).map((row) => [String(row.actor_id), row]));
      const recipients = new Map();
      for (const actorId of actorIds) {
        const row = rows.get(actorId);
        if (!row) throw messageError("A selected player could not be found. Search again.", 404);
        const player = normalizeChatPlayer(row);
        if (!player.flsId || !player.funcomId || !player.characterName) throw messageError("A selected player's game chat identity is unavailable.", 409);
        recipients.set(player.flsId.toLowerCase(), {
          recipientName: player.characterName,
          waitingForLogout: String(row.actual_online_status || row.online_status || "").toLowerCase() !== "offline"
        });
      }
      const messages = read();
      const open = messages.filter(isOpen);
      const added = [];
      const queued = [];
      for (const [recipientId, recipient] of recipients) {
        const duplicate = open.find((entry) => entry.recipientId === recipientId && entry.message === text);
        if (duplicate) {
          queued.push(duplicate);
          continue;
        }
        const entry = {
          id: randomUUID(), recipientId, ...recipient, message: text, status: "pending",
          createdAt: now.toISOString(), offlineSince: null
        };
        added.push(entry);
        queued.push(entry);
      }
      if (open.length + added.length > MAX_PENDING) throw messageError("There is not enough room in the player message queue.", 409);
      if (added.length) save([...messages, ...added]);
      return queued.map(publicMessage);
    },

    cancel(id, now = new Date()) {
      const messages = read();
      const entry = messages.find((row) => row.id === id);
      if (!entry) throw messageError("The queued message could not be found.", 404);
      if (entry.status !== "pending") throw messageError("Only a pending message can be cancelled.", 409);
      finish(entry, "cancelled", now);
      save(messages);
      return publicMessage(entry);
    },

    async tick(now = new Date()) {
      if (running) return;
      running = true;
      try {
        let messages = read();
        // A previous process may have published before it recorded the outcome.
        // Expose the interrupted attempt and avoid publishing it a second time.
        const interrupted = messages.filter((entry) => entry.status === "sending");
        for (const entry of interrupted) finish(entry, "failed", now, INTERRUPTED);
        if (interrupted.length) save(messages);
        if (!messages.some((entry) => entry.status === "pending")) return;

        const onlineRows = await loadOnlinePlayers();
        if (!Array.isArray(onlineRows)) return;
        const online = new Map(onlineChatPlayers(onlineRows).filter((player) => player.flsId).map((player) => [player.flsId.toLowerCase(), player]));
        // The queue can change during any await. Read the latest version before
        // recording presence or claiming a message for delivery.
        messages = read();
        const eligible = [];
        let changed = false;
        for (const entry of messages) {
          if (entry.status !== "pending") continue;
          const player = online.get(entry.recipientId);
          if (entry.waitingForLogout) {
            const loginAt = parseChatSessionTime(player?.sessionKey);
            const offlineSince = Date.parse(entry.offlineSince);
            if (player && loginAt && loginAt.getTime() - offlineSince >= CHAT_SESSION_CONTINUATION_GRACE_MS) {
              entry.waitingForLogout = false;
              entry.offlineSince = null;
              changed = true;
            } else {
              const nextOfflineSince = player ? null : entry.offlineSince || now.toISOString();
              if (entry.offlineSince !== nextOfflineSince) {
                entry.offlineSince = nextOfflineSince;
                changed = true;
              }
              continue;
            }
          }
          const loginAt = parseChatSessionTime(player?.sessionKey);
          if (player && loginAt && loginAt.getTime() >= Date.parse(entry.createdAt) && isChatSessionMature(player, now)) eligible.push({ id: entry.id, player });
        }
        if (changed) save(messages);
        if (!eligible.length) return;
        const queues = config.mockMode ? new Set(eligible.map(({ player }) => player.queue)) : await listReadyQueues(transportConfig);
        const ready = eligible.filter(({ player }) => queues.has(player.queue));
        if (!ready.length) return;
        const sender = config.mockMode ? null : await resolveSender();

        for (const { id, player } of ready.slice(0, 10)) {
          messages = read();
          const entry = messages.find((row) => row.id === id && row.status === "pending");
          if (!entry) continue;
          entry.status = "sending";
          save(messages);

          let sent = false;
          try {
            if (!config.mockMode) {
              await publish(transportConfig, {
                message: entry.message,
                senderFuncomId: sender.funcomId,
                senderHexFlsId: sender.hexFlsId,
                senderDisplayName: sender.displayName,
                recipientFuncomId: player.funcomId,
                recipientCharacterName: player.characterName,
                recipientQueue: player.queue
              });
            }
            sent = true;
          } catch {
            // Transport output can include the private message and routing IDs.
          }
          messages = read();
          const claimed = messages.find((row) => row.id === id && row.status === "sending");
          if (!claimed) continue;
          claimed.recipientName = player.characterName;
          finish(claimed, sent ? "sent" : "failed", now, sent ? "" : "The game chat service did not confirm the send.");
          save(messages);
        }
      } finally {
        running = false;
      }
    }
  };
}

function isOpen(entry) {
  return entry.status === "pending" || entry.status === "sending";
}

function finish(entry, status, now, error = "") {
  entry.status = status;
  entry.finishedAt = now.toISOString();
  entry.error = error;
  entry.message = "";
  delete entry.recipientId;
  delete entry.waitingForLogout;
  delete entry.offlineSince;
}

function publicMessage({ id, recipientName, message, status, createdAt, finishedAt, error }) {
  return { id, recipientName, message, status, createdAt, finishedAt, error };
}

function messageError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}
