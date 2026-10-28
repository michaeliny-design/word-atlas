import { createContext, useContext, useEffect, useState } from "react";
import type { Atlas, Entry } from "./types";

export const AtlasContext = createContext<Atlas | null>(null);

export function useAtlas() {
  const a = useContext(AtlasContext);
  if (!a) throw new Error("Atlas not loaded");
  return a;
}

/** Full entry for an id; returns the cached copy synchronously when available. */
export function useEntry(id: string | null | undefined) {
  const atlas = useAtlas();
  const [entry, setEntry] = useState<Entry | undefined>(() => (id ? atlas.peek(id) : undefined));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    const hit = atlas.peek(id);
    setEntry(hit);
    setError(null);
    if (hit) return;
    let live = true;
    atlas.entry(id).then(
      (e) => live && setEntry(e),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [atlas, id]);
  return { entry: entry?.id === id ? entry : undefined, error };
}

// 预热过的缩略图不再重复拉取；失败时移出集合允许后续重试
const warmed = new Set<string>();
function warmThumb(src: string | null) {
  if (!src || warmed.has(src)) return;
  warmed.add(src);
  fetch(src).catch(() => warmed.delete(src));
}

/** Warm the chunks for a list of ids (e.g. a learning session). */
export function prefetch(atlas: Atlas, ids: string[]) {
  return Promise.all(
    ids.map((id) =>
      atlas
        .entry(id)
        .then((e) => {
          // 会话队列的缩略图提前进 SW 缓存，避免慢速网络下滑到每张图现场等 2 秒
          warmThumb(atlas.img(e, "thumb"));
          return e;
        })
        .catch(() => null),
    ),
  );
}
