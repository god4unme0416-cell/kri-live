// ui.js — 상단 48px·하단 3탭 틀, 탭 전환. 데이터 로드·도메인 판정 없음(조립만).
"use strict";
(async () => {
  const app = document.getElementById("app");
  try {
    await KriData.load();
  } catch (e) {
    const fatal = document.getElementById("fatal");
    fatal.style.display = "flex";
    fatal.textContent = "동네 데이터를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요. (" + e.message + ")";
    return;
  }

  app.innerHTML =
    '<header id="topbar">' +
    '  <select id="guSelect" aria-label="동네 선택"></select>' +
    '  <div id="searchWrap"><input id="searchInput" type="search" ' +
    '    placeholder="동네·핫스팟 검색" aria-label="동네·핫스팟 검색">' +
    '    <div id="searchResults"></div></div>' +
    "</header>" +
    '<main id="views">' +
    '  <section class="view" id="mapView"></section>' +
    '  <section class="view scrollView" id="feedView"></section>' +
    '  <section class="view scrollView" id="myView"></section>' +
    "</main>" +
    '<nav id="tabbar">' +
    '  <button class="tabBtn" data-tab="map"><span class="ico">◎</span>지도</button>' +
    '  <button class="tabBtn" data-tab="feed"><span class="ico">✎</span>수다</button>' +
    '  <button class="tabBtn" data-tab="my"><span class="ico">⌂</span>내 동네</button>' +
    "</nav>";
  const guSelect = document.getElementById("guSelect");
  for (const n of KriData.neighborhoods()) {
    const opt = document.createElement("option");
    opt.value = n.code;
    opt.textContent = n.name;
    guSelect.appendChild(opt);
  }
  guSelect.value = KriState.get().guCode;
  guSelect.onchange = () => {
    KriState.setGu(guSelect.value);
    KriMap.focusGu(guSelect.value);
  };

  const views = { map: "mapView", feed: "feedView", my: "myView" };
  function render() {
    const { tab } = KriState.get();
    for (const [key, id] of Object.entries(views)) {
      document.getElementById(id).classList.toggle("active", key === tab);
    }
    document.querySelectorAll(".tabBtn").forEach((b) =>
      b.classList.toggle("active", b.dataset.tab === tab));
    if (guSelect.value !== KriState.get().guCode) guSelect.value = KriState.get().guCode;
    if (tab === "map") KriMap.draw();
    if (tab === "feed") KriCommunity.renderFeed(document.getElementById("feedView"));
    if (tab === "my") KriCommunity.renderMyDong(document.getElementById("myView"), goHotspot);
  }

  function goHotspot(id) {
    const h = KriData.hotspots().find((x) => x.id === id);
    if (!h) return;
    KriState.setGu(h.guCode);
    KriState.setTab("map");
    KriMap.focusOn(h.lat, h.lon, 7);
    KriMap.openCardById(id);
  }

  document.querySelectorAll(".tabBtn").forEach((b) => {
    b.onclick = () => KriState.setTab(b.dataset.tab);
  });

  // 검색: 동네·핫스팟·구. 결과 클릭 시 지도로 이동한다.
  const input = document.getElementById("searchInput");
  const results = document.getElementById("searchResults");
  input.oninput = () => {
    const found = KriData.search(input.value);
    results.innerHTML = "";
    results.classList.toggle("open", found.length > 0);
    for (const item of found) {
      const btn = document.createElement("button");
      btn.className = "searchItem";
      btn.innerHTML = "<span></span><small></small>";
      btn.querySelector("span").textContent = item.label;
      btn.querySelector("small").textContent = item.sub;
      btn.onclick = () => {
        results.classList.remove("open");
        input.value = "";
        KriState.setTab("map");
        if (item.kind === "gu") {
          KriState.setGu(item.ref.code);
          KriMap.focusGu(item.ref.code);
        } else if (item.kind === "hotspot") {
          goHotspot(item.ref.id);
        } else {
          KriState.setGu(item.ref.guCode);
          KriMap.focusOn(item.ref.lat, item.ref.lon, 6);
        }
      };
      results.appendChild(btn);
    }
  };
  document.addEventListener("click", (e) => {
    if (!document.getElementById("searchWrap").contains(e.target)) {
      results.classList.remove("open");
    }
  });

  KriMap.init(document.getElementById("mapView"));
  KriState.onChange(render);
  render();
})();
