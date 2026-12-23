// Players' replies to the voice setup tip: "voice off" stops it, "voice on" brings it back.
//
// The broker copies a whisper here only if it is addressed to the server's own persona: the topic
// binding's key is that persona's Funcom ID, and a whisper's routing key is its recipient's. Never
// bind "#": that would also receive whispers between players. Nothing but the two phrases is kept.
import { randomUUID } from "node:crypto";
import { requestRmqGameHttp } from "../rmq.js";
import { CARE_PACKAGE_SERVER_PERSONA } from "../systemPersonas.js";

export const REPLY_ROUTING_KEY = CARE_PACKAGE_SERVER_PERSONA.funcomId;
const MAX_BODY = 16384;
const READY_FOR_MS = 30_000;

// { flsId, optOut } for one of the phrases, else null. The sender is the broker-checked user ID,
// not a name inside the message.
export function parseVoiceReply(message) {
  try {
    if (message?.properties?.type !== "text_chat" || message.routing_key !== REPLY_ROUTING_KEY || message.payload_bytes > MAX_BODY) return null;
    const flsId = String(message.properties.user_id || "").toUpperCase();
    if (!/^[A-F0-9]{15,64}$/.test(flsId)) return null;
    const raw = message.payload_encoding === "base64" ? Buffer.from(message.payload, "base64").toString("utf8") : message.payload;
    if (typeof raw !== "string" || Buffer.byteLength(raw) > MAX_BODY) return null;
    const outer = JSON.parse(raw);
    const content = outer.content ?? outer.Content;
    const inner = outer.Type === "TextChat" && typeof content === "string" ? JSON.parse(content) : null;
    if (inner?.m_ChannelType !== "Whispers") return null;
    const match = /^["'“”]?voice\s+(off|on)["'“”.!]*$/i.exec(String(inner.m_Message?.m_UnlocalizedMessage ?? "").trim());
    return match ? { flsId, optOut: match[1].toLowerCase() === "off" } : null;
  } catch {
    return null;
  }
}

export function createVoiceReplies(config, { request = (method, path, body) => requestRmqGameHttp(config, method, path, body), now = () => Date.now() } = {}) {
  const queue = `dune-console-voice-${randomUUID()}`;
  const queuePath = `/api/queues/%2F/${queue}`;
  let bound = false;
  let lastOk = 0;
  let pending = null;

  async function poll() {
    try {
      if (!bound) {
        await request("PUT", queuePath, { durable: false, auto_delete: false, arguments: {
          "x-expires": 60000, "x-message-ttl": 60000, "x-max-length": 500, "x-max-length-bytes": 1024 * 1024, "x-overflow": "drop-head"
        } });
        await request("POST", `/api/bindings/%2F/e/chat.intercept/q/${queue}`, { routing_key: REPLY_ROUTING_KEY, arguments: {} });
        bound = true;
      }
      const messages = await request("POST", `${queuePath}/get`, { count: 50, ackmode: "ack_requeue_false", encoding: "base64", truncate: MAX_BODY });
      if (!Array.isArray(messages)) throw new Error("unexpected answer");
      lastOk = now();
      // The last word counts, so one answer per player however often they wrote.
      const replies = new Map();
      for (const message of messages.slice(0, 50)) {
        const reply = parseVoiceReply(message);
        if (reply) replies.set(reply.flsId, reply.optOut);
      }
      return replies;
    } catch {
      bound = false;
      return new Map();
    }
  }

  return {
    // Replies are being read right now, so a tip may promise that answering stops it.
    ready: () => bound && now() - lastOk <= READY_FOR_MS,
    poll() {
      if (!pending) pending = poll().finally(() => { pending = null; });
      return pending;
    },
    async close() {
      if (!bound) return;
      bound = false;
      try { await request("DELETE", queuePath); } catch { /* it expires by itself */ }
    }
  };
}
