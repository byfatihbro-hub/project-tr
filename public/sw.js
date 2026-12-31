// Project TR: önce ağdan al (dosyaları elle güncellediğimiz için eski sürüm takılmasın), ağ yoksa önbellek
const C = 'tr-v2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && !x.startsWith('ptr-')).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/socket.io')) return;
  if (u.pathname.endsWith('.bin')) return; // 3D modelleri oyun kendisi telefonda saklıyor, burada ikinci kopya tutma
  e.respondWith(fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); } return res; }).catch(() => caches.match(r)));
});
