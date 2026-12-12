const CACHE_NAME = "first-takbir-v16";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/styles.css",
  "/i18n.js",
  "/quran114.js",
  "/syllabus-data.js",
  "/app.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

function hasNonHtmlExtension(pathname) {
  const lastSegment = pathname.split("/").pop() || "";
  const dotIdx = lastSegment.lastIndexOf(".");
  if (dotIdx <= 0) return false;
  const ext = lastSegment.slice(dotIdx + 1).toLowerCase();
  return ext !== "html" && ext !== "htm";
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Network-First strategy so code updates load immediately, falling back to cache offline
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || event.request.method !== "GET") {
    return;
  }
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.ok) {
          const ctype = (res.headers.get("Content-Type") || "").toLowerCase();
          const isUnexpectedHtml = hasNonHtmlExtension(url.pathname) && ctype.includes("text/html");
          if (!isUnexpectedHtml) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
