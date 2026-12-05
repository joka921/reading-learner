# Buchstaben-Lesetrainer

A small, mobile-first web app (plain HTML/CSS/JS, no server, no build step) for practising letter reading with a child.

**Live:** https://joka921.github.io/reading-learner/

## How it works
- A single large letter is shown; the child reads it aloud.
- The adult marks the answer with one discreet, caption-less bar at the bottom (almost background colour, so the child barely notices it): **short tap = correct**, **hold for a quarter second = wrong** (a faint fill shows the hold progress; the phone vibrates on "wrong").
- After every marking (and at the start) a neutral pause screen appears, so the adult can comment without time pressure. Tap **Weiter** for the next letter.
- Letters are chosen adaptively: each attempt gets a score (0 if wrong; if correct, 1 when marked within 1.5 s, falling to 0.35 at ≥ 7 s). A per-letter exponential moving average of this score is the *confidence*. Letters with low confidence are drawn much more often; well-known letters still appear occasionally, and letters not seen for a while get a small boost.
- Child profiles: at start-up you pick (or create, rename, delete) a child; each child has its own selection and statistics. Switch via Menu → Einstellungen.
- Learning mode ("Neue Buchstaben lernen", in Einstellungen): pick 1–3 new or difficult characters (or let the app suggest the weakest ones). They are shown in a configurable share of turns (30–80 %, default 60 %); all other turns use only *safe* characters (confidence ≥ 80 %) from the normal selection, so the attention stays on the new ones. Each new character shows its progress and is marked "sicher ✓" once learned. A ★ badge in the top bar shows that the mode is active.
- Menu (☰): statistics per letter (confidence, correct/total, average time) and settings (character sets: capitals, lowercase, umlauts & ß, diphthongs, letter groups), plus reset buttons.
- All data is stored in the browser's `localStorage` only.

- Word mode (small **Wort** button at the top, next to the menu): the adult types a word (✎ or tap on the screen opens the text box), which is shown as large as possible on a single line in the selected font. Recently used words can be reopened with one tap. **Abc** switches back to letters.
- In the settings, "Auswahl…" remembers the last custom selection of a category, even after switching to "Alle" or "Keine" in between.

Keyboard (desktop): Space/Enter = next, → or R = correct, ← or F = wrong.

## Fonts
Selectable per child (Menu → Einstellungen → Schrift). All fonts are bundled in `fonts/`:

| Font | License | Notes |
|---|---|---|
| [Grundschrift](https://fontlibrary.org/en/font/grundschrift) by Christian Urff (default, bold or regular) | CC BY 3.0 | German primary-school print style: *l* with tail, round *a*, plain *I*. Subset + WOFF2. |
| [ABeeZee](https://github.com/googlefonts/abeezee) by Anja Meiners | OFL | Children's learning font: *l* with tail, round *a*. Unmodified. |
| [Andika](https://software.sil.org/andika/) by SIL | OFL | Uses OpenType feature `cv39` (tailed *l*). Unmodified. |
| [Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) | OFL | Book-style double-storey *a*. Instanced at weight 500, subset + WOFF2. |
