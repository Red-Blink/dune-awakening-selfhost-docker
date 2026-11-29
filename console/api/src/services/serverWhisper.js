import { ensureCarePackageServerPersona } from "../carePackage.js";
import { isValidHexFlsId, isValidWhisperIdentity, listReadyRabbitQueues, publishCarePackageWhisper } from "../rmq.js";
import { CARE_PACKAGE_SERVER_PERSONA } from "../systemPersonas.js";

// The in-game chat isn't ready until a while after login (see messageOfTheDay.js): a whisper sent
// earlier is accepted by RabbitMQ and never shown.
export const MIN_WHISPER_SESSION_AGE_MS = 30_000;
const MAX_WHISPER = 500;

// The fields a whisper needs, from a listAllPlayers row. null: this player can't be whispered.
export function whisperTarget(row = {}) {
  const flsId = String(row.fls_id || row.flsId || "").trim();
  const funcomId = String(row.funcom_id || row.funcomId || "").trim();
  const characterName = String(row.character_name || row.characterName || "").trim();
  if (!isValidHexFlsId(flsId) || !isValidWhisperIdentity(funcomId) || !characterName) return null;
  return { flsId, key: flsId.toUpperCase(), funcomId, characterName, queue: `${flsId}_queue` };
}

// Sends as the reserved Server persona. Resolves to "sent", or "deferred" when the player's chat
// queue isn't ready yet.
export function createServerWhisper({ config, getDb, publish = publishCarePackageWhisper, readyQueues = listReadyRabbitQueues, ensurePersona = ensureCarePackageServerPersona }) {
  return async function whisper(target, message) {
    if (config.mockMode) return "sent";
    if (!(await readyQueues(config)).has(target.queue)) return "deferred";
    const persona = await ensurePersona(getDb()) || CARE_PACKAGE_SERVER_PERSONA;
    await publish(config, {
      message: String(message).slice(0, MAX_WHISPER),
      senderFuncomId: persona.funcomId,
      senderHexFlsId: persona.hexFlsId,
      recipientFuncomId: target.funcomId,
      recipientCharacterName: target.characterName,
      recipientQueue: target.queue
    });
    return "sent";
  };
}
