// data.js — data/clean.json 로드·검증, 읽기 전용 접근자. 화면 그리기·상태 변경 없음.
"use strict";
window.KriData = (() => {
  let raw = null;

  async function load() {
    const res = await fetch("data/clean.json?v=20270102b", { cache: "no-cache" });
    if (!res.ok) throw new Error("clean.json 로드 실패: HTTP " + res.status);
    raw = await res.json();
    if (!raw.meta || raw.meta.schema !== "kri-web-v2/clean@1") {
      throw new Error("clean.json 스키마가 kri-web-v2/clean@1이 아닙니다.");
    }
    for (const key of ["neighborhoods", "dongs", "hotspots", "aiProfiles"]) {
      if (!Array.isArray(raw[key])) throw new Error("clean.json에 " + key + " 배열이 없습니다.");
    }
    return raw;
  }

  const neighborhoods = () => raw.neighborhoods;
  const neighborhood = (code) => raw.neighborhoods.find((n) => n.code === code) || null;
  const dongs = () => raw.dongs;
  const dongsOf = (guCode) => raw.dongs.filter((d) => d.guCode === guCode);
  const hotspots = () => raw.hotspots;
  const hotspotsOf = (guCode) => raw.hotspots.filter((h) => h.guCode === guCode);
  const aiProfiles = () => raw.aiProfiles;
  const aiProfilesOf = (guCode) => raw.aiProfiles.filter((p) => p.guCode === guCode);
  const boundaries = () => raw.boundaries || { type: "FeatureCollection", features: [] };
  const meta = () => raw.meta;
  const sources = () => raw.sources || [];
  const pipeline = () => raw.pipeline || null;

  function search(query) {
    const q = query.trim();
    if (!q) return [];
    const out = [];
    for (const h of raw.hotspots) {
      if (h.name.includes(q)) out.push({ kind: "hotspot", label: h.name, sub: h.gu + " " + (h.dongName || ""), ref: h });
    }
    for (const d of raw.dongs) {
      if (d.name.includes(q)) out.push({ kind: "dong", label: d.name, sub: d.gu, ref: d });
    }
    for (const n of raw.neighborhoods) {
      if (n.name.includes(q)) out.push({ kind: "gu", label: n.name, sub: "부산광역시", ref: n });
    }
    return out.slice(0, 30);
  }

  return { load, neighborhoods, neighborhood, dongs, dongsOf, hotspots, hotspotsOf,
           aiProfiles, aiProfilesOf, boundaries, meta, sources, pipeline, search };
})();
