/* Word Atlas offline cache:
 * - Navigate: Network-First (only navigate falls back to the app shell)
 * - Atlas dataset JSON: Stale-While-Revalidate
 * - Poetry JSON: Network-First with a cached JSON fallback
 * - Static assets & media: Cache-First
 * - Same-origin audio Range requests: cached full response -> 206 Partial Content
 */
const VERSION = "atlas-v7";
const PREFIX = "atlas-";
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;
const MEDIA = `${VERSION}-media`;
const MAX_MEDIA = 1500;
const TRIM_INTERVAL = 40;
let mediaWrites = 0;
/** Files fetched during install so the very first offline reload works. */
const PRECACHE = ["index.html", "manifest.webmanifest", "atlas/index.json"];

/**
 * On the very first visit the page's JS/CSS are loaded before this worker takes
 * control, so they would never reach the cache. Read the shell HTML here and
 * precache everything it references (plus the fonts its CSS pulls in).
 */
async function precacheShell(cache) {
  const root = new URL("", self.registration.scope);
  const urls = new Set([root.href, ...PRECACHE.map((p) => new URL(p, root).href)]);
  try {
    const res = await fetch(root, { cache: "reload" });
    if (res.ok) {
      const copy = res.clone();
      await cache.put(root.href, res);
      const html = await copy.text();
      for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
        try {
          const u = new URL(m[1], root);
          if (u.origin === location.origin) urls.add(u.href);
        } catch {
          /* ignore malformed attribute values */
        }
      }
    }
  } catch {
    /* offline install: the runtime handler fills this in later */
  }
  await Promise.all(
    [...urls].map(async (href) => {
      try {
        const res = await fetch(href, { cache: "reload" });
        if (!res.ok) return;
        const copy = res.clone();
        await cache.put(href, res);
        if (!href.endsWith(".css")) return;
        // Cache the webfonts the stylesheet references, so offline text keeps its type.
        const css = await copy.text();
        await Promise.all(
          [...css.matchAll(/url\(([^)]+)\)/g)].map(async (m) => {
            try {
              const u = new URL(m[1].replace(/["']/g, ""), href);
              if (u.origin !== location.origin) return;
              const font = await fetch(u.href, { cache: "reload" });
              if (font.ok) await cache.put(u.href, font);
            } catch {
              /* optional */
            }
          }),
        );
      } catch {
        /* optional */
      }
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await precacheShell(cache);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Only touch this app's own caches: a sibling PWA on the same origin may
      // use the same Cache Storage.
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

async function trim(name, max) {
  try {
    const cache = await caches.open(name);
    const keys = await cache.keys();
    if (keys.length <= max) return;
    await Promise.all(keys.slice(0, keys.length - max).map((key) => cache.delete(key)));
  } catch {
    /* ignore storage cleanup errors */
  }
}

async function putSafe(name, req, res) {
  try {
    const cache = await caches.open(name);
    await cache.put(req, res);
    if (name === MEDIA) {
      mediaWrites++;
      if (mediaWrites % TRIM_INTERVAL === 0) await trim(MEDIA, MAX_MEDIA);
    }
  } catch {
    // QuotaExceededError or private-mode cache failure: shed old media entries.
    if (name === MEDIA) await trim(MEDIA, Math.floor(MAX_MEDIA * 0.75));
  }
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || "").trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start;
  let end;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
    return { invalid: true };
  }
  return { start, end };
}

async function handleAudioRange(event, req) {
  const fullReq = new Request(req.url, { method: "GET" });
  const cache = await caches.open(MEDIA);
  let fullRes = await cache.match(fullReq, { ignoreVary: true });
  if (!fullRes) {
    const netRes = await fetch(fullReq);
    if (!netRes.ok) return netRes;
    if (netRes.status === 200 && netRes.type === "basic") {
      event.waitUntil(putSafe(MEDIA, fullReq, netRes.clone()));
    }
    fullRes = netRes;
  }
  const buf = await fullRes.arrayBuffer();
  const size = buf.byteLength;
  const contentType = fullRes.headers.get("Content-Type") || "audio/mpeg";
  const parsed = parseRange(req.headers.get("range"), size);
  if (!parsed) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(size),
        "Accept-Ranges": "bytes",
      },
    });
  }
  if (parsed.invalid) {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
      },
    });
  }
  const slice = buf.slice(parsed.start, parsed.end + 1);
  return new Response(slice, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": contentType,
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${size}`,
      "Content-Length": String(slice.byteLength),
      "Accept-Ranges": "bytes",
    },
  });
}

/** Drop hashed JS/CSS bundles the freshly cached HTML no longer references. */
async function pruneAssets(cache, pageUrl, res) {
  try {
    if (!(res.headers.get("content-type") || "").includes("text/html")) return;
    const html = await res.text();
    const keep = new Set();
    for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      try {
        keep.add(new URL(m[1], pageUrl).href);
      } catch {
        /* ignore malformed attribute values */
      }
    }
    for (const key of await cache.keys()) {
      const path = new URL(key.url).pathname;
      if (/\/assets\/[^/]+\.(?:js|css)$/.test(path) && !keep.has(key.url)) await cache.delete(key);
    }
  } catch {
    /* pruning is best-effort */
  }
}

const isMedia = (pathname) => /\/atlas\/(?:img|thumb|audio)\//.test(pathname) || /\/poetry\/img\//.test(pathname) || /\/sfx\//.test(pathname) || /\/brand\//.test(pathname);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // 同步/账号接口永远直连网络，绝不进缓存
  // 任意路径段中的 api（含 /pixel-games/api/ 等同站其它应用的接口）都不进缓存
  if (/(^|\/)api(\/|$)/.test(url.pathname)) return;

  const media = isMedia(url.pathname);
  const audio = req.destination === "audio" || /\/(?:atlas\/audio|sfx)\//.test(url.pathname) || /\.(?:mp3|m4a|ogg|wav)$/.test(url.pathname);
  if (req.headers.has("range")) {
    if (!audio) return;
    event.respondWith(handleAudioRange(event, req));
    return;
  }

  // Navigation alone may fall back to HTML.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok && res.type === "basic") {
            const copy = res.clone();
            event.waitUntil(
              putSafe(SHELL, req, copy.clone()).then(() => pruneAssets(caches.open(SHELL), req.url, copy)),
            );
          }
          return res;
        } catch {
          const cache = await caches.open(SHELL);
          const hit = (await cache.match(req, { ignoreVary: true })) || (await cache.match(new URL("./", self.registration.scope).href, { ignoreVary: true }));
          return hit || Response.error();
        }
      })(),
    );
    return;
  }

  // Atlas JSON is stale-while-revalidate and can never fall back to HTML.
  const atlasData = /\/atlas\/(?:index\.json|entries\/[^/]+\.json)$/.test(url.pathname);
  if (atlasData) {
    event.respondWith(
      caches.open(DATA).then(async (cache) => {
        const cached = (await cache.match(req)) || (await caches.match(req));
        const network = fetch(req).then((res) => {
          if (res.ok && res.type === "basic") event.waitUntil(putSafe(DATA, req, res.clone()));
          return res;
        });
        if (cached) {
          event.waitUntil(network.catch(() => null));
          return cached;
        }
        return network.catch(() => Response.error());
      }),
    );
    return;
  }

  // Poetry corrections should arrive immediately; cached JSON is only the offline fallback.
  const poetryData = /\/poetry\/(?:index\.json|poems\/[^/]+\.json)$/.test(url.pathname);
  if (poetryData) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === "basic") event.waitUntil(putSafe(DATA, req, res.clone()));
          return res;
        })
        .catch(async () => (await caches.open(DATA)).match(req).then((hit) => hit || Response.error())),
    );
    return;
  }

  event.respondWith(
    (async () => {
      // Media is cached by URL only, so a later Range request can hit the entry.
      const key = media ? new Request(url.href) : req;
      const name = media ? MEDIA : SHELL;
      const cache = await caches.open(name);
      // ignoreVary: the shell is fetched by <script crossorigin>, which sends an
      // Origin header, while the cached copy was stored without one.
      const hit = await cache.match(key, { ignoreVary: true });
      if (hit) return hit;
      try {
        const res = await fetch(media ? key : req);
        if (res.ok && res.type === "basic") {
          event.waitUntil(putSafe(name, key, res.clone()));
        }
        return res;
      } catch {
        return (await cache.match(key, { ignoreVary: true })) || Response.error();
      }
    })(),
  );
});
