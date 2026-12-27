/* Code Studio PWA 서비스 워커 v1.3.1
 * - 앱 껍데기(상대경로)만 캐시해서 오프라인에서도 열린다
 * - LLM API · GitHub API · Venice 이미지/영상 API 같은 외부 요청은 절대 캐시하지 않는다
 * - 새 버전이 설치되면 대기(waiting)하고, 페이지가 버전 시트를 띄워 SKIP_WAITING을 보내면 활성화된다 */
const VERSION = 'v1.3.1';
const CACHE = 'code-studio-' + VERSION;
const SHELL = [
  './',
  './index.html',
  './styles.css?v=1.3.1',
  './presets.js?v=1.3.1',
  './markdown.js?v=1.3.1',
  './templates.js?v=1.3.1',
  './github.js?v=1.3.1',
  './venice-media.js?v=1.3.1',
  './app.js?v=1.3.1',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png',
  './icon.svg'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // 여기서 skipWaiting()을 부르지 않는다: 페이지가 새 버전 시트를 보여 주고 사용자가 확인하면 SKIP_WAITING을 보낸다.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k.indexOf('code-studio-') === 0).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  const data = event.data;
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
    return;
  }
  if (data && data.type === 'GET_VERSION') {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ version: VERSION });
  }
});

function cachePut(req, res) {
  if (!res || !res.ok) return;
  caches.open(CACHE).then(cache => cache.put(req, res)).catch(() => {});
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 외부 API(LLM, GitHub 등)는 서비스 워커가 건드리지 않는다
  if (url.origin !== self.location.origin) return;

  // 같은 출처 페이지: 네트워크 우선 → 실패(오프라인) 시 캐시 폴백
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => { cachePut(new Request('./index.html'), res.clone()); return res; })
        .catch(() => caches.match('./index.html').then(hit => hit || caches.match('./')))
    );
    return;
  }

  // 같은 출처 자산: 캐시 우선 + 백그라운드 갱신
  event.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok) cachePut(req, res.clone());
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
