"use strict";

/* ===================== Character sets ===================== */
const SETS = [
  { id: "upper", name: "Großbuchstaben", items: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("") },
  { id: "lower", name: "Kleinbuchstaben", items: "abcdefghijklmnopqrstuvwxyz".split("") },
  { id: "umlaut", name: "Umlaute & ß", items: ["Ä", "Ö", "Ü", "ä", "ö", "ü", "ß"] },
  { id: "diph", name: "Doppellaute & qu", items: ["au", "ei", "eu", "äu", "ai", "qu"] },
  { id: "groups", name: "Buchstabengruppen", items: ["ie", "ch", "sch", "ck", "sp", "st", "pf", "ng", "nk"] },
];
/* ===================== Fonts ===================== */
const FONTS = [
  { id: "gs", name: "Grundschrift (kräftig)", family: '"Grundschrift"', weight: 700,
    desc: "Deutsche Grundschul-Druckschrift (Christian Urff): l mit Bogen unten, rundes a ohne Schwung, I ohne Querstriche." },
  { id: "gs-light", name: "Grundschrift (dünn)", family: '"Grundschrift"', weight: 400,
    desc: "Wie oben, mit dünnerem Strich." },
  { id: "abeezee", name: "ABeeZee", family: '"ABeeZee"', weight: 400,
    desc: "Kinder-Lernschrift von Anja Meiners: l mit Bogen, rundes a, etwas kräftiger und breiter." },
  { id: "andika", name: "Andika", family: '"Andika"', weight: 400, feat: '"cv39" 1',
    desc: "Leselernschrift von SIL, hier mit l mit Bogen. Das a hat einen kleinen Schwung, das I Querstriche." },
  { id: "atkinson", name: "Atkinson Hyperlegible", family: '"Atkinson Hyperlegible Next"', weight: 500,
    desc: "Besonders gut unterscheidbare Buchschrift: zweistöckiges a wie in Büchern, l mit Bogen, I mit Querstrichen." },
];
const DEFAULT_FONT = "gs";
const FONT_SAMPLE = "I l a ä g A ß";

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
const SAFE = 0.8;            // confidence from which a letter counts as "sicher"
const FALLBACK_SAFE = 4;     // learning mode without safe letters: use this many best-known ones

/* ===================== State / storage ===================== */
// state = { version: 2, activeId, profiles: [{ id, name, selected: [items], stats, seq, days }] }
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function newProfile(name) {
  return { id: newId(), name, selected: DEFAULT_SELECTED.slice(), stats: {}, seq: 0, days: {}, focus: defaultFocus(), font: DEFAULT_FONT, customSel: {}, words: [] };
}

function defaultFocus() { return { on: false, items: [], share: 0.6 }; }

function freshState() { return { version: 2, activeId: null, profiles: [] }; }

function migrate(s) {
  if (s && s.version === 2 && Array.isArray(s.profiles)) {
    for (const p of s.profiles) {
      p.focus = { ...defaultFocus(), ...(p.focus || {}) };
      if (!FONTS.some((f) => f.id === p.font)) p.font = DEFAULT_FONT;
      p.customSel = p.customSel || {};
      p.words = p.words || [];
    }
    return s;
  }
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

function focusActive() { const p = profile(); return !!p && p.focus.on && p.focus.items.length > 0; }
function focusItems() { const p = profile(); return p ? ALL_ITEMS.filter((i) => p.focus.items.includes(i)) : []; }
function isFocus(item) { const p = profile(); return !!p && p.focus.items.includes(item); }

// Letters mixed in between the focus letters: only safe ones from the normal selection.
// If there are none yet, fall back to the few best-known letters (or nothing).
function fillerItems() {
  const cand = activeItems().filter((i) => !isFocus(i));
  const safe = cand.filter((i) => (confidence(i) ?? 0) >= SAFE);
  if (safe.length) return { items: safe, fallback: false };
  const known = cand.filter((i) => confidence(i) != null && confidence(i) >= 0.5)
    .sort((a, b) => confidence(b) - confidence(a)).slice(0, FALLBACK_SAFE);
  return { items: known, fallback: true };
}

function weightedPick(pool) {
  const weights = pool.map(weightFor);
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

let lastItems = [];
function withoutRecent(items) {
  if (items.length > 3) return items.filter((i) => !lastItems.includes(i));
  if (items.length > 1) return items.filter((i) => i !== lastItems[lastItems.length - 1]);
  return items;
}

function pickNext() {
  if (focusActive()) {
    const last = lastItems[lastItems.length - 1];
    const focus = focusItems().filter((i) => i !== last);
    const filler = withoutRecent(fillerItems().items);
    const wantFocus = Math.random() < profile().focus.share;
    let pool = wantFocus ? focus : filler;
    if (!pool.length) pool = wantFocus ? filler : focus;
    if (!pool.length) pool = focusItems(); // single focus letter and nothing else
    return weightedPick(pool);
  }
  const items = activeItems();
  if (items.length === 0) return null;
  return weightedPick(withoutRecent(items));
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

function applyFont() {
  const p = profile();
  const f = FONTS.find((x) => x.id === (p && p.font)) || FONTS[0];
  const root = document.documentElement.style;
  root.setProperty("--letter-font", f.family);
  root.setProperty("--letter-weight", f.weight);
  root.setProperty("--letter-feat", f.feat || "normal");
}

function updateTopbar() {
  applyFont();
  const p = profile();
  $("childName").textContent = p ? p.name : "";
  $("sessionInfo").textContent = sessionCount ? `${sessionCorrect} / ${sessionCount}` : "";
  const badge = $("focusBadge");
  badge.hidden = !focusActive();
  if (focusActive()) badge.textContent = "★ " + focusItems().join(" ");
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
    $("pauseHint").textContent = !activeItems().length && !focusActive()
      ? "Bitte im Menü Zeichen auswählen."
      : (p ? `Bereit, ${p.name}?` : "Bereit?") + (focusActive() ? `\nNeu: ${focusItems().join(" ")}` : "");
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

function mark(correct, at) {
  if (!current || locked() || taskScreen.hidden) return;
  const ms = (at ?? performance.now()) - shownAt;
  // If the app was in the background or the menu was opened, the time is meaningless:
  // count correctness but treat the time as slow.
  record(current, correct, interrupted ? SLOW_MS : ms);
  sessionCount += 1; if (correct) sessionCorrect += 1;
  updateTopbar();
  if (correct && navigator.vibrate) navigator.vibrate(15);
  const prev = current;
  current = null;
  showPause(prev);
}

$("nextBtn").addEventListener("click", () => { if (!locked()) showTask(); });
// One discreet button: short tap = correct, hold for HOLD_MS = wrong.
// The response time is taken at the moment the finger goes down.
const HOLD_MS = 250;
const markBtn = $("markBtn");
// The hold-progress fill takes its duration from HOLD_MS (single source of truth).
$("markFill").style.setProperty("--hold-ms", HOLD_MS + "ms");
let press = null; // { id, t, timer }

function endPress() {
  if (press) clearTimeout(press.timer);
  press = null;
  markBtn.classList.remove("holding");
}

markBtn.addEventListener("pointerdown", (e) => {
  if (press || locked()) return;
  e.preventDefault();
  try { markBtn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const t = performance.now();
  press = {
    id: e.pointerId, t,
    timer: setTimeout(() => {
      const at = press.t;
      endPress();
      if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
      mark(false, at);
    }, HOLD_MS),
  };
  markBtn.classList.add("holding");
});
markBtn.addEventListener("pointerup", (e) => {
  if (!press || e.pointerId !== press.id) return;
  const at = press.t;
  endPress();
  mark(true, at);
});
markBtn.addEventListener("pointercancel", endPress);
markBtn.addEventListener("contextmenu", (e) => e.preventDefault());

document.addEventListener("visibilitychange", () => { if (document.hidden) interrupted = true; });

// Keyboard support (desktop testing): Space/Enter = next, R/→ = right, F/← = wrong
document.addEventListener("keydown", (e) => {
  if (!profileScreen.hidden || !pickDialog.hidden || !wordScreen.hidden) return;
  if (!menu.hidden) { if (e.key === "Escape") closeMenu(); return; }
  if (!pauseScreen.hidden && (e.key === " " || e.key === "Enter")) { e.preventDefault(); if (!locked()) showTask(); }
  else if (!taskScreen.hidden) {
    if (e.key === "r" || e.key === "ArrowRight") mark(true);
    if (e.key === "f" || e.key === "ArrowLeft") mark(false);
  }
});

/* ===================== Word mode ===================== */
const wordScreen = $("wordScreen");
const wordText = $("wordText");
let mode = "letters";
let currentWord = "";

function updateModeBtn() {
  $("modeBtn").textContent = mode === "letters" ? "Wort" : "Abc";
  $("modeBtn").setAttribute("aria-label", mode === "letters" ? "Zum Wörter-Modus wechseln" : "Zurück zu den Buchstaben");
}

function setMode(m) {
  mode = m;
  updateModeBtn();
  endPress();
  if (m === "words") {
    interrupted = true;
    current = null;
    pauseScreen.hidden = true;
    taskScreen.hidden = true;
    wordScreen.hidden = false;
    $("sessionInfo").hidden = true;
    $("focusBadge").hidden = true;
    renderWord();
    if (!currentWord) openWordEditor();
  } else {
    closeWordEditor();
    wordScreen.hidden = true;
    $("sessionInfo").hidden = false;
    updateTopbar();
    showPause(null);
  }
}

// Render the word as large as possible on a single line.
function fitWord() {
  if (wordScreen.hidden || !currentWord) return;
  const stage = $("wordStage");
  const W = stage.clientWidth * 0.94;
  const H = stage.clientHeight * 0.8;
  wordText.style.fontSize = "100px";
  const w = wordText.scrollWidth || 1;
  const size = Math.max(16, Math.min((100 * W) / w, H / 1.2));
  wordText.style.fontSize = size + "px";
}

function renderWord() {
  wordText.textContent = currentWord;
  wordText.hidden = !currentWord;
  $("wordEmpty").hidden = !!currentWord;
  fitWord();
  // Re-fit once the selected font has actually loaded.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitWord);
}

function renderRecentWords() {
  const box = $("wordRecent");
  box.innerHTML = "";
  for (const w of profile() ? profile().words : []) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "letter-font";
    b.textContent = w;
    b.addEventListener("click", () => showWord(w));
    box.appendChild(b);
  }
}

function openWordEditor() {
  wordScreen.classList.add("editing");
  $("wordForm").hidden = false;
  $("wordInput").value = currentWord;
  renderRecentWords();
  $("wordInput").focus();
  fitWord();
}

function closeWordEditor() {
  wordScreen.classList.remove("editing");
  $("wordForm").hidden = true;
  $("wordInput").blur();
  fitWord();
}

function showWord(w) {
  w = w.trim().replace(/\s+/g, " ");
  if (w) {
    currentWord = w;
    const p = profile();
    if (p) { p.words = [w].concat(p.words.filter((x) => x !== w)).slice(0, 12); saveState(); }
  }
  closeWordEditor();
  renderWord();
}

$("modeBtn").addEventListener("click", () => setMode(mode === "letters" ? "words" : "letters"));
$("wordEditBtn").addEventListener("click", openWordEditor);
$("wordStage").addEventListener("click", () => { if ($("wordForm").hidden) openWordEditor(); else closeWordEditor(); });
$("wordForm").addEventListener("submit", (e) => { e.preventDefault(); showWord($("wordInput").value); });
window.addEventListener("resize", fitWord);
if (window.visualViewport) window.visualViewport.addEventListener("resize", fitWord);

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
  if (mode === "words") { renderWord(); renderRecentWords(); } else showPause(null);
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
  if (!taskScreen.hidden && current && !isSelected(current) && !isFocus(current)) { current = null; showPause(null); }
  if (!pauseScreen.hidden && $("pausePrev").hidden) showPause(null);
  updateTopbar();
  if (mode === "words") { $("focusBadge").hidden = true; renderWord(); }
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
$("focusBadge").addEventListener("click", () => {
  openMenu("settings");
  $("focusSection").scrollIntoView({ block: "start" });
});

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
    const anyFocus = items.some(isFocus);
    const anySeen = items.some((i) => statFor(i) && statFor(i).n);
    if (!nSel && !anySeen && !anyFocus) continue;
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
      tile.className = "tile" + (isSelected(item) || isFocus(item) ? "" : " disabled") + (isFocus(item) ? " focus" : "");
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
  $("statsFocusNote").hidden = !focusActive();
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
        const cur = set.items.filter(isSelected);
        // Remember the latest partial ("Auswahl") selection so it can be restored later.
        if (mode === "custom") p.customSel[set.id] = cur;
        if (b.dataset.m === "all") { setSelected(set.items, true); renderSettings(); }
        else if (b.dataset.m === "none") { setSelected(set.items, false); renderSettings(); }
        else openPicker({
          title: set.name, groups: [set],
          initial: mode === "custom" ? cur : (p.customSel[set.id] || cur),
          onDone: (sel) => {
            setSelected(set.items, false); setSelected(sel, true);
            if (sel.length > 0 && sel.length < set.items.length) p.customSel[set.id] = sel;
            saveState(); renderSettings();
          },
        });
      });
    });
    list.appendChild(box);
  }
  $("setWarn").hidden = activeItems().length > 0;
  renderFocus();
  renderFonts();
}

function renderFonts() {
  const p = profile();
  const list = $("fontList");
  list.innerHTML = "";
  for (const f of FONTS) {
    const label = document.createElement("label");
    label.className = "font-item" + (p.font === f.id ? " on" : "");
    const rb = document.createElement("input");
    rb.type = "radio"; rb.name = "font"; rb.checked = p.font === f.id;
    rb.addEventListener("change", () => { p.font = f.id; saveState(); applyFont(); renderFonts(); });
    const text = document.createElement("div");
    text.innerHTML = `<span class="fname"></span><span class="fsample"></span><span class="fdesc"></span>`;
    text.querySelector(".fname").textContent = f.name;
    const sample = text.querySelector(".fsample");
    sample.textContent = FONT_SAMPLE;
    sample.style.fontFamily = f.family + ", sans-serif";
    sample.style.fontWeight = f.weight;
    sample.style.fontFeatureSettings = f.feat || "normal";
    text.querySelector(".fdesc").textContent = f.desc;
    label.append(rb, text);
    list.appendChild(label);
  }
}

/* ----- Learning mode ("Neue Buchstaben lernen") ----- */
function renderFocus() {
  const f = profile().focus;
  const items = focusItems();
  $("focusToggle").checked = f.on;
  $("focusToggle").disabled = !items.length;
  $("focusCard").classList.toggle("on", focusActive());
  $("focusState").textContent = !items.length ? "erst Zeichen wählen" : f.on ? "aktiv" : "aus";

  const box = $("focusLetters");
  box.innerHTML = "";
  if (!items.length) box.innerHTML = `<p class="note">Noch keine Zeichen gewählt.</p>`;
  for (const item of items) {
    const st = statFor(item);
    const c = confidence(item);
    const done = c != null && c >= SAFE && st.n >= 6;
    const el = document.createElement("div");
    el.className = "focus-tile" + (done ? " done" : "");
    el.innerHTML = `<button class="ftx" aria-label="entfernen">✕</button><span class="ch letter-font"></span>
      <span class="meta">${st && st.n ? Math.round(c * 100) + " % · " + st.n + "×" : "neu"}</span>
      <span class="fbar"><i style="width:${c == null ? 0 : Math.round(c * 100)}%;background:${confColor(c)}"></i></span>
      ${done ? '<span class="done-tag">sicher ✓</span>' : ""}`;
    el.querySelector(".ch").textContent = item;
    el.querySelector(".ftx").addEventListener("click", () => {
      f.items = f.items.filter((x) => x !== item);
      if (!f.items.length) f.on = false;
      saveState(); renderFocus(); updateTopbar();
    });
    box.appendChild(el);
  }

  $("focusShare").value = Math.round(f.share * 100);
  $("focusShareVal").textContent = Math.round(f.share * 100) + " %";
  const filler = fillerItems();
  // A letter is never shown twice in a row, so a single focus letter gets share/(1+share).
  const effShare = items.length === 1 ? f.share / (1 + f.share) : f.share;
  const newPct = filler.items.length ? Math.round(effShare * 100) : 100;
  $("mixBar").querySelector(".mix-new").style.width = newPct + "%";
  $("mixBar").querySelector(".mix-safe").style.width = 100 - newPct + "%";

  let txt;
  if (!items.length) txt = "";
  else if (!filler.items.length) txt = "Es gibt noch keine sicheren Zeichen in der Auswahl – im Lernmodus werden nur die neuen Zeichen gezeigt.";
  else txt = `Ca. ${newPct} % neue Zeichen, dazwischen ${filler.fallback ? "(noch keine ganz sicheren – die bekanntesten)" : "nur sichere"}: ` + filler.items.join(" ");
  if (items.length === 1 && filler.items.length) txt += " (Ein Zeichen kommt nie zweimal direkt hintereinander.)";
  $("focusMix").textContent = txt;
}

$("focusToggle").addEventListener("change", () => {
  const f = profile().focus;
  f.on = $("focusToggle").checked && f.items.length > 0;
  saveState(); renderFocus(); updateTopbar();
});
$("focusShare").addEventListener("input", () => {
  profile().focus.share = Number($("focusShare").value) / 100;
  saveState(); renderFocus();
});
$("focusPickBtn").addEventListener("click", () => {
  openPicker({
    title: "Neue Zeichen wählen",
    groups: SETS,
    initial: focusItems(),
    showConfidence: true,
    onDone: (sel) => {
      const f = profile().focus;
      f.items = sel;
      f.on = sel.length > 0;
      setSelected(sel, true); // the new letters also join the normal practice selection
      renderSettings(); updateTopbar();
    },
  });
});
// Suggest: the least confident selected letters that have been practised, else new ones.
$("focusSuggestBtn").addEventListener("click", () => {
  const f = profile().focus;
  const cand = activeItems().filter((i) => !isFocus(i));
  const weak = cand.filter((i) => confidence(i) != null && confidence(i) < 0.6)
    .sort((a, b) => confidence(a) - confidence(b));
  const fresh = cand.filter((i) => confidence(i) == null);
  const want = Math.max(1, 3 - f.items.length);
  const add = weak.concat(fresh).slice(0, want);
  if (!add.length) { alert("Keine passenden Zeichen gefunden – alle ausgewählten Zeichen sind schon sicher. Über „Zeichen wählen…“ können auch andere Gruppen gewählt werden."); return; }
  f.items = ALL_ITEMS.filter((i) => f.items.includes(i) || add.includes(i));
  f.on = true;
  saveState(); renderFocus(); updateTopbar();
});

/* ----- Individual letter picker ----- */
// opts: { title, groups: [{name, items}], initial: [items], showConfidence, onDone(selectedItems) }
let picker = null;
let pickerSel = null;

function openPicker(opts) {
  picker = opts;
  pickerSel = new Set(opts.initial);
  $("pickTitle").textContent = opts.title;
  $("pickAll").hidden = !!opts.showConfidence;
  $("pickLegend").hidden = !opts.showConfidence;
  pickDialog.hidden = false;
  pickDialog.scrollTop = 0;
  renderPicker();
}

function pickerItems() { return picker.groups.flatMap((g) => g.items); }

function renderPicker() {
  const wrap = $("pickGrid");
  wrap.innerHTML = "";
  for (const g of picker.groups) {
    if (picker.groups.length > 1) {
      const h = document.createElement("div");
      h.className = "group-title";
      h.textContent = g.name;
      wrap.appendChild(h);
    }
    const grid = document.createElement("div");
    grid.className = "pick-grid";
    for (const i of g.items) {
      const b = document.createElement("button");
      b.className = "pick letter-font" + (pickerSel.has(i) ? " on" : "");
      b.textContent = i;
      b.setAttribute("aria-pressed", pickerSel.has(i));
      if (picker.showConfidence) {
        const bar = document.createElement("span");
        bar.className = "pbar";
        bar.style.background = confColor(confidence(i));
        b.appendChild(bar);
      }
      b.addEventListener("click", () => {
        if (pickerSel.has(i)) pickerSel.delete(i); else pickerSel.add(i);
        renderPicker();
      });
      grid.appendChild(b);
    }
    wrap.appendChild(grid);
  }
  $("pickCount").textContent = picker.showConfidence
    ? `${pickerSel.size} gewählt – am besten nur 1 bis 3 Zeichen auf einmal`
    : `${pickerSel.size}/${pickerItems().length} ausgewählt`;
}

$("pickAll").addEventListener("click", () => { pickerSel = new Set(pickerItems()); renderPicker(); });
$("pickNone").addEventListener("click", () => { pickerSel = new Set(); renderPicker(); });
$("pickCancel").addEventListener("click", () => { pickDialog.hidden = true; });
$("pickDone").addEventListener("click", () => {
  pickDialog.hidden = true;
  picker.onDone(ALL_ITEMS.filter((i) => pickerSel.has(i)));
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
updateModeBtn();
openProfiles();
