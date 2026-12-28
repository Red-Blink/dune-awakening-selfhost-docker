import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceReplies, parseVoiceReply, REPLY_ROUTING_KEY } from "../src/services/voiceReplies.js";

const A = "254A06043E9F0B16";

function whisper(text, over = {}) {
  const inner = { m_ChannelType: over.channel ?? "Whispers", m_FuncomIdFrom: over.from ?? "Vixen#1234", m_Message: { m_UnlocalizedMessage: text } };
  const payload = Buffer.from(JSON.stringify({ Content: JSON.stringify(inner), Type: over.outerType ?? "TextChat" })).toString("base64");
  return { routing_key: over.key ?? REPLY_ROUTING_KEY, payload, payload_encoding: "base64", payload_bytes: payload.length,
    properties: { type: over.type ?? "text_chat", user_id: over.user ?? A.toLowerCase() }, ...over.message };
}

test("only the two phrases count", () => {
  for (const text of ["voice off", "Voice Off", "  VOICE   OFF  ", "voice off.", "\"voice off\"", "“voice off”", "voice off!"]) {
    assert.deepEqual(parseVoiceReply(whisper(text)), { flsId: A, optOut: true }, text);
  }
  assert.deepEqual(parseVoiceReply(whisper("voice on")), { flsId: A, optOut: false });
  for (const text of ["", "voice", "off", "voiceoff", "please voice off", "voice off now", "stop", "voice on off", null, 5, { x: 1 }]) {
    assert.equal(parseVoiceReply(whisper(text)), null, String(text));
  }
});

test("the sender is the broker's user ID, and everything else about the message must fit", () => {
  assert.equal(parseVoiceReply(whisper("voice off", { from: "SomeoneElse#1" })).flsId, A);
  for (const over of [{ user: "" }, { user: "Vixen#1234" }, { user: "../x" }, { key: "Other#1234" }, { key: "#" }, { channel: "Map" }, { type: "other" }, { outerType: "Voice" },
    { message: { payload_bytes: 20000 } }, { message: { payload: "!!" } }, { message: { properties: undefined } }]) {
    assert.equal(parseVoiceReply(whisper("voice off", over)), null, JSON.stringify(over));
  }
  assert.equal(parseVoiceReply(null), null);
});

function rig(messages = []) {
  const r = { calls: [], messages, fail: false, at: 1_000_000 };
  r.replies = createVoiceReplies({}, { now: () => r.at, request: async (method, path, body) => {
    r.calls.push([method, path.replace(/dune-console-voice-[0-9a-f-]+/, "Q"), body]);
    if (r.fail) throw new Error("down");
    if (path.endsWith("/get")) return r.messages.splice(0, 50);
    return {};
  } });
  return r;
}

test("the queue is bound to the server persona's key only, and is private and short-lived", async () => {
  const r = rig();
  await r.replies.poll();
  const bindings = r.calls.filter(([, path]) => path.includes("/bindings/"));
  assert.deepEqual(bindings, [["POST", "/api/bindings/%2F/e/chat.intercept/q/Q", { routing_key: "Server#4242", arguments: {} }]]);
  const queue = r.calls.find(([method]) => method === "PUT")[2];
  assert.equal(queue.durable, false);
  assert.equal(queue.arguments["x-expires"], 60000);
  assert.ok(queue.arguments["x-max-length"] && queue.arguments["x-max-length-bytes"]);
  await r.replies.poll();
  assert.equal(r.calls.filter(([, path]) => path.includes("/bindings/")).length, 1, "bound once");
});

test("a player's last word counts, and other text is dropped", async () => {
  const r = rig([whisper("voice off"), whisper("hello"), whisper("voice on"), whisper("voice off", { user: "ABCDEF1234567890" })]);
  assert.deepEqual([...await r.replies.poll()], [[A, false], ["ABCDEF1234567890", true]]);
  assert.deepEqual([...await r.replies.poll()], []);
});

test("ready only while answers are really being read; it recovers and rebinds", async () => {
  const r = rig();
  assert.equal(r.replies.ready(), false);
  await r.replies.poll();
  assert.equal(r.replies.ready(), true);
  r.at += 31_000;
  assert.equal(r.replies.ready(), false);
  await r.replies.poll();
  assert.equal(r.replies.ready(), true);
  r.fail = true;
  assert.deepEqual([...await r.replies.poll()], []);
  assert.equal(r.replies.ready(), false);
  r.fail = false;
  await r.replies.poll();
  assert.equal(r.calls.filter(([, path]) => path.includes("/bindings/")).length, 2);
  await r.replies.close();
  assert.equal(r.replies.ready(), false);
  assert.equal(r.calls.at(-1)[0], "DELETE");
  const before = r.calls.length;
  await r.replies.close();
  assert.equal(r.calls.length, before);
});
