/* KRI 서비스워커 v21.39 — PWA 오프라인 완성 (2026-12-26 캐시 kri-v2139 갱신, 2027-01-02 kri-v2140-v2bypass: /v2/ 네트워크 직통)
   캐시 목록(23자산): 앱 셸(index.html, KRI-부산-폰용.html, manifest, 아이콘) + 지도 경계 +
             data/v4/manifest.json + data/v4/chunks/*.json 16개(구군 분할 타일 전량).
             v9.5~v9.8 전국 시·도·시군구 데이터(korea_sgg_v95·v96)와 v2~v9.8 패치(동네 인증 기준 좌표 data/v97·v98 랭킹·프로필 포함),
             v9.9 공유용 PNG 카드·1초 신호등 · v10.0 통합 초성 검색·PNG 카드 QR · v10.1 목적별 1초 모드·HUD 다이어트·검색 ⚡ 미리보기 · v10.2 ⚔️ 동네 vs 동네 1:1 대결 비교·1:1 대결 PNG · v10.3 🤝 단골 피드·🧺 묶음 코스 공유 · v10.4 도메인(KRIDomain)·서비스(KRIServices) 계층 분리 패치는 폰 HTML에 내장되어 별도 자산 없음.
   전략: install에서 전 자산을 미리 받아 두고(precache), 같은 출처 GET은 캐시 우선.
        오프라인 내비게이션은 요청 페이지 → 없으면 index.html 폴백. /api/ 응답은 캐시하지 않는다. */
const CACHE = 'kri-v2140-v2bypass';
const CHUNK_CODES = ['21010','21020','21030','21040','21050','21060','21070','21080',
                     '21090','21100','21110','21120','21130','21140','21150','21510'];
const ASSETS = [
  'index.html',
  'KRI-부산-폰용.html',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'data/derived/busan_boundary.geojson',
  'data/v4/manifest.json',
  'data/external/kri-data-v4fallback.js',
  'data/external/kri-data-foreign9.js',
  'data/external/kri-data-korea95.js',
  'data/external/kri-data-kri_flow_v6.js',
  'data/external/kri-data-mainroads.js',
  'data/external/kri-data-kri_search_v100.js',
  'data/external/kri-data-flow.js',
  'data/external/kri-data-kri_korea_v96.js',
  'data/external/kri-data-kri_facility_v180.js',
  'data/external/kri-data-kri_foreign_v7.js',
  'data/external/kri-data-kri_spots_v94.js',
  'data/external/kri-data-osm0.js',
  'data/external/kri-data-osm-haeundae.js',
  'data/external/kri-data-osm-gwangalli.js',
  'data/external/kri-data-osm-nampo.js',
  'data/external/kri-data-osm-daeyeon.js',
  'data/external/kri-data-osm-yeonsan.js',
  'data/external/kri-data-osm-dongnae.js',
  'data/external/kri-data-timeline-v8.js',
  'data/external/kri-data-walks-v126.js',
  'data/external/kri-data-walks-v130.js',
  'data/external/kri-data-shop.js',
  'data/external/kri-data-dongs-v97.js',
  ...CHUNK_CODES.map(c => `data/v4/chunks/${c}.json`)
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      // v21.19 D11: 자산 1개가 실패해도 설치 전체가 죽지 않게 개별 처리(성공분만 캐시)
      .then(c => Promise.allSettled(ASSETS.map(a => c.add(new Request(a, {cache: 'no-store'})))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;           // 외부 지도 타일·CDN은 그대로
  if (url.pathname.startsWith('/api/')) return;          // API 응답은 캐시하지 않음
  // /v2/ 하위(신규 실험 빌드)는 서비스워커가 가로채지 않고 네트워크 직통
  if (url.pathname.includes('/v2/') || url.pathname.endsWith('/v2')) return;
  e.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(e.request).then(hit => {
        if (hit) return hit;                             // 오프라인에서도 캐시로 즉시 응답
        return fetch(e.request).then(res => {
          if (res && res.ok) cache.put(e.request, res.clone());
          return res;
        }).catch(async () => {
          if (e.request.mode === 'navigate') {
            return (await cache.match('KRI-부산-폰용.html')) || (await cache.match('index.html')) ||
              new Response('오프라인입니다. 한 번 온라인으로 열어 두면 다음부터 오프라인에서도 열립니다.',
                {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}});
          }
          return new Response('', {status: 504, statusText: 'offline'});
        });
      })
    )
  );
});
