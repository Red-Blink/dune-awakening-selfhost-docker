import { useState } from "react";

// A decorative game skill or school picture (pass alt="": the name is always the text beside it) on a dark chip (the game's icons are white glyphs on transparency). The chip has a fixed size so the
// layout does not move while the picture loads; it renders nothing when there is no picture or the file fails to load, which leaves
// the plain text card or heading.
export function SkillPicture({ src, alt, size = "skill" }: { src: string | null; alt: string; size?: "skill" | "school" }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return null;
  const pixels = size === "school" ? 32 : 40;
  return (
    <span className={`playerAdmin_skillPicture playerAdmin_skillPicture--${size}`}>
      <img src={src} alt={alt} width={pixels} height={pixels} loading="lazy" decoding="async" onError={() => setFailed(src)} />
    </span>
  );
}
