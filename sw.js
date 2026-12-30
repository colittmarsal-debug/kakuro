// Kakuro offline copy.
// The app always runs from the copy saved on this device, online or not.
// It only changes when the player taps "Update now" in Settings (the page sends {type: 'update'}).
// Keep this file unchanged between releases: a changed sw.js makes the browser install it by itself.
const CACHE = 'kakuro-app';
const STAGING = 'kakuro-staging';
const BASE = new URL('./', self.location).href;

async function fresh(path) {
  const url = new URL(path, BASE).href;
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
  if (!res.ok) throw new Error(path + ': ' + res.status);
  return [url, res];
}

// Download every file of the newest version first; only when all arrived, replace the saved copy.
async function installCopy() {
  const [, vres] = await fresh('version.json');
  const info = await vres.clone().json();
  const files = Array.from(new Set(['./', ...(info.files || [])]));
  await caches.delete(STAGING);
  const staging = await caches.open(STAGING);
  for (const f of files) { const [url, res] = await fresh(f); await staging.put(url, res); }
  const live = await caches.open(CACHE);
  for (const req of await staging.keys()) await live.put(req, await staging.match(req));
  await live.put(new URL('version.json', BASE).href, vres);
  await caches.delete(STAGING);
  return info.version;
}

self.addEventListener('install', e => {
  e.waitUntil(caches.has(CACHE).then(has => has ? null : installCopy()).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'update') return;
  const port = e.ports && e.ports[0];
  e.waitUntil(installCopy()
    .then(v => port && port.postMessage({ ok: true, version: v }))
    .catch(err => port && port.postMessage({ ok: false, error: String(err && err.message || err) })));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.searchParams.has('check')) return; // update checks go straight to the website
  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true, cacheName: CACHE });
    if (hit) return hit;
    try { return await fetch(req); }
    catch (err) {
      if (req.mode === 'navigate') { const home = await caches.match(BASE, { cacheName: CACHE }); if (home) return home; }
      throw err;
    }
  })());
});
