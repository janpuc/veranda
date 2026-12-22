const SHELL_CACHE = "veranda-shell-__BUILD_HASH__";
const MEDIA_CACHE = "veranda-media-v2";
const STATE_CACHE = "veranda-state-v1";

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./boot.js",
  "./manifest.json",
  "./icons/veranda.svg",
  "./scenes/tatra-dusk-bg.svg",
  "./scenes/tatra-dusk-fg.svg",
  "./scenes/vistula-fog-bg.svg",
  "./scenes/vistula-fog-fg.svg",
  "./scenes/kazimierz-rooftops-bg.svg",
  "./scenes/kazimierz-rooftops-fg.svg",
  "./scenes/nordic-pine-bg.svg",
  "./scenes/nordic-pine-fg.svg",
  ...__PRECACHE_ASSETS__,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([SHELL_CACHE, MEDIA_CACHE, STATE_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache OIDC auth flows, address-bar redirects, or operational endpoints
  if (
    url.pathname.startsWith("/auth/") ||
    url.pathname === "/go" ||
    url.pathname.startsWith("/go/") ||
    url.pathname === "/opensearch.xml" ||
    url.pathname === "/healthz" ||
    url.pathname === "/metrics"
  ) {
    return;
  }

  // State JSON: Stale-While-Revalidate
  if (url.pathname === "/api/state.json") {
    event.respondWith(staleWhileRevalidate(req, STATE_CACHE));
    return;
  }

  // Icons and proxied wallpapers: Cache-First
  if (url.pathname.startsWith("/api/icons/") || url.pathname.startsWith("/api/wallpapers/")) {
    event.respondWith(cacheFirst(req, MEDIA_CACHE));
    return;
  }

  // Other API calls stay network-only
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // Navigation requests: Cache-First with background refresh for 0 ms PWA open
  if (req.mode === "navigate") {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match("./index.html");
        const networkPromise = fetch(req)
          .then((res) => {
            if (res.ok) cache.put("./index.html", res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || networkPromise;
      })
    );
    return;
  }

  // Static shell, fonts, JS, CSS, scenes: Cache-First
  event.respondWith(cacheFirst(req, SHELL_CACHE));
});

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    const cc = (res.headers.get("Cache-Control") || "").toLowerCase();
    const isFallback = res.headers.get("X-Veranda-Icon-Fallback") === "1";
    if (res.ok && !isFallback && !cc.includes("no-store")) {
      cache.put(req, res.clone());
    }
    return res;
  } catch {
    return new Response("", { status: 503, statusText: "Offline" });
  }
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  const networkPromise = fetch(req)
    .then((res) => {
      if (res.ok) {
        cache.put(req, res.clone());
      }
      return res;
    })
    .catch(() => null);

  if (cached) {
    networkPromise.catch(() => {});
    return cached;
  }
  const fresh = await networkPromise;
  return fresh || new Response(JSON.stringify({ error: "offline" }), {
    status: 503,
    headers: { "Content-Type": "application/json" },
  });
}
