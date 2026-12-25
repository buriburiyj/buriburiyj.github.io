/* free-ai Service Worker — 정적 자산 캐시 + API/데이터 네트워크 우선
 * GitHub Pages(/free-ai/)와 Cloudflare Pages(/) 어느 경로에서도 상대 경로로 동작한다.
 */
const CACHE = "free-ai-static-v12";
const OFFLINE_FALLBACK = "./index.html";
const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/favicon-32.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./privacy.html",
  "./terms.html"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(PRECACHE.map((url) =>
        cache.add(new Request(url, { cache: "reload" })).catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  /* 다른 출처(Worker API·제공사 API·raw.githubusercontent)는 가로채지 않고 네트워크로 직접 보낸다 */
  if (url.origin !== self.location.origin) return;

  /* API (vip status, admin, subscribe) is always network-only */
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  /* admin console + VIP links (?vip= / vip_msg) are never cached or rewritten */
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return;
  if (url.searchParams.has("vip") || url.searchParams.has("vip_msg")) return;

  /* 실시간 프로브 데이터는 항상 최신을 우선, 오프라인일 때만 캐시 사용 */
  if (url.pathname.endsWith("/data.json")) {
    event.respondWith(networkFirst(req));
    return;
  }

  /* 페이지 이동(HTML)은 네트워크 우선 + 오프라인 폴백 */
  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, OFFLINE_FALLBACK));
    return;
  }

  /* 정적 자산은 캐시 우선 + 백그라운드 갱신(stale-while-revalidate) */
  event.respondWith(cacheFirst(req));
});

async function networkFirst(req, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    /* VIP-clean documents are served with Cache-Control: private, no-store — never overwrite the guest shell */
    const cc = res && res.headers ? (res.headers.get("Cache-Control") || "").toLowerCase() : "";
    if (res && res.ok && cc.indexOf("no-store") === -1 && cc.indexOf("private") === -1) {
      const copy = res.clone();
      cache.put(req, copy).catch(() => {});
    }
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (fallbackUrl) {
      const fb = await cache.match(fallbackUrl);
      if (fb) return fb;
    }
    return new Response("offline", { status: 503, statusText: "Offline", headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) {
    /* 백그라운드에서 조용히 갱신 */
    fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    }).catch(() => {});
    return hit;
  }
  try {
    const res = await fetch(req);
    if (res && res.ok) {
      cache.put(req, res.clone()).catch(() => {});
    }
    return res;
  } catch (e) {
    const fb = await cache.match(OFFLINE_FALLBACK);
    if (fb && req.mode === "navigate") return fb;
    return new Response("offline", { status: 503, statusText: "Offline", headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}
