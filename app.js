"use strict";

/* ===================== Character sets ===================== */
const SETS = [
  { id: "upper", name: "Großbuchstaben", items: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("") },
  { id: "lower", name: "Kleinbuchstaben", items: "abcdefghijklmnopqrstuvwxyz".split("") },
  { id: "umlaut", name: "Umlaute & ß", items: ["Ä", "Ö", "Ü", "ä", "ö", "ü", "ß"] },
  { id: "diph", name: "Doppellaute (Diphthonge)", items: ["au", "ei", "eu", "äu", "ai"] },
  { id: "groups", name: "Buchstabengruppen", items: ["ie", "ch", "sch", "ck", "qu", "sp", "st", "pf", "ng", "nk"] },
];
const DEFAULT_SETS = ["upper"];

/* ===================== Model parameters ===================== */
const ALPHA = 0.35;          // EWMA weight of the newest attempt
const FAST_MS = 1500;        // at or below: full speed credit
const SLOW_MS = 7000;        // at or above: minimum speed credit
const MIN_SPEED_CREDIT = 0.35;
const MAX_COUNTED_MS = 30000;
const NEW_ITEM_WEIGHT = 2.0;
const STORAGE_KEY = "lesetrainer.v1";

/* ===================== State / storage ===================== */
function freshState() {
  return { version: 1, settings: { sets: DEFAULT_SETS.slice() }, stats: {}, seq: 0, days: {} };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshState();
    const s = JSON.parse(raw);
    const base = freshState();
    return {
      ...base, ...s,
      settings: { ...base.settings, ...(s.settings || {}) },
      stats: s.stats || {}, days: s.days || {},
    };
  } catch (e) {
    return freshState();
  }
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage full / blocked */ }
}

let state = loadState();

/* ===================== Scoring ===================== */
// Score of one attempt in [0,1]: 0 if wrong; if correct, scaled by how fast it was.
function attemptScore(correct, ms) {
  if (!correct) return 0;
  if (ms <= FAST_MS) return 1;
  if (ms >= SLOW_MS) return MIN_SPEED_CREDIT;
  const t = (ms - FAST_MS) / (SLOW_MS - FAST_MS);
  return 1 - t * (1 - MIN_SPEED_CREDIT);
}

function statFor(item) {
  return state.stats[item];
}

// Confidence in [0,1], or null if never seen.
function confidence(item) {
  const st = statFor(item);
  if (!st || !st.n) return null;
  // Shrink towards 0.5 while there are only few observations.
  const certainty = 1 - Math.pow(0.6, st.n);
  return 0.5 + (st.mastery - 0.5) * certainty;
}

function record(item, correct, ms) {
  ms = Math.min(ms, MAX_COUNTED_MS);
  const score = attemptScore(correct, ms);
  const st = state.stats[item] || { n: 0, correct: 0, mastery: 0.5, avgMs: null, lastSeq: -1, recent: [] };
  st.mastery = st.n === 0 ? score : (1 - ALPHA) * st.mastery + ALPHA * score;
  st.n += 1;
  if (correct) st.correct += 1;
  if (correct) st.avgMs = st.avgMs == null ? ms : Math.round(0.7 * st.avgMs + 0.3 * ms);
  st.recent = (st.recent || []).concat(correct ? 1 : 0).slice(-10);
  state.seq += 1;
  st.lastSeq = state.seq;
  state.stats[item] = st;

  const day = new Date().toISOString().slice(0, 10);
  const d = state.days[day] || { n: 0, correct: 0 };
  d.n += 1; if (correct) d.correct += 1;
  state.days[day] = d;
  saveState();
}

/* ===================== Selection ===================== */
function activeItems() {
  const out = [];
  for (const set of SETS) {
    if (state.settings.sets.includes(set.id)) out.push(...set.items);
  }
  return [...new Set(out)];
}

function weightFor(item) {
  const st = statFor(item);
  if (!st || !st.n) return NEW_ITEM_WEIGHT;
  const c = confidence(item);
  // Uncertain items get much higher weight; well-known ones still appear occasionally.
  let w = 0.12 + 3.0 * Math.pow(1 - c, 2);
  // Spacing: an item not seen for a while gets a small boost.
  const since = state.seq - st.lastSeq;
  w += Math.min(since / 60, 0.4);
  return w;
}

let lastItems = [];
function pickNext() {
  const items = activeItems();
  if (items.length === 0) return null;
  let pool = items;
  if (items.length > 3) pool = items.filter((i) => !lastItems.includes(i));
  else if (items.length > 1) pool = items.filter((i) => i !== lastItems[lastItems.length - 1]);
  const weights = pool.map(weightFor);
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

/* ===================== UI ===================== */
const $ = (id) => document.getElementById(id);
const pauseScreen = $("pauseScreen");
const taskScreen = $("taskScreen");
const letterEl = $("letter");
const menu = $("menu");

let current = null;
let shownAt = 0;
let interrupted = false;
let lockUntil = 0;
let sessionCount = 0;
let sessionCorrect = 0;

function locked() { return performance.now() < lockUntil; }
function lock(ms) { lockUntil = performance.now() + ms; }

function updateSessionInfo() {
  $("sessionInfo").textContent = sessionCount ? `${sessionCorrect} / ${sessionCount}` : "";
}

function showPause(prevItem) {
  taskScreen.hidden = true;
  pauseScreen.hidden = false;
  if (prevItem) {
    $("pausePrev").hidden = false;
    $("pausePrevLetter").textContent = prevItem;
    $("pauseHint").textContent = "";
  } else {
    $("pausePrev").hidden = true;
    $("pauseHint").textContent = activeItems().length ? "Bereit?" : "Bitte im Menü Zeichen auswählen.";
  }
  lock(350);
}

function showTask() {
  const item = pickNext();
  if (!item) { openMenu("settings"); return; }
  current = item;
  lastItems = lastItems.concat(item).slice(-2);
  letterEl.textContent = item;
  letterEl.className = "letter letter-font" + (item.length >= 3 ? " len3" : item.length === 2 ? " len2" : "");
  pauseScreen.hidden = true;
  taskScreen.hidden = false;
  interrupted = false;
  lock(250);
  // Start timing when the letter is actually painted.
  requestAnimationFrame(() => requestAnimationFrame(() => { shownAt = performance.now(); }));
}

function mark(correct) {
  if (!current || locked() || taskScreen.hidden) return;
  const ms = performance.now() - shownAt;
  // If the app was in the background or the menu was opened, the time is meaningless:
  // count correctness but treat the time as slow-neutral.
  record(current, correct, interrupted ? SLOW_MS : ms);
  sessionCount += 1; if (correct) sessionCorrect += 1;
  updateSessionInfo();
  if (navigator.vibrate) navigator.vibrate(15);
  const prev = current;
  current = null;
  showPause(prev);
}

$("nextBtn").addEventListener("click", () => { if (!locked()) showTask(); });
$("rightBtn").addEventListener("click", () => mark(true));
$("wrongBtn").addEventListener("click", () => mark(false));

document.addEventListener("visibilitychange", () => { if (document.hidden) interrupted = true; });

// Keyboard support (desktop testing): Space/Enter = next, R/→ = right, F/← = wrong
document.addEventListener("keydown", (e) => {
  if (!menu.hidden) { if (e.key === "Escape") closeMenu(); return; }
  if (!pauseScreen.hidden && (e.key === " " || e.key === "Enter")) { e.preventDefault(); if (!locked()) showTask(); }
  else if (!taskScreen.hidden) {
    if (e.key === "r" || e.key === "ArrowRight") mark(true);
    if (e.key === "f" || e.key === "ArrowLeft") mark(false);
  }
});

/* ===================== Menu ===================== */
function openMenu(tab) {
  interrupted = true;
  menu.hidden = false;
  selectTab(tab || "stats");
}

function closeMenu() {
  menu.hidden = true;
  // If the selection changed and the current item is no longer active, go back to pause.
  if (!taskScreen.hidden && current && !activeItems().includes(current)) { current = null; showPause(null); }
  if (!pauseScreen.hidden && $("pausePrev").hidden) showPause(null);
}

function selectTab(tab) {
  document.querySelectorAll(".tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on);
  });
  $("tab-stats").hidden = tab !== "stats";
  $("tab-settings").hidden = tab !== "settings";
  if (tab === "stats") renderStats(); else renderSettings();
}

$("menuBtn").addEventListener("click", () => openMenu("stats"));
$("closeMenuBtn").addEventListener("click", closeMenu);
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
$("sortSelect").addEventListener("change", renderStats);

function confColor(c) {
  if (c == null) return "var(--cnone)";
  const idx = Math.max(0, Math.min(4, Math.floor(c * 5)));
  return `var(--c${idx})`;
}

function fmtSec(ms) { return ms == null ? "–" : (ms / 1000).toFixed(1).replace(".", ",") + " s"; }

function renderStats() {
  const allItems = [...new Set(SETS.flatMap((s) => s.items))];
  const seen = allItems.filter((i) => statFor(i) && statFor(i).n);
  const total = seen.reduce((a, i) => a + statFor(i).n, 0);
  const correct = seen.reduce((a, i) => a + statFor(i).correct, 0);
  const today = state.days[new Date().toISOString().slice(0, 10)] || { n: 0, correct: 0 };
  const active = activeItems();
  const secure = active.filter((i) => (confidence(i) ?? 0) >= 0.8).length;

  $("summary").innerHTML = `
    <div class="stat-box"><b>${today.n}</b><span>heute geübt</span></div>
    <div class="stat-box"><b>${total ? Math.round((100 * correct) / total) : 0}%</b><span>richtig (gesamt)</span></div>
    <div class="stat-box"><b>${secure}/${active.length}</b><span>sicher (aktiv)</span></div>`;

  const sort = $("sortSelect").value;
  const groups = $("statGroups");
  groups.innerHTML = "";
  for (const set of SETS) {
    const items = set.items.slice();
    const isActive = state.settings.sets.includes(set.id);
    const anySeen = items.some((i) => statFor(i) && statFor(i).n);
    if (!isActive && !anySeen) continue;
    if (sort === "conf") items.sort((a, b) => (confidence(a) ?? 0.5) - (confidence(b) ?? 0.5));
    else if (sort === "count") items.sort((a, b) => ((statFor(b) || {}).n || 0) - ((statFor(a) || {}).n || 0));

    const title = document.createElement("div");
    title.className = "group-title";
    title.innerHTML = `<span></span><small>${isActive ? "aktiv" : "nicht aktiv"}</small>`;
    title.firstChild.textContent = set.name;
    groups.appendChild(title);

    const grid = document.createElement("div");
    grid.className = "grid";
    for (const item of items) {
      const st = statFor(item);
      const c = confidence(item);
      const tile = document.createElement("div");
      tile.className = "tile" + (isActive ? "" : " disabled");
      const meta = st && st.n
        ? `${Math.round(c * 100)}% · ${st.correct}/${st.n}<br>⌀ ${fmtSec(st.avgMs)}`
        : "neu<br>&nbsp;";
      tile.innerHTML = `<span class="ch letter-font"></span><span class="meta">${meta}</span>` +
        `<span class="bar" style="background:${confColor(c)}"></span>`;
      tile.querySelector(".ch").textContent = item;
      tile.title = st && st.n ? `Letzte Versuche: ${st.recent.map((x) => (x ? "✓" : "✗")).join(" ")}` : "noch nicht geübt";
      grid.appendChild(tile);
    }
    groups.appendChild(grid);
  }
}

function renderSettings() {
  const list = $("setList");
  list.innerHTML = "";
  for (const set of SETS) {
    const label = document.createElement("label");
    label.className = "set-item";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = state.settings.sets.includes(set.id);
    cb.addEventListener("change", () => {
      const sets = new Set(state.settings.sets);
      if (cb.checked) sets.add(set.id); else sets.delete(set.id);
      state.settings.sets = SETS.map((s) => s.id).filter((id) => sets.has(id));
      saveState();
      $("setWarn").hidden = state.settings.sets.length > 0;
    });
    const text = document.createElement("div");
    text.innerHTML = `<span class="set-name"></span><span class="set-preview letter-font"></span>`;
    text.querySelector(".set-name").textContent = set.name;
    text.querySelector(".set-preview").textContent = set.items.join(" ");
    label.append(cb, text);
    list.appendChild(label);
  }
  $("setWarn").hidden = state.settings.sets.length > 0;
}

$("resetStatsBtn").addEventListener("click", () => {
  if (!confirm("Gesamte Statistik löschen? Die Einstellungen bleiben erhalten.")) return;
  state.stats = {}; state.seq = 0; state.days = {};
  sessionCount = sessionCorrect = 0; updateSessionInfo();
  saveState();
  selectTab("stats");
});

$("resetAllBtn").addEventListener("click", () => {
  if (!confirm("Alle Daten und Einstellungen löschen?")) return;
  try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  state = freshState();
  sessionCount = sessionCorrect = 0; updateSessionInfo();
  lastItems = [];
  current = null;
  saveState();
  menu.hidden = true;
  showPause(null);
});

/* ===================== Start ===================== */
showPause(null);
updateSessionInfo();
