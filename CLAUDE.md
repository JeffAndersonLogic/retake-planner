# Retake Planner, Claude Code rules

A product of ANDERSONLOGIC ai (Jeff Anderson). Strategy and decisions live in the private
AndersonLogic-OS repository, `04_PRODUCTS/Retake-Planner/`. This repository holds the code only.

## Rules that must not be broken

- **This repository is public and GitHub Pages serves every file.** Never commit a question map
  (it is an answer key) or a Canvas export (it names students). `test/no-maps.test.js` fails on
  either. Tests and the demo use invented questions and invented students only.
- **The page reaches nothing.** Its Content-Security-Policy allows only its own scripts, styles,
  fonts and images. No fetch, no analytics, no third-party font or script, no `localStorage` for
  student data. The browser test proves the policy blocks a fetch.
- **The installed app's offline copy (`sw.js`, 1.6.0) keeps only the site's own files**, listed
  in its `FILES`, and answers only this site's GET requests. Never let it cache a student file, a
  map or anything from another host. A release that changes what the page loads, or its version,
  updates `FILES` and `VERSION` with it; `test/app.test.js` fails until they match. The policy
  allows `manifest-src 'self'` and `worker-src 'self'` for this and nothing more; `connect-src`
  stays `'none'`.
- **No inline `style=""` in generated markup**: the policy refuses it. Set sizes through
  `element.style`.
- **Escape every string that came from a file** before it reaches the page.
- **Canvas's score wins** over the key. A blank counts as missed; an unseen question does not count.
- **Projector safe** hides names and every question, answer, rationale and prompt.
- It reads results and never feeds a grade.
- **A retake prompt never carries a student's name or id**, only "Student N". The page writes the
  prompt; the teacher pastes it into their own AI. The page never contacts an AI. Copy & open
  Raina only copies the prompt and opens https://app.magicschool.ai/raina in a new tab.
- **Partner logos** (`assets/images/partners/`) are the owner's artwork, unedited, with their
  source in that folder's README.
- **Projector safe also hides the retake prompts**: they hold the test's questions and answers.
- **The Map Maker's tagging prompt carries the test's questions and nothing about any student**,
  and Projector safe hides the Map Maker. A map it saves is an answer key like any other.
- **Standards (Jeff, 2026-11-25):** a standard is tested when at least 2 questions assess it
  (`MIN_QUESTIONS`), and a student has shown it only when every one of its questions is right.
  Report both the class and each student, and say "shown on multiple choice", never more.
- Writing: no em dashes or en dashes in running prose.

## Brand

ANDERSONLOGIC ai, in the **memo profile** (Jeff, 2026-12-20, version 1.8.0): the look of the GCI
proposals, from AndersonLogic-OS `02_BRAND/Colors-and-Visual-Standards.md`. Tokens and the
measured contrast are at the top of `retake-planner.css`; copy from there and from the canonical
proposal, never from memory. Adaptations for a working tool, all Jeff's:

- **The title band shrinks** to one row once results are loaded (`body.has-results`, set in
  `stats()`), and the loaded-files panel shrinks to its files and buttons (1.8.1). The full band
  and panel show on the start screen. That alone cannot fit the heat map on a 1366 by 768
  laptop, so the moment results first appear the page moves to them (`draw()`), and never on a
  later redraw. The browser test proves five heat-map rows are on screen after loading.
- **Nothing is under 12px** (1.8.1): Cinzel capitals are a display face, and smaller they are
  the hardest text on the page to read. The printed student copy keeps its own look. Heat-map
  rows stay at 32px so a full class fits on the screen.
- **Buttons are in sentence case** (EB Garamond); Cinzel capitals are for small labels, table
  headings and the figures only.

**The original logo stays in the top bar** (Jeff, 2026-12-20): the mark and the wordmark image,
from `assets/images/brand/andersonlogic/`, cut from the original in AndersonLogic-OS
`02_BRAND/Logos/` (white and gold artwork, dark grounds only). The footer sets the wordmark as
text, `<span class="al-wordmark">ANDERSON<i>LOGIC</i> <span class="ai">ai</span></span>`, as in
the proposals. The app icons are built from the mark. Gold (`--gold`) and Gold
Deep are never text on a light surface; `--gold-ink` is.

## Tests

`npm test` (offline) and `npm run test:browser` (needs `npm i --no-save playwright-core`). Any check
used as evidence must be shown capable of failing; each test carries negative controls.
