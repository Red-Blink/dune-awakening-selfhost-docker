import { useEffect, useRef, useState } from "react";
import { voiceBlocksApi, voiceBlockUntil, type VoiceBlock } from "../../api/voiceRelay";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";

const REFRESH_MS = 30_000;

type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;

// Everyone who may not speak over the relay. Blocks are made from a player's Admin tab; here they
// can also be removed for a character that was renamed or deleted.
export function VoiceBlocks({ confirmAction, onCount }: { confirmAction: ConfirmAction; onCount?: (count: number) => void }) {
  const [blocks, setBlocks] = useState<VoiceBlock[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const mounted = useRef(false);

  async function load() {
    try {
      const next = await voiceBlocksApi.list();
      if (!mounted.current) return;
      setBlocks(next.blocks);
      setError("");
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => { void load(); }, REFRESH_MS);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => { if (blocks) onCount?.(blocks.length); }, [blocks, onCount]);

  async function remove(block: VoiceBlock) {
    const name = block.characterName || block.flsId;
    if (!await confirmAction(`Let ${name} speak over the voice relay again?`, { title: "Remove Voice Block", confirmLabel: "Remove" })) return;
    setBusy(block.flsId);
    setResult(null);
    try {
      const done = await voiceBlocksApi.removeByAccount(block.flsId);
      if (!mounted.current) return;
      setResult(done.enforced
        ? { key: "blocks", tone: "success", text: "Voice block removed." }
        : { key: "blocks", tone: "danger", text: "The block was removed, but the relay's rules could not be updated." });
      await load();
    } catch (err) {
      if (mounted.current) setResult({ key: "blocks", tone: "danger", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (mounted.current) setBusy("");
    }
  }

  return <section className="voice-relay-blocks" aria-label="Voice Blocks">
    {error && <p className="attention-text" role="alert">Could not load the voice blocks: {error}</p>}
    {blocks === null && !error && <p className="muted">Loading...</p>}
    {blocks?.length === 0 && <p className="muted">Nobody is blocked. Block a player from their Admin tab.</p>}
    {!!blocks?.length && <ul>
      {blocks.map((block) => <li key={block.flsId}>
        <div>
          <strong data-no-translate>{block.characterName || block.flsId}</strong>
          <span className="muted">{voiceBlockUntil(block)}{block.by ? ` (${block.by})` : ""}</span>
          {block.reason ? <span className="voice-relay-block-reason" data-no-translate>{block.reason}</span> : <span className="muted">No reason given</span>}
        </div>
        <button type="button" disabled={Boolean(busy)} aria-label={`Remove the voice block on ${block.characterName || block.flsId}`} onClick={() => { void remove(block); }}>
          {busy === block.flsId ? "Removing..." : "Remove"}
        </button>
      </li>)}
    </ul>}
    {result && <div role={result.tone === "danger" ? "alert" : "status"}><InlineActionResult result={result} resultKey="blocks" /></div>}
  </section>;
}
