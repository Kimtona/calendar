// Network first, so a new deploy shows up on the next visit; the cache serves
// offline and very slow connections. Calendar data lives in LocalStorage, not here.
const PREFIX = 'calendar-app-'
const CACHE = `${PREFIX}v1`
const FILES = ['./', './manifest.webmanifest', './icon.svg', './favicon.png', './icon-192.png', './icon-512.png']
const PATIENCE = 3000

self.addEventListener('install', (event) => {
  // Skip the browser's own cache, which can still hold the previous version.
  const files = FILES.map((file) => new Request(file, { cache: 'reload' }))
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(files)))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Other sites on the same origin have caches too: only touch our own.
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name)
      }
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return

  // Pages lets the browser reuse files for ten minutes; ask the server instead.
  const network = fetch(request, { cache: 'no-cache' }).then(async (response) => {
    // An address with a query is a return from signing in: a one-time code, not worth keeping.
    if (response.ok && !new URL(request.url).search) {
      const copy = response.clone()
      await (await caches.open(CACHE)).put(request, copy)
    }
    return response
  })
  event.waitUntil(network.catch(() => {}))
  event.respondWith(respond(request, network))
})

async function respond(request, network) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(request, { ignoreSearch: true })
  if (!cached) return network
  const timeout = new Promise((resolve) => setTimeout(resolve, PATIENCE, cached))
  return Promise.race([network.catch(() => cached), timeout])
}
