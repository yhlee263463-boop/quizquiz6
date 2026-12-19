// 서비스 워커: 오프라인 지원 (필요할 때만 깜빡 켜졌다 꺼지는 자동 조명 같은 역할)
const CACHE_NAME = 'quiz-app-v6';
const ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './data/questions.json',
  './manifest.json',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './icons/icon-maskable.svg',
];
// 선택 사항: 있으면 캐시, 없어도 설치는 성공하도록 처리
const OPTIONAL_ASSETS = [
  './audio/bgm.mp3',
];

// 설치: 핵심 파일을 미리 캐시에 담아둬요
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(ASSETS);
      // BGM 등 선택 파일은 실패해도 설치를 막지 않아요
      await Promise.all(
        OPTIONAL_ASSETS.map((url) => cache.add(url).catch(() => {}))
      );
    }).then(() => self.skipWaiting())
  );
});

// 활성화: 이전 캐시 정리
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// 요청 처리:
// - questions.json 은 network-first (업데이트 반영)
// - 나머지는 cache-first (오프라인에서도 빠르게)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 외부(CDN 폰트 등)는 그냥 네트워크로
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith('/data/questions.json')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      // 같은 출처 응답을 캐시에 추가
      const copy = res.clone();
      caches.open(CACHE_NAME).then((c) => c.put(req, copy));
      return res;
    }).catch(() => cached))
  );
});
