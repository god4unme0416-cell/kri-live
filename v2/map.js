// map.js — 지도 렌더, 마커 병합(겹침 0px²), 핀 카드. 피드·통계 없음.
// 배경은 MapLibre GL + OpenFreeMap(Liberty, 키 불필요) 실제 타일,
// 오프라인·타일 실패 시 단색 배경 + 동 점 fallback. 추정 수치 없음.
"use strict";
window.KriMap = (() => {
  let canvas, ctx, card, notice, scaleLine, scaleText;
  let center = { lat: 35.145, lon: 129.09 }; // 남구 부근
  let metersPerPixel = 14;                    // 줌: 작을수록 확대
  let markers = [];                           // 화면에 그려진 마커(병합 후)
  let labelRects = [];
  let selected = null;
  let noticeTimer = null;
  let tileMap = null;        // MapLibre 인스턴스(없으면 fallback)
  let tilesReady = false;    // 실제 타일 표시 중인가
  let tileObs = null;        // 지도 컨테이너 크기 감시
  let tileResizeRaf = 0;     // resize 예약(rAF 1회로 합침)

  // 웹 메르카토르 투영: 타일 지도와 핀 좌표를 정확히 맞춘다.
  const zoomFromMpp = () =>
    Math.log2((156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / metersPerPixel);
  const worldSize = () => 256 * Math.pow(2, zoomFromMpp());
  const worldX = (lon) => ((lon + 180) / 360) * worldSize();
  const worldY = (lat) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldSize();
  };

  function project(lat, lon) {
    const r = canvas.getBoundingClientRect();
    return {
      x: r.width / 2 + (worldX(lon) - worldX(center.lon)),
      y: r.height / 2 + (worldY(lat) - worldY(center.lat)),
    };
  }
  function unproject(x, y) {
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
    tileMap.jumpTo({ center: [center.lon, center.lat], zoom: zoomFromMpp() });
  }

  function initTiles(container) {
    if (!window.maplibregl || !navigator.onLine) return; // fallback 유지
    const home = KriData.neighborhood(KriState.get().guCode);
    if (home) center = { lat: home.centroid.lat, lon: home.centroid.lon };
    try {
      tileMap = new window.maplibregl.Map({
        container: container.querySelector("#tileMap"),
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [center.lon, center.lat],
        zoom: zoomFromMpp(),
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
      });
    } catch (e) { tileMap = null; return; }
    tileMap.on("load", () => {
      tilesReady = true;
      container.querySelector("#mapAttrib").classList.add("open");
      ensureTileSize();
      tileMap.resize();
      draw();
      requestAnimationFrame(() => { ensureTileSize(); draw(); });
    });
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
    for (const sel of ["#scaleBar", "#mapControls", "#mapAttrib.open", "#pinCard.open", "#mapNotice.open"]) {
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

  function draw() {
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    if (r.width === 0) return;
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

    // 핀 먼저, 라벨은 겹침 검사 후 한 줄만.
    for (const m of markers) drawPin(m);
    const byPriority = [...markers].sort((a, b) => b.priority - a.priority);
    for (const m of byPriority) drawLabel(m);

    updateScale();
    window.__kriDebug = { markers: markers.map((m) => ({ name: m.name, x: m.x, y: m.y, count: m.count })),
                          labelRects, metersPerPixel, tilesReady, zoom: zoomFromMpp(),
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
    ctx.beginPath();
    ctx.arc(m.x, m.y, isSel ? 15 : 13, 0, Math.PI * 2);
    const inGu = m.kind !== "hotspot" || m.ref.guCode === KriState.get().guCode;
    ctx.fillStyle = m.kind === "post" ? "#1d9e63" : m.kind === "dong" ? "#7d93a3"
      : inGu ? "#0d7ea8" : "#8fb8c9";
    ctx.fill();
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
      const hitLabel = labelRects.some((o) =>
        rect.x < o.x + o.w && o.x < rect.x + rect.w && rect.y < o.y + o.h && o.y < rect.y + rect.h);
      const hitPin = markers.some((o) => o !== m &&
        rect.x - 4 < o.x + 15 && o.x - 15 < rect.x + rect.w + 4 &&
        rect.y - 4 < o.y + 15 && o.y - 15 < rect.y + rect.h + 4);
      // 축척바·컨트롤·카드·출처·알림 영역은 라벨이 침범하지 않는다.
      const hitReserved = reservedRects().some((o) =>
        rect.x < o.x + o.w && o.x < rect.x + rect.w && rect.y < o.y + o.h && o.y < rect.y + rect.h);
      if (hitLabel || hitPin || hitReserved) continue;
      labelRects.push(rect);
      ctx.fillStyle = "rgba(255,255,255,.92)";
      roundRect(rect.x, rect.y, w, h, 6);
      ctx.fill();
      ctx.fillStyle = "#22384a";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.name, rect.x + w / 2, rect.y + h / 2 + 0.5);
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

  return { init, draw, focusOn, focusGu, openCardById(id) {
    const m = markers.find((x) => x.id === id);
    if (m) openCard(m);
  } };
})();
