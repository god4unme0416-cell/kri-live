// map.js — 지도 렌더, 마커 병합(겹침 0px²), 핀 카드. 피드·통계 없음.
// 배경: MapLibre GL.
//  - 위성(기본): Esri World Imagery 실사 항공 타일 + OpenFreeMap 한글 도로·라벨 투명 오버레이
//  - 일반: OpenFreeMap Liberty 2D + 줌≥13.5 fill-extrusion 3D 건물(살짝 기울임)
// 번화가 열기(실데이터): SGIS 인구·사업체·종사자·면적(clean.json)으로 구·군 밀집 등급을 내고
//   구 경계 폴리곤 틴트 + 핫스팟 반경(radiusM) 소프트 글로우 + 구 이름·등급 라벨을 깐다.
//   — 새 수치를 지어내지 않고 clean.json 값만 계산한다. 오프라인·타일 실패 시 단색 fallback.
"use strict";
window.KriMap = (() => {
  let canvas, ctx, card, notice, scaleLine, scaleText, attribEl;
  let center = { lat: 35.145, lon: 129.09 }; // 남구 부근
  let metersPerPixel = 14;                    // 줌: 작을수록 확대
  let markers = [];                           // 화면에 그려진 마커(병합 후)
  let labelRects = [];
  let gradeRects = [];
  let selected = null;
  let noticeTimer = null;
  let tileMap = null;        // MapLibre 인스턴스(없으면 fallback)
  let tilesReady = false;    // 실제 타일 표시 중인가
  let libStyle = null;       // OpenFreeMap Liberty style 원본(위성/일반 빌드의 재료)
  let mode = "sat";          // "sat" 위성(기본) | "gen" 일반
  let styleApplied = null;   // 현재 map 에 적용된 모드
  let tileObs = null;        // 지도 컨테이너 크기 감시
  let tileResizeRaf = 0;     // resize 예약(rAF 1회로 합침)

  const ESRI_TILE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  const LIBERTY_URL = "https://tiles.openfreemap.org/styles/liberty";
  const PITCH_3D = 45;       // 일반 모드 줌≥13.5 기울임(3D 건물 입체)
  const ZOOM_3D = 13.5;      // 사용자 기준 줌(256 타일 세계). MapLibre 타일 줌은 1 작다.
  const MAP_ZOOM_SHIFT = 1;  // MapLibre GL은 512px 타일 세계 → zoom_map = ourZoom - 1
  const ZOOM_3D_MAP = ZOOM_3D - MAP_ZOOM_SHIFT;

  // 옛 지도(v21.39)의 밀집 등급 색·기준을 그대로 이식.
  const GRADES = [
    { max: 1500, label: "한산", text: "#9fd8c9", hex: "#2f9e8f", fill: 0.12 },
    { max: 4000, label: "보통", text: "#ffe9a8", hex: "#d9b23a", fill: 0.16 },
    { max: 9000, label: "밀집", text: "#ffb35c", hex: "#f08a24", fill: 0.20 },
    { max: 16000, label: "많이 밀집", text: "#ff7a45", hex: "#ef5a20", fill: 0.24 },
    { max: Infinity, label: "아주 밀집", text: "#ff4d3d", hex: "#e03a2e", fill: 0.30 },
  ];
  function gradeOf(d) {
    for (const g of GRADES) if (d < g.max) return g;
    return GRADES[GRADES.length - 1];
  }
  // 면적당 밀집도 추정 = (상주 인구×0.60 + 종사자×0.95) / 면적(km²)
  // — clean.json 의 SGIS 실데이터(인구·종사자·면적)에 옛 지도 낮 시간대(15시) 가중만 적용.
  function districtDensity(n) {
    if (!n || !n.areaKm2) return 0;
    return (n.population * 0.60 + n.workers * 0.95) / n.areaKm2;
  }

  // 웹 메르카토르 투영: 타일 지도와 핀 좌표를 정확히 맞춘다.
  const zoomFromMpp = () =>
    Math.log2((156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / metersPerPixel);
  const mapZoom = () => zoomFromMpp() - MAP_ZOOM_SHIFT; // MapLibre에 넘기는 줌
  const worldSize = () => 256 * Math.pow(2, zoomFromMpp());
  const worldX = (lon) => ((lon + 180) / 360) * worldSize();
  const worldY = (lat) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldSize();
  };

  function project(lat, lon) {
    // 실제 타일이 떠 있으면 MapLibre 투영(기울임·회전 포함)을 그대로 쓴다.
    if (tileMap && tilesReady) {
      const p = tileMap.project([lon, lat]);
      return { x: p.x, y: p.y };
    }
    const r = canvas.getBoundingClientRect();
    return {
      x: r.width / 2 + (worldX(lon) - worldX(center.lon)),
      y: r.height / 2 + (worldY(lat) - worldY(center.lat)),
    };
  }
  function unproject(x, y) {
    if (tileMap && tilesReady) {
      const ll = tileMap.unproject([x, y]);
      return { lat: ll.lat, lon: ll.lng };
    }
    const r = canvas.getBoundingClientRect();
    const size = worldSize();
    const wx = worldX(center.lon) + (x - r.width / 2);
    const wy = worldY(center.lat) + (y - r.height / 2);
    return {
      lon: (wx / size) * 360 - 180,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / size))) * 180) / Math.PI,
    };
  }

  // 숨김(#mapView display:none) 상태에서 만든 MapLibre 캔버스는 400×300으로 굳는다.
  // 컨테이너 실제 크기와 캔버스 크기를 맞춰 첫 로드부터 타일이 전면을 덮게 한다.
  function ensureTileSize() {
    if (!tileMap) return;
    const el = tileMap.getContainer();
    if (!el) return;
    const cr = el.getBoundingClientRect();
    if (cr.width === 0 || cr.height === 0) return;
    const c = tileMap.getCanvas();
    const dpr = window.devicePixelRatio || 1;
    const wantW = Math.round(cr.width * dpr), wantH = Math.round(cr.height * dpr);
    if (c.width !== wantW || c.height !== wantH) tileMap.resize();
  }
  function scheduleTileResize() {
    if (tileResizeRaf) return;
    tileResizeRaf = requestAnimationFrame(() => {
      tileResizeRaf = 0;
      ensureTileSize();
      if (tileMap && tilesReady) draw();
    });
  }

  function syncTiles(r) {
    if (!tileMap || !tilesReady) return; // 로드 전 jumpTo는 타일 로딩을 깨뜨린다
    ensureTileSize();
    const zoom = zoomFromMpp();
    const pitch = mode === "gen" && zoom >= ZOOM_3D ? PITCH_3D : 0;
    tileMap.jumpTo({ center: [center.lon, center.lat], zoom: mapZoom(), pitch, bearing: 0 });
  }

  // ---- 번화가 열기(실데이터) 소스·레이어 -----------------------------------
  function guGeoJson() {
    const b = KriData.boundaries();
    return {
      type: "FeatureCollection",
      features: (b.features || []).map((f) => {
        const n = KriData.neighborhood(f.properties.code);
        const d = districtDensity(n);
        const g = gradeOf(d);
        return {
          type: "Feature",
          properties: {
            code: f.properties.code, name: f.properties.name,
            grade: g.label, hex: g.hex, text: g.text, fo: g.fill,
          },
          geometry: f.geometry,
        };
      }),
    };
  }
  // 반경(radiusM, 실측 반경) → 화면 px. 경도 129° 부근: px = radiusM × 2^zoom / 64020.
  // MapLibre interpolate 안에는 계산식을 넣을 수 없어, 줌 지점별 px를 피처에 미리 계산해 둔다.
  // 넓게 볼수록(작은 줌) 번화가가 도드라지게 살짝 키우고, 확대하면 실제 반경에 가깝게 줄인다.
  const HEAT_ZOOMS = [8, 11, 13, 15, 17];
  const HEAT_SPEC = {
    8:  { f: 0.004, g: [2.8, 300], c: [1.4, 120] },
    11: { f: 0.032, g: [3.6, 140], c: [1.6, 60] },
    13: { f: 0.128, g: [1.8, 90],  c: [1.0, 40] },
    15: { f: 0.512, g: [1.0, 80],  c: [0.8, 40] },
    17: { f: 2.047, g: [0.8, 70],  c: [0.8, 40] },
  };
  function heatGeoJson() {
    const feats = [];
    for (const h of KriData.hotspots()) {
      const n = KriData.neighborhood(h.guCode);
      const d = districtDensity(n);
      const g = gradeOf(d);
      const t = Math.max(0, Math.min(1, (d - 800) / 17200));
      const w = Math.min(1, Math.max(0.2, h.kind === "hotspot" ? 0.8 + 0.2 * t : 0.45 + 0.45 * t));
      const R = h.radiusM || 140;
      const props = { id: h.id, name: h.name, gu: h.gu, grade: g.label, hex: g.hex,
                      radiusM: R, kind: h.kind, w: +w.toFixed(3) };
      for (const z of HEAT_ZOOMS) {
        const sp = HEAT_SPEC[z], px = R * sp.f;
        props["g" + z] = +Math.min(px * sp.g[0], sp.g[1]).toFixed(2);
        props["c" + z] = +Math.min(px * sp.c[0], sp.c[1]).toFixed(2);
      }
      feats.push({ type: "Feature", properties: props,
                   geometry: { type: "Point", coordinates: [h.lon, h.lat] } });
    }
    return { type: "FeatureCollection", features: feats };
  }
  function radiusExpr(prefix) {
    const stops = [];
    for (const z of HEAT_ZOOMS) stops.push(z, ["get", prefix + z]);
    return ["interpolate", ["exponential", 2], ["zoom"], ...stops];
  }
  function guLayers() {
    return [
      { id: "v2-gu-fill", type: "fill", source: "v2-gu", maxzoom: 13,
        paint: { "fill-color": ["get", "hex"], "fill-opacity": ["get", "fo"] } },
      { id: "v2-gu-glow", type: "line", source: "v2-gu", maxzoom: 13,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": ["get", "hex"], "line-opacity": 0.30,
                 "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 10],
                 "line-blur": 4 } },
      { id: "v2-gu-line", type: "line", source: "v2-gu", maxzoom: 14,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": ["get", "hex"], "line-opacity": 0.92,
                 "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.6, 14, 3] } },
    ];
  }
  function heatLayers() {
    return [
      { id: "v2-heat-glow", type: "circle", source: "v2-heat",
        paint: {
          "circle-color": ["get", "hex"],
          "circle-radius": radiusExpr("g"),
          "circle-blur": 0.85,
          "circle-opacity": ["min", 1, ["*", 1.5, ["get", "w"]]],
        } },
      { id: "v2-heat-core", type: "circle", source: "v2-heat",
        paint: {
          "circle-color": ["get", "hex"],
          "circle-radius": radiusExpr("c"),
          "circle-blur": 0.5,
          "circle-opacity": ["min", 1, ["*", 1.4, ["get", "w"]]],
        } },
    ];
  }

  // ---- OpenFreeMap Liberty style 가공 --------------------------------------
  const TEXT_ONLY_LABEL = (id) =>
    id.startsWith("label_") || id.startsWith("highway-name") || id.startsWith("water_name") ||
    id === "waterway_line_label";

  function koreanTextField(l) {
    // OpenFreeMap 기본은 "Latin\n한글" 2줄 — 한글만 남겨 지도·핀 라벨이 깔끔하게 읽히게.
    if (l.layout && l.layout["text-field"] && TEXT_ONLY_LABEL(l.id)) {
      l.layout["text-field"] = ["coalesce", ["get", "name:nonlatin"], ["get", "name"]];
    }
    return l;
  }
  function satSymbol(l) {
    koreanTextField(l);
    l.paint = Object.assign({}, l.paint, {
      "text-color": "#f7fbff",
      "text-halo-color": "rgba(7,13,20,.92)",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.4,
    });
    return l;
  }
  function isSatSymbol(l) {
    if (l["source-layer"] === "poi") return false;
    const id = l.id;
    return TEXT_ONLY_LABEL(id) || id.startsWith("road_shield") || id.startsWith("highway-shield") ||
      id === "airport";
  }
  function modBuilding3d(l) {
    return Object.assign({}, l, {
      minzoom: ZOOM_3D_MAP,
      paint: {
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 9],
        "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 9],
          0, "#cbb68f", 16, "#e2c88e", 40, "#f0bd6c", 90, "#f5a623"],
        "fill-extrusion-opacity": 0.88,
      },
    });
  }

  function buildStyle() {
    const style = JSON.parse(JSON.stringify(libStyle));
    style.sources["v2-sat"] = {
      type: "raster", tiles: [ESRI_TILE], tileSize: 256, maxzoom: 19,
      attribution: "Esri, Maxar, Earthstar Geographics",
    };
    style.sources["v2-gu"] = { type: "geojson", data: guGeoJson() };
    style.sources["v2-heat"] = { type: "geojson", data: heatGeoJson() };
    const heat = heatLayers();
    const gu = guLayers();

    if (mode === "sat") {
      // 위성: 실사 영상 바닥 + 한글 도로/라벨 투명 오버레이 + 열기.
      const kept = [];
      for (const raw of style.layers) {
        const l = JSON.parse(JSON.stringify(raw));
        if (l.type === "line") kept.push(l);
        else if (l.type === "symbol" && isSatSymbol(l)) kept.push(satSymbol(l));
      }
      const firstSym = kept.findIndex((l) => l.type === "symbol");
      const out = [{
        id: "v2-sat-layer", type: "raster", source: "v2-sat",
        paint: { "raster-opacity": 1, "raster-fade-duration": 0 },
      }].concat(gu);
      if (firstSym < 0) out.push(...heat, ...kept);
      else out.push(...kept.slice(0, firstSym), ...heat, ...kept.slice(firstSym));
      style.layers = out;
      return style;
    }

    // 일반: Liberty 2D + 3D 건물 + 구 경계/열기.
    const layers = [];
    for (const raw of style.layers) {
      let l = raw;
      if (l.id === "building-3d") l = modBuilding3d(l);
      else if (l.type === "symbol") l = koreanTextField(l);
      layers.push(l);
    }
    let wi = layers.findIndex((l) => l.id === "water");
    if (wi < 0) wi = 0;
    layers.splice(wi + 1, 0, ...gu);
    const firstSym = layers.findIndex((l) => l.type === "symbol");
    if (firstSym < 0) layers.push(...heat);
    else layers.splice(firstSym, 0, ...heat);
    style.layers = layers;
    return style;
  }

  function updateAttrib() {
    if (!attribEl) return;
    attribEl.textContent = mode === "sat"
      ? "© Esri World Imagery · © OpenFreeMap · OSM"
      : "© OpenFreeMap © OpenMapTiles · OpenStreetMap";
  }
  function updateToggle() {
    document.querySelectorAll("#mapMode button").forEach((b) =>
      b.classList.toggle("on", b.dataset.mode === mode));
  }
  function applyMode() {
    updateToggle();
    updateAttrib();
    if (!tileMap || !libStyle) return;
    if (styleApplied === mode) return;
    styleApplied = mode;
    try { tileMap.setStyle(buildStyle(), { diff: false }); } catch (e) { /* 다음 draw에서 재시도 */ styleApplied = null; }
    if (tilesReady) draw();
  }

  async function initTiles(container) {
    if (!window.maplibregl || !navigator.onLine) return; // fallback 유지
    const home = KriData.neighborhood(KriState.get().guCode);
    if (home) center = { lat: home.centroid.lat, lon: home.centroid.lon };
    try {
      const res = await fetch(LIBERTY_URL, { cache: "force-cache" });
      if (!res.ok) return;
      libStyle = await res.json();
    } catch (e) { libStyle = null; return; }
    if (!libStyle || !libStyle.layers) { libStyle = null; return; }
    mode = KriState.get().mapMode === "gen" ? "gen" : "sat";
    try {
      tileMap = new window.maplibregl.Map({
        container: container.querySelector("#tileMap"),
        style: buildStyle(),
        center: [center.lon, center.lat],
        zoom: mapZoom(),
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
      });
      styleApplied = mode;
    } catch (e) { tileMap = null; return; }
    tileMap.on("load", () => {
      tilesReady = true;
      container.querySelector("#mapAttrib").classList.add("open");
      updateAttrib();
      ensureTileSize();
      tileMap.resize();
      draw();
      requestAnimationFrame(() => { ensureTileSize(); draw(); });
    });
    tileMap.on("style.load", () => { if (tilesReady) draw(); });
    // 탭 전환·창 크기·회전으로 컨테이너가 보이거나 커지면 캔버스를 다시 맞춘다.
    if (window.ResizeObserver) {
      tileObs = new window.ResizeObserver(() => scheduleTileResize());
      tileObs.observe(container);
    }
    tileMap.on("resize", () => { if (tilesReady) draw(); });
    tileMap.on("error", () => {
      if (!tilesReady) { /* 스타일·타일 실패: 단색 fallback 유지 */ draw(); }
    });
  }

  // 라벨이 침범하면 안 되는 화면 요소(축척·컨트롤·카드·출처·알림) 영역.
  function reservedRects() {
    const cr = canvas.getBoundingClientRect();
    const rects = [];
    for (const sel of ["#scaleBar", "#mapControls", "#mapMode", "#mapAttrib.open", "#pinCard.open", "#mapNotice.open"]) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0) continue;
      rects.push({ x: b.left - cr.left - 4, y: b.top - cr.top - 4, w: b.width + 8, h: b.height + 8, sel });
    }
    return rects;
  }

  function collectPoints() {
    const gu = KriState.get().guCode;
    const pts = [];
    for (const h of KriData.hotspots()) {
      pts.push({ kind: "hotspot", id: h.id, name: h.name, lat: h.lat, lon: h.lon,
                 ref: h, priority: h.guCode === gu ? 100 : 60 });
    }
    for (const p of KriState.get().posts) {
      pts.push({ kind: "post", id: p.id, name: "내 글", lat: p.lat, lon: p.lon,
                 ref: p, priority: 90 });
    }
    // 동 이름은 확대했을 때만(500m가 화면에서 충분히 클 때) 표시한다.
    if (metersPerPixel <= 9) {
      for (const d of KriData.dongs()) {
        pts.push({ kind: "dong", id: "dong:" + d.guCode + ":" + d.name, name: d.name,
                   lat: d.lat, lon: d.lon, ref: d, priority: d.guCode === gu ? 40 : 20 });
      }
    }
    return pts;
  }

  // 줌 레벨별 마커 1줄 병합: 가까운 마커는 대표 1개 + 개수 배지로 합친다.
  function cluster(pts) {
    const r = canvas.getBoundingClientRect();
    const items = [];
    for (const p of pts) {
      const { x, y } = project(p.lat, p.lon);
      if (x < 20 || y < 20 || x > r.width - 20 || y > r.height - 20) continue;
      items.push({ ...p, x, y, count: 1, members: [p] });
    }
    items.sort((a, b) => b.priority - a.priority);
    const kept = [];
    for (const it of items) {
      const near = kept.find((k) => Math.hypot(k.x - it.x, k.y - it.y) < 52);
      if (near) { near.count += 1; near.members.push(it); }
      else kept.push(it);
    }
    return kept;
  }

  const hitRect = (a, b) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const hitCircle = (rect, cx, cy, r) => {
    const nx = Math.max(rect.x, Math.min(cx, rect.x + rect.w));
    const ny = Math.max(rect.y, Math.min(cy, rect.y + rect.h));
    return Math.hypot(cx - nx, cy - ny) < r;
  };

  // 옛 지도(v21.39)의 '구 이름 + 밀집 등급' 라벨을 캔버스에 이식.
  // 남구 홈처럼 동네 단위로 확대되기 전(mpp≥9)에만 띄워, 한눈에 어디가 번화가인지 감이 오게.
  function drawGradeLabels(reserved) {
    gradeRects = [];
    if (!tilesReady || metersPerPixel < 9) return;
    const r = canvas.getBoundingClientRect();
    const list = KriData.neighborhoods().map((n) => {
      const d = districtDensity(n);
      return { n, d, g: gradeOf(d) };
    }).sort((a, b) => b.d - a.d);
    for (const it of list) {
      const { x, y } = project(it.n.centroid.lat, it.n.centroid.lon);
      const nameFont = "800 12px sans-serif", gradeFont = "700 11px sans-serif";
      ctx.font = nameFont;
      const nw = ctx.measureText(it.n.name).width;
      ctx.font = gradeFont;
      const gw = ctx.measureText(" · " + it.g.label).width;
      const w = Math.ceil(nw + gw + 14), h = 22;
      const rect = { x: x - w / 2, y: y - h / 2, w, h, name: it.n.name };
      if (rect.x < 4 || rect.y < 4 || rect.x + w > r.width - 4 || rect.y + h > r.height - 4) continue;
      if (gradeRects.some((o) => hitRect(rect, o))) continue;
      if (reserved.some((o) => hitRect(rect, o))) continue;
      if (labelRects.some((o) => hitRect(rect, o))) continue;
      if (markers.some((m) => hitCircle(rect, m.x, m.y, 17))) continue;
      rect.grade = it.g.label;
      rect.hex = it.g.hex;
      gradeRects.push(rect);
      ctx.save();
      ctx.fillStyle = "rgba(10,18,25,.84)";
      roundRect(rect.x, rect.y, w, h, 8);
      ctx.fill();
      ctx.strokeStyle = it.g.hex;
      ctx.lineWidth = 1;
      roundRect(rect.x + 0.5, rect.y + 0.5, w - 1, h - 1, 7.5);
      ctx.stroke();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = nameFont;
      ctx.fillStyle = "#f2f7fa";
      ctx.fillText(it.n.name, rect.x + 7, rect.y + h / 2 + 0.5);
      ctx.font = gradeFont;
      ctx.fillStyle = it.g.text;
      ctx.fillText(" · " + it.g.label, rect.x + 7 + nw, rect.y + h / 2 + 0.5);
      ctx.restore();
    }
  }

  function draw() {
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    if (r.width === 0) return;
    // 저장된 지도 모드(위성/일반)가 바뀌면 style 교체·토글 표시를 맞춘다.
    const wantMode = KriState.get().mapMode === "gen" ? "gen" : "sat";
    if (wantMode !== mode) mode = wantMode;
    applyMode();
    ensureTileSize(); // 탭 복귀 등으로 보이게 된 직후에도 캔버스 크기를 맞춘다
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(r.width * dpr)) {
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    syncTiles(r);
    if (tilesReady) {
      ctx.clearRect(0, 0, r.width, r.height); // 실제 타일이 비쳐 보이게
    } else {
      ctx.fillStyle = "#e3eef3";              // 오프라인·실패 시 단색 fallback
      ctx.fillRect(0, 0, r.width, r.height);
    }

    // 동 점(배경): fallback일 때만. 선택 구는 진하게, 그 외는 옅게.
    const gu = KriState.get().guCode;
    for (const d of tilesReady ? [] : KriData.dongs()) {
      const { x, y } = project(d.lat, d.lon);
      if (x < 0 || y < 0 || x > r.width || y > r.height) continue;
      ctx.beginPath();
      ctx.arc(x, y, d.guCode === gu ? 2.4 : 1.6, 0, Math.PI * 2);
      ctx.fillStyle = d.guCode === gu ? "rgba(13,110,140,.55)" : "rgba(90,120,140,.30)";
      ctx.fill();
    }

    markers = cluster(collectPoints());
    labelRects = [];
    const reserved = reservedRects();
    drawGradeLabels(reserved); // 구 등급 라벨 먼저(핀 아래) — 겹치면 그리지 않는다

    // 핀 먼저, 라벨은 겹침 검사 후 한 줄만.
    for (const m of markers) drawPin(m);
    const byPriority = [...markers].sort((a, b) => b.priority - a.priority);
    for (const m of byPriority) drawLabel(m);

    updateScale();
    window.__kriDebug = { markers: markers.map((m) => ({ name: m.name, x: m.x, y: m.y, count: m.count })),
                          labelRects, gradeRects: gradeRects.map((g) => ({ name: g.name, grade: g.grade, x: g.x, y: g.y, w: g.w, h: g.h })),
                          mode, metersPerPixel, tilesReady, zoom: zoomFromMpp(),
                          pitch: tileMap && tilesReady ? tileMap.getPitch() : 0,
                          building3d: !!(tileMap && tilesReady && tileMap.getLayer && tileMap.getLayer("building-3d")),
                          heatOn: !!(tileMap && tilesReady && tileMap.getLayer && tileMap.getLayer("v2-heat-glow")),
                          guOn: !!(tileMap && tilesReady && tileMap.getLayer && tileMap.getLayer("v2-gu-fill")),
                          tilesLoaded: tileMap ? tileMap.loaded() : false,
                          tileCenter: tileMap ? tileMap.getCenter() : null,
                          tileZoom: tileMap ? tileMap.getZoom() : null };
  }

  function drawPin(m) {
    const isSel = selected && selected.id === m.id;
    // 상세 카드가 열리면 카드 뒤 핀은 옅게 해 가림을 완화한다(선택 핀 제외).
    const cardRect = reservedRects().find((o) => o.sel === "#pinCard.open");
    const behindCard = cardRect && !isSel &&
      m.x > cardRect.x && m.x < cardRect.x + cardRect.w &&
      m.y > cardRect.y && m.y < cardRect.y + cardRect.h;
    ctx.save();
    if (behindCard) ctx.globalAlpha = 0.3;
    ctx.shadowColor = "rgba(0,0,0,.45)";
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(m.x, m.y, isSel ? 15 : 13, 0, Math.PI * 2);
    const inGu = m.kind !== "hotspot" || m.ref.guCode === KriState.get().guCode;
    ctx.fillStyle = m.kind === "post" ? "#1d9e63" : m.kind === "dong" ? "#7d93a3"
      : inGu ? "#0d7ea8" : "#8fb8c9";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const glyph = m.count > 1 ? String(m.count) : m.kind === "post" ? "글" : m.kind === "dong" ? "동" : "★";
    ctx.fillText(glyph, m.x, m.y + 0.5);
    ctx.restore();
    m.r = 15;
  }

  function drawLabel(m) {
    ctx.font = "600 12px sans-serif";
    const w = ctx.measureText(m.name).width + 12;
    const h = 19;
    const candidates = [
      { x: m.x - w / 2, y: m.y + 17 },
      { x: m.x - w / 2, y: m.y - 17 - h },
      { x: m.x + 17, y: m.y - h / 2 },
      { x: m.x - 17 - w, y: m.y - h / 2 },
    ];
    const r = canvas.getBoundingClientRect();
    for (const c of candidates) {
      if (c.x < 2 || c.y < 2 || c.x + w > r.width - 2 || c.y + h > r.height - 2) continue;
      const rect = { x: c.x, y: c.y, w, h, name: m.name };
      const hitLabel = labelRects.some((o) => hitRect(rect, o));
      const hitGrade = gradeRects.some((o) => hitRect(rect, o));
      const hitPin = markers.some((o) => o !== m &&
        rect.x - 4 < o.x + 15 && o.x - 15 < rect.x + rect.w + 4 &&
        rect.y - 4 < o.y + 15 && o.y - 15 < rect.y + rect.h + 4);
      // 축척바·컨트롤·카드·출처·알림 영역은 라벨이 침범하지 않는다.
      const hitReserved = reservedRects().some((o) => hitRect(rect, o));
      if (hitLabel || hitGrade || hitPin || hitReserved) continue;
      labelRects.push(rect);
      // 위성/일반 어디서나 대비가 죽지 않게 흰 알약 + 선명한 테두리.
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,.35)";
      ctx.shadowBlur = 4;
      ctx.fillStyle = "rgba(255,255,255,.95)";
      roundRect(rect.x, rect.y, w, h, 6);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(13,60,80,.38)";
      ctx.lineWidth = 1;
      roundRect(rect.x + 0.5, rect.y + 0.5, w - 1, h - 1, 5.5);
      ctx.stroke();
      ctx.fillStyle = "#16232e";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.name, rect.x + w / 2, rect.y + h / 2 + 0.5);
      ctx.restore();
      return;
    }
    // 겹치지 않는 자리가 없으면 라벨을 숨긴다(겹침 0px² 원칙).
  }

  function roundRect(x, y, w, h, rad) {
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function updateScale() {
    // 500m 축척: 화면 폭에 맞게 100m/200m/500m/1km 중 고른다.
    const options = [100, 200, 500, 1000, 2000, 5000];
    let pick = options[options.length - 1];
    for (const m of options) {
      if (m / metersPerPixel >= 56) { pick = m; break; }
    }
    scaleLine.style.width = Math.round(pick / metersPerPixel) + "px";
    scaleText.textContent = pick >= 1000 ? (pick / 1000) + "km" : pick + "m";
  }

  function showNotice(text) {
    notice.textContent = text;
    notice.classList.add("open");
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.classList.remove("open"), 3200);
  }

  function openCard(marker) {
    selected = marker;
    const ref = marker.ref;
    let title, sub, body, anchors = [], bookmarkId = null;
    if (marker.kind === "hotspot") {
      title = ref.name;
      sub = ref.gu + (ref.dongName ? " " + ref.dongName : "") + " · " + ref.type;
      body = "이 동네 핫스팟입니다. 반경 약 " + ref.radiusM + "m.";
      anchors = ref.anchors || [];
      bookmarkId = ref.id;
    } else if (marker.kind === "post") {
      title = "내 글";
      sub = ref.gu + " " + ref.dong + " · " + ref.createdAt;
      body = ref.text;
    } else {
      title = ref.name;
      sub = "부산광역시 " + ref.gu;
      body = "이 동네 이야기는 수다 탭에서 나눠 보세요.";
    }
    if (marker.count > 1) {
      body += "\n이 핀에 " + marker.count + "곳이 모여 있습니다. 확대하면 나뉘어 보입니다.";
    }
    card.querySelector("h2").textContent = title;
    card.querySelector(".sub").textContent = sub;
    card.querySelector(".body").textContent = body;
    const anchorBox = card.querySelector(".anchors");
    anchorBox.innerHTML = "";
    for (const a of anchors) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = a;
      anchorBox.appendChild(chip);
    }
    const bm = card.querySelector("#cardBookmark");
    if (bookmarkId) {
      bm.style.display = "";
      bm.textContent = KriState.isBookmarked(bookmarkId) ? "★ 북마크" : "☆ 북마크";
      bm.classList.toggle("on", KriState.isBookmarked(bookmarkId));
      bm.onclick = () => {
        const on = KriState.toggleBookmark(bookmarkId);
        bm.textContent = on ? "★ 북마크" : "☆ 북마크";
        bm.classList.toggle("on", on);
      };
    } else {
      bm.style.display = "none";
      bm.onclick = null;
    }
    card.classList.add("open");
    // 축척은 카드와 겹치지 않게 카드 위로 올린다.
    document.getElementById("scaleBar").style.bottom = (card.offsetHeight + 20) + "px";
    draw();
  }

  function closeCard() {
    selected = null;
    card.classList.remove("open");
    document.getElementById("scaleBar").style.bottom = "12px";
    draw();
  }

  function focusOn(lat, lon, mpp) {
    center = { lat, lon };
    if (mpp) metersPerPixel = Math.min(60, Math.max(2.5, mpp));
    draw();
  }

  function focusGu(code) {
    const n = KriData.neighborhood(code);
    if (n) focusOn(n.centroid.lat, n.centroid.lon, 16);
  }

  function init(container) {
    container.innerHTML =
      '<div id="tileMap" aria-hidden="true"></div>' +
      '<canvas id="mapCanvas" aria-label="동네 지도"></canvas>' +
      '<div id="mapAttrib">© OpenFreeMap © OpenMapTiles · OpenStreetMap</div>' +
      '<div id="mapNotice" role="status"></div>' +
      '<div id="scaleBar"><span id="scaleText">500m</span><div id="scaleLine"></div></div>' +
      '<div id="mapMode" role="group" aria-label="지도 배경 선택">' +
      '  <button type="button" data-mode="sat" aria-label="위성 지도">위성</button>' +
      '  <button type="button" data-mode="gen" aria-label="일반 지도">일반</button>' +
      "</div>" +
      '<div id="mapControls">' +
      '  <button class="mapBtn" id="zoomIn" aria-label="지도 확대">+</button>' +
      '  <button class="mapBtn" id="zoomOut" aria-label="지도 축소">−</button>' +
      '  <button class="mapBtn" id="myLoc" aria-label="내 위치로 이동" style="font-size:15px">◎</button>' +
      "</div>" +
      '<div id="pinCard"><div class="cardHead"><h2></h2>' +
      '<div class="cardBtns"><button id="cardBookmark"></button>' +
      '<button id="cardClose" aria-label="카드 닫기">✕</button></div></div>' +
      '<div class="sub"></div><div class="body"></div>' +
      '<div class="anchors"></div></div>';
    canvas = container.querySelector("#mapCanvas");
    ctx = canvas.getContext("2d");
    card = container.querySelector("#pinCard");
    notice = container.querySelector("#mapNotice");
    scaleLine = container.querySelector("#scaleLine");
    scaleText = container.querySelector("#scaleText");
    attribEl = container.querySelector("#mapAttrib");
    mode = KriState.get().mapMode === "gen" ? "gen" : "sat";
    updateToggle();

    container.querySelectorAll("#mapMode button").forEach((b) => {
      b.onclick = () => KriState.setMapMode(b.dataset.mode);
    });
    card.querySelector("#cardClose").onclick = closeCard;
    container.querySelector("#zoomIn").onclick = () => { metersPerPixel = Math.max(2.5, metersPerPixel / 1.5); draw(); };
    container.querySelector("#zoomOut").onclick = () => { metersPerPixel = Math.min(60, metersPerPixel * 1.5); draw(); };
    container.querySelector("#myLoc").onclick = () => {
      if (!navigator.geolocation) { showNotice("이 기기에서는 위치를 확인할 수 없습니다."); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => focusOn(pos.coords.latitude, pos.coords.longitude, 6),
        () => showNotice("위치 권한이 없어 내 위치를 표시하지 못했습니다."),
        { timeout: 6000 }
      );
    };

    let drag = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY, moved: false };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) {
        const c = unproject(canvas.getBoundingClientRect().width / 2 - dx,
                            canvas.getBoundingClientRect().height / 2 - dy);
        center = c;
        drag.x = e.clientX; drag.y = e.clientY;
        draw();
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      if (drag && !drag.moved) {
        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        const hit = markers.find((m) => Math.hypot(m.x - x, m.y - y) <= 22);
        if (hit) openCard(hit); else closeCard();
      }
      drag = null;
    });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      metersPerPixel = Math.min(60, Math.max(2.5, metersPerPixel * (e.deltaY > 0 ? 1.18 : 0.85)));
      draw();
    }, { passive: false });

    window.addEventListener("resize", draw);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleTileResize(); });
    window.addEventListener("pageshow", scheduleTileResize);
    KriState.onChange(draw);
    initTiles(container);
    focusGu(KriState.get().guCode);
  }

  return { init, draw, focusOn, focusGu, setMode(m) { KriState.setMapMode(m); }, openCardById(id) {
    const m = markers.find((x) => x.id === id);
    if (m) openCard(m);
  } };
})();
