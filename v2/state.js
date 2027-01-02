// state.js — 선택 동네·탭·북마크·내 글 상태와 저장. 데이터 가공·DOM 없음.
"use strict";
window.KriState = (() => {
  const KEY = "kri-v2-state";
  const defaults = { guCode: "21070", tab: "map", mapMode: "sat", bookmarks: [], posts: [] };
  let s = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved && typeof saved === "object") s = { ...defaults, ...saved };
  } catch (e) { /* 저장값이 깨졌으면 기본값으로 시작 */ }

  const listeners = [];
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* 저장 실패해도 화면은 계속 */ }
  }
  function emit() { for (const fn of listeners) fn(s); }
  function onChange(fn) { listeners.push(fn); }

  return {
    get: () => s,
    onChange,
    setGu(code) { if (s.guCode !== code) { s.guCode = code; save(); emit(); } },
    setTab(tab) { if (s.tab !== tab) { s.tab = tab; save(); emit(); } },
    setMapMode(mode) { if (mode !== "sat" && mode !== "gen") return; if (s.mapMode !== mode) { s.mapMode = mode; save(); emit(); } },
    toggleBookmark(id) {
      const i = s.bookmarks.indexOf(id);
      if (i >= 0) s.bookmarks.splice(i, 1); else s.bookmarks.push(id);
      save(); emit();
      return i < 0;
    },
    isBookmarked: (id) => s.bookmarks.includes(id),
    addPost(post) { s.posts.unshift(post); save(); emit(); },
  };
})();
