/* HastaVani service worker - lets the app open and the camera recogniser + avatar run without internet.
   NEVER caches /api/* : speech-to-text, translation and the server voice need the internet (the app says so). */
const PRE = "hastavani-pre-";
self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const m = await (await fetch("/precache.json", { cache: "no-store" })).json();
    const cache = await caches.open(PRE + m.version);
    await cache.addAll(m.core);                                           // must succeed
    self.skipWaiting();
    await Promise.allSettled(m.extra.map((u) => cache.add(u)));            // best effort (large files)
  })());
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keep = (await (await fetch("/precache.json", { cache: "no-store" }).catch(() => null))?.json().catch(() => null))?.version;
    for (const k of await caches.keys()) if (k.startsWith(PRE) && (!keep || k !== PRE + keep)) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;   // network only
  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true, ignoreVary: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && (url.pathname.startsWith("/signs/") || url.pathname.startsWith("/assets/"))) {
        const keys = await caches.keys(); const k = keys.find((x) => x.startsWith(PRE));
        if (k) (await caches.open(k)).put(req, res.clone());
      }
      return res;
    } catch (err) {
      if (req.mode === "navigate") return (await caches.match("/")) || Response.error();   // single-page app: any page opens the shell
      return Response.error();
    }
  })());
});
