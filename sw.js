// Cambia la versión al publicar cambios para que los móviles descarguen la nueva.
const CACHE = 'recetario-v5';
const SHARE = 'recetario-share'; // lo compartido desde otras apps (Android), hasta que la app lo recoge
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SHARE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Solo se cachean los archivos de la app; las llamadas a Gemini van siempre a la red.
self.addEventListener('fetch', (e) => {
  const req = e.request;

  // Android: "Compartir → Recetario" llega aquí con el vídeo o el enlace.
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req));
    return;
  }

  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res.ok && !new URL(req.url).search) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

async function receiveShare(req) {
  const back = new URL('./?shared=1', self.registration.scope).href;
  try {
    const form = await req.formData();
    const cache = await caches.open(SHARE);
    const meta = {
      title: form.get('title') || '',
      text: form.get('text') || '',
      url: form.get('url') || '',
      video: false,
    };
    const video = form.get('video');
    if (video && typeof video !== 'string' && video.size) {
      await cache.put('./shared-video', new Response(video, {
        headers: { 'Content-Type': video.type || 'video/mp4', 'X-File-Name': encodeURIComponent(video.name || 'video.mp4') },
      }));
      meta.video = true;
    }
    await cache.put('./shared-meta', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    /* si falla, la app se abre igualmente sin nada precargado */
  }
  return Response.redirect(back, 303);
}
