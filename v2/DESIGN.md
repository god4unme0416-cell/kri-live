# KRI v2 클린 리빌드 — 1~2단계 설계 확정 문서

- 버전: 2.0.0-stage12 (1단계 화면 설계 고정 + 2단계 데이터 정제)
- 기준: 로컬 작업본 kri-v251-work, baseCommit `b114a77f`
- 본질 1줄: "내 동네 지도 위에서 이웃들이 가볍게 수다 떨고, 믿을 만한 동네 고수를 발견하는 광장."
- 이번 단계 범위: 설계 확정 + `data/clean.json` 정제까지. UI 코딩은 시작하지 않는다.

## 철칙

1. 덧칠 전면 금지 — 옛 v102~v249 코드(기존 `v*` 폴더)에 패치하지 않는다.
   새 `v*` 폴더를 만들지 않는다. `web-v2/` 안에 `v*` 폴더 0개.
   기존 `v*` 폴더는 읽기 전용 참고용, 정리는 돌쇠가 한다.
2. 코어 5파일 + 단일 데이터 — `web-v2/`에만 만든다.
   코어는 `data · state · map · community · ui` 5파일, 데이터는 `data/clean.json` 1개.
   패치 층·지연 청크 남발·☰ 메뉴 0개.
3. 품질 게이트 5원칙 적용 — 자가 채점 금지, 엄격 채점(부분 점수 0),
   감산 규율, 배포 앞 CI 자동 차단, 보고는 체감 변화·결정 필요만.

## 1단계 — 화면 설계 (고정)

### 공통 틀

- 상단 1줄(48px): 동네 선택 + 검색만. 그 외 버튼·배너·메뉴 없음.
- 지도 70% 이상: 겹침 0px² 원칙.
  - 중앙 '대연역' 4겹 겹침, 좌하단 '내 위치'/'500m' 겹침 원천 금지.
  - 줌 레벨별 마커 1줄 병합: 같은 화면 셀 안 마커는 대표 1개 + 개수 배지로 합치고,
    라벨은 한 줄만 표시한다. 겹치는 라벨은 낮은 우선순위부터 숨긴다.
  - 내 위치·축척(500m)은 서로 다른 모서리에 고정해 겹치지 않게 한다.
- 하단 3탭(지도 · 수다 · 내 동네), 잘림 0px. 탭 바 높이 고정, 라벨 한 줄.

### 탭 1 — 지도

- 지금 동네 핫스팟·실시간 글 핀만 표시한다. 그 외 레이어·범례·칩 없음.
- 핀을 탭하면 아래 카드 1장만 뜬다(핫스팟 이름·동네·글 수 또는 글 요약).
  카드가 뜨면 다른 카드는 닫힌다. 카드 밖 탭으로 닫는다.

### 탭 2 — 수다

- 동네 이야기·질문 피드 + 글쓰기 버튼 1개.
- 동네 고수(신뢰 배지) 강조: 실제 주민 고수에게만 신뢰 배지를 붙인다.
  AI 동네지기는 `isAi: true` + "AI 동네지기" 배지로 구분하고,
  신뢰 랭킹(TOP 3)·대표글·신뢰 가중치에서 제외한다(기존 plaza_trust 취지 유지).

### 탭 3 — 내 동네

- 내 동네 통계 요약(인구·세대 등 실데이터만, 기준일·출처 표기) ·
  단골 고수 · 북마크. 추정 수치는 넣지 않는다.

## 파일 계약 (3단계 코딩 시)

`web-v2/` 아래 코어 5파일만 둔다. 파일 추가는 설계 변경으로만 한다.

| 파일 | 책임 | 하지 않는 것 |
|---|---|---|
| `data.js` | `data/clean.json` 로드·검증, 읽기 전용 접근자 | 화면 그리기, 상태 변경 |
| `state.js` | 선택 동네·탭·북마크·내 글 상태와 저장 | 데이터 가공, DOM |
| `map.js` | 지도 렌더, 마커 병합(겹침 0px²), 핀 카드 | 피드·통계 |
| `community.js` | 수다 피드·글쓰기·신뢰 배지·AI 제외 규칙 | 지도, 전역 상태 소유 |
| `ui.js` | 상단 48px·하단 3탭 틀, 탭 전환 | 데이터 로드, 도메인 판정 |

- 진입 HTML 1개가 5파일을 순서대로 로드한다. 지연 청크·패치 층 없음.
- 데이터는 `data/clean.json` 1개만 읽는다. 외부 데이터 파일 추가 금지.

## 2단계 — data/clean.json 스키마 (`kri-web-v2/clean@1`)

```jsonc
{
  "meta": { "schema", "version", "generatedFrom", "essence", "note" },
  "neighborhoods": [ { "code", "name", "fullName", "centroid": {"lat","lon"},
                       "population", "households", "avgAge", "businesses", "workers",
                       "areaKm2", "asOf", "source" } ],          // 부산 16개 구·군 실데이터
  "dongs": [ { "guCode", "gu", "name", "lon", "lat" } ],          // 부산 동 244개 좌표
  "hotspots": [ { "id", "name", "kind", "type", "gu", "guCode", "dongName",
                  "lat", "lon", "radiusM", "anchors" } ],         // 핫스팟 5 + 특화거리 65
  "aiProfiles": [ { "id", "name", "isAi": true, "badge", "trustRankExcluded": true,
                    "dong", "guCode", "gu", "focus", "tone", "place" } ],  // 페르소나 6종
  "pipeline": { "tool", "cycle", "lastRun", "overall",
                "datasets": [ { "id","name","status","count","cycle","source","checkedAt" } ],
                "rules": [ ... ] },                               // 주간 갱신 상태
  "sources": [ { "id", "name", "provider", "asOf", "cycle", "trust" } ],
  "removed": { ... }                                              // 제거 내역 검산
}
```

### 정제 원칙과 구분 근거

- 실데이터로 넣은 것: 출처·기준일이 파일에 명시된 것만.
  - 구·군 통계: `data/derived/regions.json` (통계청 SGIS, 수집 2026-12-16 표기).
    부산 16개 구·군만 남기고 시·도 합계와 부산 외 지역(대구 수성구·수원 팔달구 등)은 제외.
  - 동 좌표: `data/v97/busan_dongs_v97.json` (source에 OSM·SGIS 2026-12-20 표기, 244개).
  - 핫스팟·특화거리: `data/v94/spots_v94.json`의 이름·좌표·반경·앵커만.
    `flow24`(모델 보정 추정 유동)·외국인 추정·동네 지표 파생값은 추정이라 전부 제거.
    구 단위 spot 16개는 neighborhoods와 중복이라 제거.
  - AI 프로필: `tools/ai_residents.py` PERSONAS 6종. 이름에서 🤖 이모지를 떼고
    `isAi: true`·배지·랭킹 제외 플래그로 표현한다.
  - 파이프라인: `tools/weekly_refresh.py`(주 1회, 실패 시 기존 데이터 보존·원자적 교체)와
    `data/refresh_status.json`의 데이터셋 17종 상태.
- 제거한 것:
  - 가짜·검증용 글: `data/community/community.json` 의견 1건("(v4 검증)" 표기) 제외.
  - 상투적 AI 글: AI 생성 글 본문은 넣지 않고 프로필만 추출.
  - 중복 이모지·죽은 버튼용 데이터: 스키마에 없는 필드는 전부 버린다.
- 없는 사실은 만들지 않는다. 기준일이 오래된 값은 `asOf`를 그대로 실어 화면에 표기한다.

## 검산 (실측, 2027-01-02)

- `data/clean.json` 68,942바이트, JSON 유효.
- 건수: neighborhoods 16 · dongs 244 · hotspots 70(핫스팟 5+특화거리 65) ·
  aiProfiles 6 · pipeline datasets 17 · sources 9.
- 제거: regions 비부산/시도 5건 · spot 구 중복 16건 · 검증용 글 1건 ·
  동 중복 0건 · 추정 필드(flow24 등) 전량.
- 스키마 일치·필수 필드·isAi 플래그 검사는 묶음 meta.json의 verify에 기록한다.

## 미검증

- UI 코딩 전 단계라 화면·겹침·잘림 실측은 아직 없다(3단계에서 390×844·1280×800 실측).
- clean.json 수치의 원천 대조(공공데이터 원문 재확인)는 하지 않았다.
  출처·기준일은 기존 파일 표기를 그대로 옮겼다.
- 돌쇠 검수 전이다.
