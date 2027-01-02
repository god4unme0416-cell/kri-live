// community.js — 수다 피드·글쓰기·신뢰 배지·AI 제외 규칙, 내 동네 요약. 지도·전역 상태 소유 없음.
"use strict";
window.KriCommunity = (() => {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // 신뢰 랭킹: 실제 주민만 대상. AI 동네지기는 isAi·trustRankExcluded로 제외한다.
  function trustMasters() {
    return []; // clean.json에 실제 주민 고수 데이터가 아직 없다. 지어내지 않는다.
  }

  function aiProfileHtml(p) {
    return '<div class="profile"><div class="avatar">' + esc(p.name.slice(0, 1)) + "</div><div>" +
      '<div class="name">' + esc(p.name) +
      ' <span class="badge ai">' + esc(p.badge) + "</span></div>" +
      '<div class="desc">' + esc(p.gu + " " + p.dong) + " · " + esc(p.place) + "</div>" +
      "</div></div>";
  }

  function renderFeed(container) {
    const gu = KriData.neighborhood(KriState.get().guCode);
    const posts = KriState.get().posts.filter((p) => p.guCode === gu.code);
    const aiHere = KriData.aiProfilesOf(gu.code);
    const masters = trustMasters();

    let html = '<div class="inner"><h1>' + esc(gu.name) + " 수다</h1>" +
      '<p class="lead">이웃들과 가볍게 이야기 나누고, 믿을 만한 동네 고수를 발견하는 광장입니다.</p>' +
      '<button id="writeBtn">＋ 글쓰기</button>';

    html += '<div class="card"><h2>동네 이야기</h2>';
    if (posts.length === 0) {
      html += '<p class="empty">아직 이 동네에 글이 없습니다. 첫 글을 써 보세요.</p>';
    } else {
      for (const p of posts) {
        html += '<div class="post"><div class="meta"><span class="badge me">나</span>' +
          "<span>" + esc(p.dong) + "</span><span>" + esc(p.createdAt) + "</span></div>" +
          '<div class="text">' + esc(p.text) + "</div></div>";
      }
    }
    html += "</div>";

    html += '<div class="card"><h2>동네 고수</h2>';
    if (masters.length === 0) {
      html += '<p class="empty">아직 신뢰 배지를 받은 실제 주민 고수가 없습니다. ' +
        "AI 동네지기는 신뢰 랭킹에서 제외됩니다.</p>";
    }
    html += "</div>";

    html += '<div class="card"><h2>AI 동네지기</h2>';
    if (aiHere.length === 0) {
      html += '<p class="empty">이 구에는 AI 동네지기가 없습니다. 다른 동네에서 활동 중입니다.</p>';
    } else {
      for (const p of aiHere) html += aiProfileHtml(p);
    }
    html += '<p class="sourceNote">AI 동네지기는 실제 주민이 아닙니다. ' +
      "신뢰 랭킹·대표글에서 제외됩니다.</p></div>";

    html += "</div>";
    container.innerHTML = html;
    container.querySelector("#writeBtn").onclick = () => openComposer(gu);
  }

  function openComposer(gu) {
    let sheet = document.getElementById("composer");
    if (!sheet) {
      sheet = document.createElement("div");
      sheet.id = "composer";
      document.body.appendChild(sheet);
    }
    const dongs = KriData.dongsOf(gu.code);
    sheet.innerHTML = '<div id="composerSheet"><h2>' + esc(gu.name) + "에 글쓰기</h2>" +
      '<select id="composerDong" aria-label="동 선택">' +
      dongs.map((d) => '<option value="' + esc(d.name) + '">' + esc(d.name) + "</option>").join("") +
      "</select>" +
      '<textarea id="composerText" placeholder="동네 이야기나 질문을 적어 보세요" maxlength="500"></textarea>' +
      '<div class="composerBtns"><button id="composerCancel">취소</button>' +
      '<button id="composerSave" disabled>올리기</button></div></div>';
    sheet.classList.add("open");
    const text = sheet.querySelector("#composerText");
    const save = sheet.querySelector("#composerSave");
    text.oninput = () => { save.disabled = text.value.trim().length === 0; };
    sheet.querySelector("#composerCancel").onclick = () => sheet.classList.remove("open");
    sheet.onclick = (e) => { if (e.target === sheet) sheet.classList.remove("open"); };
    save.onclick = () => {
      const dongName = sheet.querySelector("#composerDong").value;
      const dong = dongs.find((d) => d.name === dongName);
      const now = new Date();
      KriState.addPost({
        id: "post:" + now.getTime(),
        guCode: gu.code, gu: gu.name, dong: dongName,
        lat: dong ? dong.lat : gu.centroid.lat,
        lon: dong ? dong.lon : gu.centroid.lon,
        text: text.value.trim(),
        createdAt: now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") +
          "-" + String(now.getDate()).padStart(2, "0"),
      });
      sheet.classList.remove("open");
    };
    text.focus();
  }

  const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString("ko-KR"));

  function renderMyDong(container, onGoHotspot) {
    const gu = KriData.neighborhood(KriState.get().guCode);
    const bookmarks = KriState.get().bookmarks
      .map((id) => KriData.hotspots().find((h) => h.id === id))
      .filter(Boolean);
    const aiHere = KriData.aiProfilesOf(gu.code);

    let html = '<div class="inner"><h1>내 동네 · ' + esc(gu.fullName) + "</h1>" +
      '<p class="lead">실데이터만 보여 줍니다. 추정 수치는 넣지 않습니다.</p>';

    html += '<div class="card"><h2>동네 통계 요약</h2><div class="statGrid">' +
      stat(fmt(gu.population) + "명", "인구") +
      stat(fmt(gu.households) + "세대", "세대") +
      stat(gu.avgAge == null ? "—" : gu.avgAge + "세", "평균 연령") +
      stat(fmt(gu.businesses) + "개", "사업체") +
      stat(fmt(gu.workers) + "명", "종사자") +
      stat(gu.areaKm2 == null ? "—" : gu.areaKm2 + "km²", "면적") +
      "</div>" +
      '<p class="sourceNote">기준: ' + esc(gu.asOf) + " · 출처: " + esc(gu.source) + "</p></div>";

    html += '<div class="card"><h2>단골 고수</h2>' +
      '<p class="empty">아직 단골로 삼은 실제 주민 고수가 없습니다.</p>';
    if (aiHere.length > 0) {
      html += '<p class="sourceNote">이 동네 AI 동네지기(신뢰 랭킹 제외)</p>';
      for (const p of aiHere) html += aiProfileHtml(p);
    }
    html += "</div>";

    html += '<div class="card"><h2>북마크</h2>';
    if (bookmarks.length === 0) {
      html += '<p class="empty">북마크한 핫스팟이 없습니다. 지도에서 핀을 눌러 북마크해 보세요.</p>';
    } else {
      for (const h of bookmarks) {
        html += '<button class="bookmarkItem" data-hotspot="' + esc(h.id) + '"><span>' +
          esc(h.name) + "</span><small>" + esc(h.gu + " " + (h.dongName || "")) + "</small></button>";
      }
    }
    html += "</div></div>";
    container.innerHTML = html;
    container.querySelectorAll("[data-hotspot]").forEach((btn) => {
      btn.onclick = () => onGoHotspot(btn.getAttribute("data-hotspot"));
    });
  }

  function stat(v, k) {
    return '<div class="stat"><div class="v">' + esc(v) + '</div><div class="k">' + esc(k) + "</div></div>";
  }

  return { renderFeed, renderMyDong, trustMasters };
})();
