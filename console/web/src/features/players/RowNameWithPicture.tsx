import { useState } from "react";
import { ITEM_PICTURE_PLACEHOLDER } from "./researchRowPictures";

// The picture of a row's item, next to the row's name. The box has a fixed size, so the table does not shift while the picture
// loads; the picture loads lazily. A row without a picture, or whose picture fails to load, shows the console's placeholder (as the
// item lists do). The name is written next to the picture, so the picture is decoration for a screen reader.
function RowPicture({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const shown = !src || failed ? ITEM_PICTURE_PLACEHOLDER : src;
  return (
    <img
      className="playerAdmin_rowPic"
      src={shown}
      alt=""
      width={40}
      height={40}
      loading="lazy"
      decoding="async"
      data-row-picture={shown === ITEM_PICTURE_PLACEHOLDER ? "placeholder" : "game"}
      onError={() => { if (shown !== ITEM_PICTURE_PLACEHOLDER) setFailed(true); }}
    />
  );
}

export function RowNameWithPicture({ src, name }: { src: string; name: string }) {
  return (
    <span className="playerAdmin_rowName">
      <RowPicture key={src} src={src} />
      <span className="playerAdmin_rowNameText">{name}</span>
    </span>
  );
}
