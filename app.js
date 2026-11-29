"use strict";

/* ===================== Character sets ===================== */
const SETS = [
  { id: "upper", name: "Großbuchstaben", items: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("") },
  { id: "lower", name: "Kleinbuchstaben", items: "abcdefghijklmnopqrstuvwxyz".split("") },
  { id: "umlaut", name: "Umlaute & ß", items: ["Ä", "Ö", "Ü", "ä", "ö", "ü", "ß"] },
  { id: "diph", name: "Doppellaute & qu", items: ["au", "ei", "eu", "äu", "ai", "qu"] },
  { id: "groups", name: "Buchstabengruppen", items: ["ie", "ch", "sch", "ck", "sp", "st", "pf", "ng", "nk"] },
];
const ALL_ITEMS = SETS.flatMap((s) => s.items);
const DEFAULT_SELECTED = SETS[0].items.slice();

/* ===================== Model parameters ===================== */
const ALPHA = 0.35;          // EWMA weight of the newest attempt
const FAST_MS = 1500;        // at or below: full speed credit
const SLOW_MS = 7000;        // at or above: minimum speed credit
const MIN_SPEED_CREDIT = 0.35;
const MAX_COUNTED_MS = 30000;
const NEW_ITEM_WEIGHT = 2.0;
const STORAGE_KEY = "lesetrainer.v1";

/* ===================== State / storage ===================== */
// state = { version: 2, activeId, profiles: [{ id, name, selected: [items], stats, seq, days }] }
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function newProfile(name) {
  return { id: newId(), name, selected: DEFAULT_SELECTED.slice(), stats: {}, seq: 0, days: {} };
}

function freshState() { return { version: 2, activeId: null, profiles: [] }; }

function migrate(s) {
  if (s && s.version === 2 && Array.isArray(s.profiles)) return s;
  // v1: single anonymous profile with set-level selection
  if (s && s.version === 1) {
    const p = newProfile("Kind 1");
    const sets = (s.settings && s.settings.sets) || ["upper"];
    p.selected = SETS.filter((x) => sets.includes(x.id)).flatMap((x) => x.items);
    p.stats = s.stats || {}; p.seq = s.seq || 0; p.days = s.days || {};
    return { version: 2, activeId: null, profiles: [p] };
  }
  return freshState();
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? migrate(JSON.parse(raw)) : freshState();
  } catch (e) {
    return freshState();
  }
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage full / blocked */ }
}

let state = loadState();
const profile = () => state.profiles.find((p) => p.id === state.activeId) || null;

/* ===================== Scoring ===================== */
// Score of one attempt in [0,1]: 0 if wrong; if correct, scaled by how fast it was.
function attemptScore(correct, ms) {
  if (!correct) return 0;
  if (ms <= FAST_MS) return 1;
  if (ms >= SLOW_MS) return MIN_SPEED_CREDIT;
  const t = (ms - FAST_MS) / (SLOW_MS - FAST_MS);
  return 1 - t * (1 - MIN_SPEED_CREDIT);
}

function statFor(item) { const p = profile(); return p ? p.stats[item] : undefined; }

// Confidence in [0,1], or null if never seen.
function confidence(item) {
  const st = statFor(item);
  if (!st || !st.n) return null;
  // Shrink towards 0.5 while there are only few observations.
  const certainty = 1 - Math.pow(0.6, st.n);
  return 0.5 + (st.mastery - 0.5) * certainty;
}

function record(item, correct, ms) {
  const p = profile();
  if (!p) return;
  ms = Math.min(ms, MAX_COUNTED_MS);
  const score = attemptScore(correct, ms);
  const st = p.stats[item] || { n: 0, correct: 0, mastery: 0.5, avgMs: null, lastSeq: -1, recent: [] };
  st.mastery = st.n === 0 ? score : (1 - ALPHA) * st.mastery + ALPHA * score;
  st.n += 1;
  if (correct) st.correct += 1;
  if (correct) st.avgMs = st.avgMs == null ? ms : Math.round(0.7 * st.avgMs + 0.3 * ms);
  st.recent = (st.recent || []).concat(correct ? 1 : 0).slice(-10);
  p.seq += 1;
  st.lastSeq = p.seq;
  p.stats[item] = st;

  const day = new Date().toISOString().slice(0, 10);
  const d = p.days[day] || { n: 0, correct: 0 };
  d.n += 1; if (correct) d.correct += 1;
  p.days[day] = d;
  saveState();
}

/* ===================== Selection ===================== */
function isSelected(item) { const p = profile(); return !!p && p.selected.includes(item); }

function activeItems() {
  const p = profile();
  if (!p) return [];
  return ALL_ITEMS.filter((i) => p.selected.includes(i));
}

function setSelected(items, on) {
  const p = profile();
  const sel = new Set(p.selected);
  for (const i of items) { if (on) sel.add(i); else sel.delete(i); }
  p.selected = ALL_ITEMS.filter((i) => sel.has(i));
  saveState();
}

function weightFor(item) {
  const st = statFor(item);
  if (!st || !st.n) return NEW_ITEM_WEIGHT;
  const c = confidence(item);
  // Uncertain items get much higher weight; well-known ones still appear occasionally.
  let w = 0.12 + 3.0 * Math.pow(1 - c, 2);
  // Spacing: an item not seen for a while gets a small boost.
  const since = profile().seq - st.lastSeq;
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

/* ===================== UI: training ===================== */
const $ = (id) => document.getElementById(id);
const pauseScreen = $("pauseScreen");
const taskScreen = $("taskScreen");
const letterEl = $("letter");
const menu = $("menu");
const profileScreen = $("profileScreen");
const pickDialog = $("pickDialog");

let current = null;
let shownAt = 0;
let interrupted = false;
let lockUntil = 0;
let sessionCount = 0;
let sessionCorrect = 0;

function locked() { return performance.now() < lockUntil; }
function lock(ms) { lockUntil = performance.now() + ms; }

function updateTopbar() {
  const p = profile();
  $("childName").textContent = p ? p.name : "";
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
    const p = profile();
    $("pauseHint").textContent = !activeItems().length
      ? "Bitte im Menü Zeichen auswählen."
      : p ? `Bereit, ${p.name}?` : "Bereit?";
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
  // count correctness but treat the time as slow.
  record(current, correct, interrupted ? SLOW_MS : ms);
  sessionCount += 1; if (correct) sessionCorrect += 1;
  updateTopbar();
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
  if (!profileScreen.hidden || !pickDialog.hidden) return;
  if (!menu.hidden) { if (e.key === "Escape") closeMenu(); return; }
  if (!pauseScreen.hidden && (e.key === " " || e.key === "Enter")) { e.preventDefault(); if (!locked()) showTask(); }
  else if (!taskScreen.hidden) {
    if (e.key === "r" || e.key === "ArrowRight") mark(true);
    if (e.key === "f" || e.key === "ArrowLeft") mark(false);
  }
});

/* ===================== Profiles ===================== */
let profileEditMode = false;

function openProfiles() {
  interrupted = true;
  menu.hidden = true;
  profileScreen.hidden = false;
  profileEditMode = false;
  renderProfiles();
}

function activateProfile(id) {
  state.activeId = id;
  saveState();
  sessionCount = sessionCorrect = 0;
  lastItems = [];
  current = null;
  profileScreen.hidden = true;
  updateTopbar();
  showPause(null);
}

function renderProfiles() {
  const list = $("profileList");
  list.innerHTML = "";
  const hasProfiles = state.profiles.length > 0;
  $("profileTitle").textContent = hasProfiles ? (profileEditMode ? "Kinder verwalten" : "Wer übt?") : "Erstes Kind anlegen";
  $("profileEditBtn").hidden = !hasProfiles;
  $("profileEditBtn").textContent = profileEditMode ? "Fertig" : "Bearbeiten";
  $("profileAddForm").hidden = hasProfiles && !profileEditMode;
  $("profileCloseBtn").hidden = !profile();

  for (const p of state.profiles) {
    const row = document.createElement("div");
    row.className = "profile-row" + (p.id === state.activeId ? " current" : "");
    const total = Object.values(p.stats).reduce((a, s) => a + (s.n || 0), 0);
    if (profileEditMode) {
      const input = document.createElement("input");
      input.type = "text"; input.value = p.name; input.maxLength = 30;
      input.setAttribute("aria-label", "Name");
      input.addEventListener("change", () => {
        const v = input.value.trim();
        if (v) { p.name = v; saveState(); updateTopbar(); } else input.value = p.name;
      });
      const del = document.createElement("button");
      del.className = "profile-del"; del.textContent = "Löschen";
      del.addEventListener("click", () => {
        if (!confirm(`„${p.name}“ mit allen Statistiken löschen?`)) return;
        state.profiles = state.profiles.filter((x) => x.id !== p.id);
        if (state.activeId === p.id) state.activeId = null;
        saveState();
        updateTopbar();
        if (!state.profiles.length) profileEditMode = false;
        renderProfiles();
      });
      row.append(input, del);
    } else {
      const btn = document.createElement("button");
      btn.className = "profile-pick";
      btn.innerHTML = `<span class="pname"></span><span class="pmeta">${total} Mal geübt · ${p.selected.length} Zeichen</span>`;
      btn.querySelector(".pname").textContent = p.name;
      btn.addEventListener("click", () => activateProfile(p.id));
      row.append(btn);
    }
    list.appendChild(row);
  }
}

$("profileEditBtn").addEventListener("click", () => { profileEditMode = !profileEditMode; renderProfiles(); });
$("profileCloseBtn").addEventListener("click", () => { profileScreen.hidden = true; });
$("profileAddForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("profileNameInput").value.trim();
  if (!name) return;
  const p = newProfile(name);
  state.profiles.push(p);
  saveState();
  $("profileNameInput").value = "";
  if (!profileEditMode) activateProfile(p.id); else renderProfiles();
});

/* ===================== Menu ===================== */
function openMenu(tab) {
  interrupted = true;
  menu.hidden = false;
  selectTab(tab || "stats");
}

function closeMenu() {
  menu.hidden = true;
  // If the current item is no longer selected, go back to the pause screen.
  if (!taskScreen.hidden && current && !isSelected(current)) { current = null; showPause(null); }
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
$("switchChildBtn").addEventListener("click", openProfiles);

function confColor(c) {
  if (c == null) return "var(--cnone)";
  const idx = Math.max(0, Math.min(4, Math.floor(c * 5)));
  return `var(--c${idx})`;
}

function fmtSec(ms) { return ms == null ? "–" : (ms / 1000).toFixed(1).replace(".", ",") + " s"; }

function renderStats() {
  const p = profile();
  $("statsChild").textContent = p.name;
  const seen = ALL_ITEMS.filter((i) => statFor(i) && statFor(i).n);
  const total = seen.reduce((a, i) => a + statFor(i).n, 0);
  const correct = seen.reduce((a, i) => a + statFor(i).correct, 0);
  const today = p.days[new Date().toISOString().slice(0, 10)] || { n: 0, correct: 0 };
  const active = activeItems();
  const secure = active.filter((i) => (confidence(i) ?? 0) >= 0.8).length;

  $("summary").innerHTML = `
    <div class="stat-box"><b>${today.n}</b><span>heute geübt</span></div>
    <div class="stat-box"><b>${total ? Math.round((100 * correct) / total) : 0}%</b><span>richtig (gesamt)</span></div>
    <div class="stat-box"><b>${secure}/${active.length}</b><span>sicher (ausgewählt)</span></div>`;

  const sort = $("sortSelect").value;
  const groups = $("statGroups");
  groups.innerHTML = "";
  for (const set of SETS) {
    const items = set.items.slice();
    const nSel = items.filter(isSelected).length;
    const anySeen = items.some((i) => statFor(i) && statFor(i).n);
    if (!nSel && !anySeen) continue;
    if (sort === "conf") items.sort((a, b) => (confidence(a) ?? 0.5) - (confidence(b) ?? 0.5));
    else if (sort === "count") items.sort((a, b) => ((statFor(b) || {}).n || 0) - ((statFor(a) || {}).n || 0));

    const title = document.createElement("div");
    title.className = "group-title";
    title.innerHTML = `<span></span><small>${nSel}/${items.length} ausgewählt</small>`;
    title.firstChild.textContent = set.name;
    groups.appendChild(title);

    const grid = document.createElement("div");
    grid.className = "grid";
    for (const item of items) {
      const st = statFor(item);
      const c = confidence(item);
      const tile = document.createElement("div");
      tile.className = "tile" + (isSelected(item) ? "" : " disabled");
      const meta = st && st.n
        ? `${Math.round(c * 100)}% · ${st.correct}/${st.n}<br>⌀ ${fmtSec(st.avgMs)}`
        : "neu<br>&nbsp;";
      tile.innerHTML = `<span class="ch letter-font"></span><span class="meta">${meta}</span>` +
        `<span class="bar" style="background:${confColor(c)}"></span>`;
      tile.querySelector(".ch").textContent = item;
      tile.title = (isSelected(item) ? "" : "(nicht ausgewählt) ") +
        (st && st.n ? `Letzte Versuche: ${st.recent.map((x) => (x ? "✓" : "✗")).join(" ")}` : "noch nicht geübt");
      grid.appendChild(tile);
    }
    groups.appendChild(grid);
  }
  if (!groups.children.length) groups.innerHTML = `<p class="note">Noch keine Zeichen ausgewählt.</p>`;
}

function renderSettings() {
  const p = profile();
  $("settingsChild").textContent = p.name;
  const list = $("setList");
  list.innerHTML = "";
  for (const set of SETS) {
    const nSel = set.items.filter(isSelected).length;
    const mode = nSel === 0 ? "none" : nSel === set.items.length ? "all" : "custom";
    const box = document.createElement("div");
    box.className = "set-item";
    box.innerHTML = `
      <div class="set-head"><span class="set-name"></span><small class="set-count">${nSel}/${set.items.length}</small></div>
      <div class="set-preview letter-font"></div>
      <div class="seg" role="group">
        <button data-m="all">Alle</button><button data-m="none">Keine</button><button data-m="custom">Auswahl…</button>
      </div>`;
    box.querySelector(".set-name").textContent = set.name;
    const prev = box.querySelector(".set-preview");
    for (const i of set.items) {
      const s = document.createElement("span");
      s.textContent = i;
      if (!isSelected(i)) s.className = "off";
      prev.append(s, " ");
    }
    box.querySelectorAll(".seg button").forEach((b) => {
      b.classList.toggle("on", b.dataset.m === mode);
      b.addEventListener("click", () => {
        if (b.dataset.m === "all") { setSelected(set.items, true); renderSettings(); }
        else if (b.dataset.m === "none") { setSelected(set.items, false); renderSettings(); }
        else openPicker(set);
      });
    });
    list.appendChild(box);
  }
  $("setWarn").hidden = activeItems().length > 0;
}

/* ----- Individual letter picker ----- */
let pickerSet = null;
let pickerSel = null;

function openPicker(set) {
  pickerSet = set;
  pickerSel = new Set(set.items.filter(isSelected)); // initialised with the current selection
  $("pickTitle").textContent = set.name;
  pickDialog.hidden = false;
  renderPicker();
}

function renderPicker() {
  const grid = $("pickGrid");
  grid.innerHTML = "";
  for (const i of pickerSet.items) {
    const b = document.createElement("button");
    b.className = "pick letter-font" + (pickerSel.has(i) ? " on" : "");
    b.textContent = i;
    b.setAttribute("aria-pressed", pickerSel.has(i));
    b.addEventListener("click", () => {
      if (pickerSel.has(i)) pickerSel.delete(i); else pickerSel.add(i);
      renderPicker();
    });
    grid.appendChild(b);
  }
  $("pickCount").textContent = `${pickerSel.size}/${pickerSet.items.length} ausgewählt`;
}

$("pickAll").addEventListener("click", () => { pickerSel = new Set(pickerSet.items); renderPicker(); });
$("pickNone").addEventListener("click", () => { pickerSel = new Set(); renderPicker(); });
$("pickCancel").addEventListener("click", () => { pickDialog.hidden = true; });
$("pickDone").addEventListener("click", () => {
  setSelected(pickerSet.items, false);
  setSelected([...pickerSel], true);
  pickDialog.hidden = true;
  renderSettings();
});

/* ----- Data ----- */
$("resetStatsBtn").addEventListener("click", () => {
  const p = profile();
  if (!confirm(`Statistik von „${p.name}“ löschen? Die Auswahl bleibt erhalten.`)) return;
  p.stats = {}; p.seq = 0; p.days = {};
  sessionCount = sessionCorrect = 0; updateTopbar();
  saveState();
  selectTab("stats");
});

$("resetAllBtn").addEventListener("click", () => {
  if (!confirm("Wirklich ALLE Daten löschen – alle Kinder, Statistiken und Einstellungen?")) return;
  try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  state = freshState();
  sessionCount = sessionCorrect = 0;
  lastItems = [];
  current = null;
  saveState();
  updateTopbar();
  menu.hidden = true;
  showPause(null);
  openProfiles();
});

/* ===================== Start ===================== */
showPause(null);
updateTopbar();
openProfiles();
