import { useState } from "react";
import type { Poem } from "./types";

/** The poem's plate, in the same field-guide style as the word illustrations.
 *  Poems are illustrated one by one; poems without a plate simply show none. */
export function PoemArt({ poem }: { poem: Poem }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return (
    <figure className="poem-art">
      <img src={`/poetry/img/${poem.id}.webp`} alt="" loading="eager" decoding="async" draggable={false} onError={() => setOk(false)} />
    </figure>
  );
}
