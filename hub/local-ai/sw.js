/* 로컬 AI — 앱 껍데기(HTML/CSS/JS/아이콘)만 오프라인 캐시.
 * 모델 가중치는 WebLLM 자체가 Cache API에 저장하므로 여기서는 건드리지 않는다.
 * 다른 출처(esm.run/jsDelivr, Hugging Face, GitHub raw) 요청은 그대로 통과. */
const VERSION = 'local-ai-v2';
const SHELL = [
  '',
  'index.html',
  'app.js',
  'manifest.json',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/apple-touch-icon.png',
  'assets/hero-banner.jpg'
];

const scopeUrl = new URL(self.registration.scope);
const SHELL_URLS = SHELL.map((p) => new URL(p, scopeUrl).href);
const INDEX_URL = new URL('index.html', scopeUrl).href;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.indexOf('local-ai-') === 0 && k !== VERSION)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  // 같은 출처 + 이 앱 범위(/hub/local-ai/) 안의 요청만 다룬다
  if (url.origin !== scopeUrl.origin) return;
  if (url.pathname.indexOf(scopeUrl.pathname) !== 0) return;

  // 페이지 이동(navigation): 네트워크 우선, 오프라인이면 캐시된 index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(INDEX_URL, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(INDEX_URL).then((hit) => hit || caches.match(req)))
    );
    return;
  }

  // 정적 파일: 캐시 우선 + 백그라운드 갱신(stale-while-revalidate)
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
