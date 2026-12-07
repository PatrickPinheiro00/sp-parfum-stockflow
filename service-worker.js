// Service worker do StockFlow: guarda só a casca do app (HTML/CSS/JS).
// Dados ficam no Firestore com persistência offline própria.
const CACHE = "stockflow-v12";
const SHELL = [
  ".", "index.html", "styles.css", "manifest.webmanifest",
  "firebase-config.js", "js/app.js", "js/csv.js", "js/kpi.js", "js/fluxo.js", "js/gestao.js",
  "icons/icon-192.png", "icons/icon-512.png", "icons/favicon.png", "icons/logo.png", "icons/logo-mark.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      }).catch(() => cached);
      return network;
    })
  );
});
