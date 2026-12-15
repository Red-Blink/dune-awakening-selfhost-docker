import { useState } from "react";

// The grey "no picture" image the item thumbnails already fall back to.
export const GAME_PICTURE_FALLBACK = "/images/items/image-unavailable.png";

type GamePictureProps = {
  // Path of the picture, or null/undefined when the game has no texture for the row.
  src?: string | null;
  // White line-art symbols (Landsraad houses, specialization tracks) sit on a dark chip so
  // they stay visible on every theme.
  glyph?: boolean;
  // Landscape tile (Landsraad decrees): same height, wider box.
  wide?: boolean;
};

// A small game texture next to a row's name. The name is always printed beside it, so the
// picture is decorative (empty alt). A row without a picture, or a file that fails to load,
// shows the shared placeholder rather than a broken-image icon.
export function GamePicture({ src, glyph = false, wide = false }: GamePictureProps) {
  return <span className={`game-picture${glyph ? " glyph" : ""}${wide ? " wide" : ""}`}>
    <PictureImage key={src || GAME_PICTURE_FALLBACK} src={src || GAME_PICTURE_FALLBACK} />
  </span>;
}

function PictureImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return <img src={failed ? GAME_PICTURE_FALLBACK : src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}
