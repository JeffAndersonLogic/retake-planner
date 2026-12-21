/* Retake Planner engine, by ANDERSONLOGIC ai. Shared by the page and Node, with no
 * network, no storage and no provider of its own (Jeff, 2026-11-17).
 *
 * What it is for. A student who retakes a test, or writes test corrections, has
 * usually seen their test, so asking the same questions again measures whether they
 * remember the answer rather than whether they understand the idea. The Retake
 * Planner reads which questions each student missed, turns those into the learning
 * targets each student has not yet shown, and so lets a teacher write new questions
 * on those targets. It reads results; it does not grade, and nothing it shows feeds a
 * grade. Canvas holds every grade.
 *
 * Two files, both picked by the teacher on their own computer and read in the tab:
 *
 * 1. The Canvas export: New Quizzes, Reports, Student Analysis, Export CSV. Canvas
 *    does not publish the exact columns of that file and sources disagree on details
 *    (all attempts or the latest), so this reader does not depend on column names
 *    for the questions. It recognises the student columns by name, treats every other
 *    column as a possible question, and decides which question each one is by what
 *    students answered in it: every Unit 3 answer choice is unique across the quiz,
 *    so the choices students picked identify the question even if Canvas shuffled
 *    the order or the teacher's copy numbers them differently. Both shapes are read:
 *    one row per student (wide) and one row per student per question (long).
 *    readExport() reports the shape it found and match() reports every question it
 *    could not place, so an unfamiliar file says so on screen instead of quietly
 *    producing a wrong plan.
 *
 * 2. The question map, which holds the answer key and so never lives in this public
 *    repository (test/no-maps.test.js). Whoever writes the test makes it alongside
 *    the test (for Jeff's own tests, build_retake_map.py in the private
 *    AndersonLogic-OS repository). Format "retake-planner-map/1" (the earlier name
 *    "behistorical-retake-map/1" is still read), JSON:
 *
 *      { format, title, version, subtitle,
 *        topics:    { "3.1": "Empires Expand", ... }          (optional)
 *        targets:   { "3.1 LT1": "I can explain ...", ... },
 *        questions: [ { n, topic, lt, kc, skill, reasoning, source, stem,
 *                       options: [text, ...], answer: index (or "B"), points,
 *                       rationale } ] }
 *
 * Who is right when Canvas and the key disagree. Canvas's score is the grade, so a
 * question Canvas scored full marks is correct here even if the key says otherwise
 * (a regraded question, for instance). The count of such answers is reported.
 *
 *   parseCsv(text)                       -> rows (arrays of strings)
 *   parseMap(text)                       -> { map, problems, warnings }
 *   readExport(text)                     -> { layout, students, items, notes }
 *   combineExports([{ text, label }])    -> one export from several class files
 *   match(map, exp)                      -> { pairs, unmatchedItems, unmatchedQuestions }
 *   mapFromExport(exp, title)            -> { map, matched } from Canvas's own points, no map file
 *   parseStandards(text)                 -> { targets, order } from a pasted list of standards
 *   tagPrompt(questions, standards, t)   -> a prompt asking the teacher's AI to tag each question
 *   parseTags(text)                      -> { tags: { n: { topic, lt } }, targets, read } from its reply
 *   buildMap({ title, questions, tags, targets, answers }) -> { map, problems }: the Map Maker's map
 *   analyze(map, exp, matched, options)  -> { students, targets, questions, columns, by, notes, ... }
 *                                           options: rule 'any'|'most', section, by 'topic'|'lt'|'question'
 *                                           also: sections, byClass (each class's percent per topic)
 *   planText(analysis, options)          -> plain text, one block per student
 *   planCsv(analysis, options)           -> CSV, one row per student per topic or target
 *   reportRows(analysis)                 -> topics (or targets, or questions), most missed first
 *   reportCsv(analysis, options)         -> the class report as CSV
 *   coverage(map, analysis)              -> each standard: tested (2+ questions) or not, who showed it
 *   coverageCsv(coverage, analysis, o)   -> one row per student, one column per standard
 *   retakePrompt(analysis, student, o)   -> a prompt for the teacher's own AI, no name in it
 *   classPrompt(analysis, o)             -> one prompt for every student who missed something
 *                                           o: style 'retake'|'corrections', count 1 to 10
 *   parseAiAnswer(text, o)               -> each student's questions and review guide from the AI's answer
 *   handouts(list, o)                    -> page 1 the questions, page 2 the review guide: HTML and text
 *   wordFile(list, o)                    -> the same pages as a Word file (.docx bytes) */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BHRetakePlanner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 'retake-planner/1.8.2';
  const MAP_FORMAT = 'retake-planner-map/1';
  // The format's name before the planner left BeHistorical (2026-11-17); maps built
  // under it are read unchanged.
  const MAP_FORMATS = [MAP_FORMAT, 'behistorical-retake-map/1'];
  const LETTERS = 'ABCDEFGH';

  /* ── text ─────────────────────────────────────────────────────────────── */

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: '-', mdash: '-', hellip: '...' };
  function stripHtml(s) {
    return String(s == null ? '' : s)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
          const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        const v = ENTITIES[e.toLowerCase()];
        return v == null ? m : v;
      });
  }
  // Compare text the way a person would: case, accents, quotes, dashes, spacing and
  // punctuation do not make two answers different.
  function norm(s) {
    return stripHtml(s)
      .normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }
  function plain(s) { return stripHtml(s).replace(/\s+/g, ' ').trim(); }

  /* ── CSV ──────────────────────────────────────────────────────────────── */

  function parseCsv(text) {
    const s = String(text == null ? '' : text).replace(/^﻿/, '');
    // Excel saved as "CSV" in some locales uses semicolons; Canvas uses commas.
    const firstLine = s.slice(0, s.search(/\r?\n|$/));
    const delim = (firstLine.split(';').length > firstLine.split(',').length && firstLine.indexOf('\t') < 0) ? ';'
      : (firstLine.split('\t').length > firstLine.split(',').length ? '\t' : ',');
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < s.length; i += 1) {
      const c = s[i];
      if (quoted) {
        if (c === '"') {
          if (s[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
        } else cell += c;
      } else if (c === '"' && cell === '') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i += 1;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(v => String(v).trim() !== ''));
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /* ── the question map ─────────────────────────────────────────────────── */

  function parseMap(text) {
    const problems = [];
    const warnings = [];
    let data;
    try { data = typeof text === 'string' ? JSON.parse(String(text).replace(/^﻿/, '')) : text; }
    catch (e) { return { map: null, problems: ['This is not a question map: it could not be read as JSON. Pick the file that ends in Retake-Map.json.'], warnings }; }
    if (!data || typeof data !== 'object') return { map: null, problems: ['This is not a question map.'], warnings };
    if (!MAP_FORMATS.includes(data.format)) {
      return { map: null, problems: ['This is not a Retake Planner question map (its format line is "' + (data.format || 'missing') + '", expected "' + MAP_FORMAT + '").'], warnings };
    }
    const targets = data.targets && typeof data.targets === 'object' ? data.targets : {};
    const qs = Array.isArray(data.questions) ? data.questions : [];
    if (!qs.length) problems.push('The question map has no questions.');
    const seenN = new Set();
    const questions = [];
    qs.forEach((q, i) => {
      const label = 'Question ' + (q && q.n != null ? q.n : i + 1);
      if (!q || typeof q !== 'object') { problems.push(label + ' is empty.'); return; }
      // "seen": the Map Maker wrote this question from the Canvas file, so its choices are
      // the answers students chose, not the test's full list. A question everyone got right
      // has one, and one nobody got right may have no known answer (answer: null); Canvas's
      // points still decide right and wrong for it.
      const seen = q.seen === true;
      const options = Array.isArray(q.options) ? q.options.map(String) : [];
      if (options.length < (seen ? 1 : 2)) { problems.push(label + (seen ? ' has no answer choices.' : ' has fewer than two answer choices.')); return; }
      let answer = q.answer;
      if (typeof answer === 'string' && /^[A-Ha-h]$/.test(answer.trim())) answer = LETTERS.indexOf(answer.trim().toUpperCase());
      if (seen && answer == null) {
        answer = -1;
        warnings.push(label + ' has no correct answer in the map (nobody chose it), so Canvas\'s points decide it.');
      } else if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) { problems.push(label + ' has no valid correct answer.'); return; }
      const n = q.n != null ? q.n : i + 1;
      if (seenN.has(String(n))) { problems.push(label + ' appears twice.'); return; }
      seenN.add(String(n));
      if (!q.lt) { problems.push(label + ' does not name a learning target.'); return; }
      // A label the teacher typed in the Map Maker needs no wording to be useful.
      if (!targets[q.lt] && !seen) warnings.push(label + ' names ' + q.lt + ', which has no wording in the map.');
      const normed = options.map(norm);
      if (new Set(normed).size !== normed.length) warnings.push(label + ' has two answer choices that read the same.');
      const points = Number(q.points);
      questions.push({
        n, topic: String(q.topic || ''), lt: String(q.lt), kc: String(q.kc || ''), skill: String(q.skill || ''),
        reasoning: String(q.reasoning || ''), source: String(q.source || ''), stem: String(q.stem || ''),
        options, answer, points: Number.isFinite(points) && points > 0 ? points : 1, rationale: String(q.rationale || ''), seen,
        _opts: normed, _stem: norm(q.stem || '')
      });
    });
    // A choice that appears in two questions cannot tell them apart by itself.
    const owners = new Map();
    questions.forEach(q => q._opts.forEach(o => { if (!owners.has(o)) owners.set(o, new Set()); owners.get(o).add(q.n); }));
    const shared = [...owners.values()].filter(set => set.size > 1).length;
    if (shared) warnings.push(shared + ' answer choice(s) appear in more than one question; those questions are told apart by their wording instead.');
    if (problems.length) return { map: null, problems, warnings };
    return {
      map: {
        format: data.format, title: String(data.title || 'Untitled assessment'), version: String(data.version || ''),
        subtitle: String(data.subtitle || ''), targets, questions, _owners: owners,
        // Optional topic names, { "3.1": "Empires Expand" }, shown beside a topic's number.
        topics: data.topics && typeof data.topics === 'object' ? data.topics : {}
      },
      problems, warnings
    };
  }

  /* ── the Canvas export ────────────────────────────────────────────────── */

  // Student and bookkeeping columns, by their header with case and punctuation
  // ignored. Anything not listed here is a possible question.
  const ROLE = {
    name: ['name', 'student', 'student name', 'full name', 'user name', 'display name', 'sortable name'],
    id: ['id', 'student id', 'user id', 'canvas user id', 'canvas id', 'student canvas id', 'participant id'],
    sis: ['sis id', 'sisid', 'sis user id', 'student sis id', 'sis login id', 'login id'],
    // "SectionNames", as Canvas writes it in a Student Analysis export (seen 2026-11-24).
    section: ['section', 'section name', 'section names', 'sections', 'student section'],
    attempt: ['attempt', 'attempt number', 'attempt no', 'attempt id'],
    meta: ['section id', 'section sis id', 'submitted', 'submitted at', 'submission date', 'n correct', 'n incorrect', 'score',
      'total score', 'attempt score', 'final score', 'quiz score', 'points', 'total points', 'kept score', 'percentage', 'percent',
      'time', 'time spent', 'duration', 'started', 'started at', 'finished', 'finished at', 'email', 'course', 'course id',
      'quiz id', 'quiz title', 'assignment id', 'user', 'graded', 'graded at',
      'section ids', 'section sis ids', 'section sisids', 'elapsed time', 'points possible',
      // The summary at the end of a New Quizzes Student Analysis row (seen 2026-11-23).
      'numberofcorrect', 'numberofincorrect', 'noresponse', 'pointspossible', 'overallscore',
      'number of correct', 'number of incorrect', 'no response', 'overall score']
  };
  // New Quizzes Student Analysis: every question is five columns. A full export
  // (2026-11-24) runs "ItemID, ItemType, <the question's wording>, EarnedPoints, Status";
  // a header pasted with its first columns cut off (2026-11-23) began with a Status.
  // The wording column holds the answer the student chose. ItemID and ItemType belong
  // to the question after them; EarnedPoints, and a Status right after it, to the one
  // before.
  const BLOCK_BEFORE = { status: 'status', itemid: 'itemId', 'item id': 'itemId', itemtype: 'type', 'item type': 'type' };
  const BLOCK_AFTER = ['earnedpoints', 'earned points'];
  // Long layout: one row per student per question.
  const LONG = {
    item: ['item id', 'question id', 'item', 'question', 'item name', 'question name', 'item title', 'question title', 'title',
      'question text', 'item text', 'stem', 'item position', 'question position', 'position', 'question number', 'item number'],
    text: ['question text', 'item text', 'question', 'item title', 'question title', 'title', 'stem', 'item name', 'question name', 'item'],
    pos: ['item position', 'question position', 'position', 'question number', 'item number'],
    response: ['response', 'answer', 'answers', 'student answer', 'student response', 'answer text', 'selected answer', 'selected answers', 'response text', 'student answer text'],
    score: ['score', 'points', 'points earned', 'points received', 'points awarded', 'item score', 'question score', 'earned'],
    possible: ['points possible', 'possible points', 'max score', 'max points', 'item points possible', 'question points possible', 'points available'],
    status: ['status', 'item status', 'question status', 'state']
  };
  // A per-question column's suffix in a wide layout ("... - Points", "(Status)").
  // A separator is required, so a question whose own wording ends in "answer" stays
  // a question.
  const SUFFIX = /^(.*?)\s*(?:[-–—:|]|[([])\s*(response|answer|student answer|points earned|points possible|points|score|status|correct)\s*[)\]]?\s*$/i;

  function findCol(heads, names) {
    for (const want of names) {
      const i = heads.indexOf(want);
      if (i >= 0) return i;
    }
    return -1;
  }
  function num(v) {
    const s = String(v == null ? '' : v).trim().replace(/,/g, '.');
    if (s === '' || !/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
  }
  function statusOf(v) {
    const s = norm(v);
    if (!s) return '';
    if (s === 'not attempted' || s === 'not supported' || s === 'n a' || s === 'na') return 'absent';
    if (s === 'no answer' || s === 'unanswered' || s === 'blank' || s === 'no response' || s === 'not answered' || s === 'skipped') return 'blank';
    if (s === 'not graded' || s === 'needs grading' || s === 'pending') return 'ungraded';
    return 'graded';
  }

  // A file opened in Excel and saved again can come back with its accents and curly
  // quotes turned into pairs of odd letters ("â€œ" for a quote, "Ã­" for í): its
  // UTF-8 bytes were read as Windows-1252. Seen in a real export on 2026-11-24. When
  // every odd character maps back to a byte and the bytes read as UTF-8, the text is
  // repaired; otherwise it is left exactly as it was.
  const CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88,
    0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94,
    0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
  function repairMojibake(text) {
    const s = String(text == null ? '' : text);
    if (!/[ÃÂâ][\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u2122\u20AC]/.test(s) || typeof TextDecoder === 'undefined') return s;
    const bytes = [];
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if (c < 0x100) bytes.push(c);
      else if (CP1252[c] != null) bytes.push(CP1252[c]);
      else return s; // a character Windows-1252 cannot hold: this text was not misread
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); }
    catch (e) {
      // Excel sometimes drops a byte it has no letter for (the end of a closing quote),
      // leaving a broken pair. The rest is still repaired; the broken pair is dropped.
      const loose = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      const broken = (loose.match(/\uFFFD/g) || []).length;
      return broken * 20 < bytes.length ? loose.replace(/\uFFFD/g, '') : s;
    }
  }
  // Canvas runs a column's words together ("SectionNames", "SectionIDs", "SISID",
  // "PointsPossible"). Every column name this reader knows is also known with its
  // spaces taken out, so "SectionIDs" is read as "section ids". A question's wording
  // is never one of them, so it is left as it is.
  let COMPACT = null;
  function headNorm(h) {
    if (!COMPACT) {
      COMPACT = new Map();
      [].concat(...Object.values(ROLE), ...Object.values(LONG), Object.keys(BLOCK_BEFORE), BLOCK_AFTER)
        .forEach(n => { if (!COMPACT.has(n.replace(/ /g, ''))) COMPACT.set(n.replace(/ /g, ''), n); });
    }
    const n = norm(h);
    return COMPACT.get(n.replace(/ /g, '')) || n;
  }

  function readExport(text) {
    const repaired = repairMojibake(text);
    const rows = parseCsv(repaired);
    const notes = [];
    if (rows.length < 2) return { layout: 'empty', students: [], items: [], notes: ['The Canvas file has no student rows.'] };
    const header = rows[0].map(h => String(h));
    const heads = header.map(headNorm);
    const col = {
      name: findCol(heads, ROLE.name), id: findCol(heads, ROLE.id), sis: findCol(heads, ROLE.sis),
      section: findCol(heads, ROLE.section), attempt: findCol(heads, ROLE.attempt)
    };
    if (repaired !== String(text)) notes.push('Accents and quotation marks in the file had been scrambled (it was probably opened and saved in Excel), and were repaired.');
    const respCol = findCol(heads, LONG.response);
    const itemCol = findCol(heads, LONG.item);
    const isBlock = heads.some(h => BLOCK_AFTER.includes(h));
    const isLong = !isBlock && respCol >= 0 && itemCol >= 0 && itemCol !== respCol;
    // A Student Analysis file can arrive with no name column (a teacher removed it, or
    // a school's export leaves it out). Only that recognised shape is read without
    // one, and its students are numbered by their row in the file; any other file
    // with no student column is not guessed at.
    const unnamed = col.name < 0 && col.id < 0 && col.sis < 0;
    if (unnamed && !isBlock) {
      return { layout: 'unknown', students: [], items: [], notes: ['No student column was found. The first row should name a column "name", "student name" or "id".'] };
    }
    if (unnamed) notes.push('The file has no student name column, so each student is shown by their row in the file (Row 2 is the first student under the header).');
    const rowOf = new Map(rows.map((r, i) => [r, i + 1]));
    const studentKeyOf = r => {
      const id = col.id >= 0 ? String(r[col.id] || '').trim() : '';
      const sis = col.sis >= 0 ? String(r[col.sis] || '').trim() : '';
      const name = col.name >= 0 ? String(r[col.name] || '').trim() : '';
      return id || sis || name || (unnamed ? 'Row ' + rowOf.get(r) : '');
    };

    const students = new Map();
    const touch = r => {
      const key = studentKeyOf(r);
      if (!key) return null;
      if (!students.has(key)) {
        students.set(key, {
          key,
          name: col.name >= 0 ? plain(r[col.name]) : (unnamed ? key : ''),
          id: col.id >= 0 ? String(r[col.id] || '').trim() : '',
          section: col.section >= 0 ? plain(r[col.section]) : ''
        });
      }
      return key;
    };
    const attemptOf = r => (col.attempt >= 0 ? num(r[col.attempt]) : null);

    if (isLong) {
      const textCol = findCol(heads, LONG.text);
      const posCol = findCol(heads, LONG.pos);
      const scoreCol = findCol(heads, LONG.score);
      const possibleCol = findCol(heads, LONG.possible);
      const statusCol = findCol(heads, LONG.status);
      const items = new Map();
      // Latest attempt per student, decided before anything is recorded.
      const latest = new Map();
      rows.slice(1).forEach(r => {
        const k = studentKeyOf(r);
        if (!k) return;
        const a = attemptOf(r);
        if (a != null && (!latest.has(k) || a > latest.get(k))) latest.set(k, a);
      });
      let multi = 0;
      rows.slice(1).forEach(r => {
        const k = touch(r);
        if (!k) return;
        const a = attemptOf(r);
        if (latest.has(k) && a != null && a !== latest.get(k)) { multi += 1; return; }
        const itemKey = String(r[itemCol] || '').trim() || (posCol >= 0 ? String(r[posCol] || '').trim() : '');
        if (!itemKey) return;
        if (!items.has(itemKey)) {
          items.set(itemKey, {
            key: itemKey,
            label: plain(textCol >= 0 ? r[textCol] : r[itemCol]),
            position: posCol >= 0 ? num(r[posCol]) : null,
            responses: {}
          });
        }
        items.get(itemKey).responses[k] = {
          response: plain(r[respCol]),
          score: scoreCol >= 0 ? num(r[scoreCol]) : null,
          possible: possibleCol >= 0 ? num(r[possibleCol]) : null,
          status: statusCol >= 0 ? statusOf(r[statusCol]) : ''
        };
      });
      if (multi) notes.push('Some students have more than one attempt; the latest attempt is used.');
      const longItems = [...items.values()];
      fillPossible(longItems);
      return { layout: 'long', shape: 'rows', students: [...students.values()], items: longItems, notes };
    }

    // Wide: one row per student, questions across the columns.
    const known = new Set(Object.values(col).filter(i => i >= 0));
    heads.forEach((h, i) => { if (ROLE.meta.includes(h)) known.add(i); });
    const groups = new Map();
    let lastGroup = null;
    if (isBlock) {
      // Keyed by column, not wording: two questions may be worded the same.
      let pending = {};
      heads.forEach((h, i) => {
        if (known.has(i) || h === '') return;
        if (BLOCK_AFTER.includes(h)) { if (lastGroup && lastGroup.score < 0) lastGroup.score = i; return; }
        // A full export (2026-11-24) runs "ItemID, ItemType, wording, EarnedPoints,
        // Status": a Status straight after a question's EarnedPoints is that question's.
        if (h === 'status' && lastGroup && i > 0 && BLOCK_AFTER.includes(heads[i - 1])) { lastGroup.status = i; return; }
        if (BLOCK_BEFORE[h]) { pending[BLOCK_BEFORE[h]] = i; return; }
        const g = { key: 'column ' + (i + 1), label: plain(header[i]), response: i, score: -1, possible: -1,
          status: pending.status != null ? pending.status : -1, type: pending.type != null ? pending.type : -1, first: i };
        groups.set(g.key, g);
        pending = {};
        lastGroup = g;
      });
    }
    if (!isBlock) heads.forEach((h, i) => {
      if (known.has(i)) { lastGroup = null; return; }
      const raw = header[i];
      // A bare number header ("2.0") is the score column for the question before it,
      // the way Canvas lays out a Student Analysis report.
      if (num(raw) != null || h === '') {
        if (lastGroup && lastGroup.score < 0) lastGroup.score = i;
        return;
      }
      const m = SUFFIX.exec(plain(raw));
      let key = plain(raw);
      let role = 'response';
      if (m && m[1] && norm(m[1])) {
        key = plain(m[1]);
        const word = norm(m[2]);
        role = word === 'status' ? 'status' : (word === 'points possible' ? 'possible' : (/points|score|correct/.test(word) ? 'score' : 'response'));
      }
      if (!groups.has(key)) groups.set(key, { key, label: key, response: -1, score: -1, possible: -1, status: -1, first: i });
      const g = groups.get(key);
      if (g[role] < 0) g[role] = i;
      lastGroup = g;
    });
    const items = [...groups.values()].filter(g => g.response >= 0).sort((a, b) => a.first - b.first).map((g, idx) => ({
      key: g.key, label: g.label.replace(/^\s*\d+\s*:\s*/, ''), position: idx + 1, responses: {}, _cols: g
    }));
    // One row per student: the highest attempt number, or the later row when the
    // file has no attempt column.
    const byStudent = new Map();
    rows.slice(1).forEach(r => {
      const k = studentKeyOf(r);
      if (!k) return;
      const a = attemptOf(r);
      const prev = byStudent.get(k);
      if (!prev) { byStudent.set(k, { r, a, multi: false }); return; }
      prev.multi = true;
      if (a == null || prev.a == null || a >= prev.a) { prev.r = r; prev.a = a; }
    });
    let multi = 0;
    byStudent.forEach(({ r, multi: m }) => {
      if (m) multi += 1;
      const k = touch(r);
      items.forEach(it => {
        const c = it._cols;
        it.responses[k] = {
          response: plain(r[c.response]),
          score: c.score >= 0 ? num(r[c.score]) : null,
          possible: c.possible >= 0 ? num(r[c.possible]) : (c.score >= 0 && num(header[c.score]) != null ? num(header[c.score]) : null),
          status: c.status >= 0 ? statusOf(r[c.status]) : ''
        };
        if (c.type >= 0 && !it.type) it.type = plain(r[c.type]);
      });
    });
    items.forEach(it => { delete it._cols; });
    fillPossible(items);
    if (multi) notes.push(multi + ' student(s) appear on more than one row; the latest attempt is used.');
    return { layout: 'wide', shape: isBlock ? 'student-analysis' : 'columns', students: [...students.values()], items, notes };
  }

  // When a file gives the points a student earned but not the points a question was
  // worth, the most anyone earned on it stands in: on a one-answer multiple-choice
  // question that is full marks, unless nobody got it right, when every score is 0
  // and every answer is wrong either way.
  function fillPossible(items) {
    items.forEach(it => {
      const rs = Object.values(it.responses);
      if (rs.some(r => r.possible != null)) return;
      const scores = rs.map(r => r.score).filter(s => s != null);
      if (!scores.length) return;
      const most = Math.max.apply(null, scores);
      if (most > 0) rs.forEach(r => { r.possible = most; });
    });
  }

  // Several results files at once, one per class period (Jeff, 2026-11-24). A teacher
  // whose periods are separate Canvas courses downloads one file per course; each
  // becomes a class named by the teacher. A file that carries its own section column
  // keeps it. Questions are lined up across files by their wording, in order, so two
  // questions worded the same in one file stay two questions.
  //   files: [{ text, label }]  ->  the same shape readExport returns, plus files: [...]
  function combineExports(files) {
    const list = (files || []).map((f, i) => ({ label: String(f.label || '').trim() || 'Class ' + (i + 1), exp: readExport(f.text) }));
    const notes = [];
    const students = [];
    const items = new Map();
    const summary = [];
    list.forEach(({ label, exp }, fi) => {
      const ok = exp.items.length > 0 && exp.students.length > 0;
      summary.push({ label, students: ok ? exp.students.length : 0, questions: ok ? exp.items.length : 0, ok, layout: exp.layout });
      if (!ok) { notes.push(label + ': ' + (exp.notes[0] || 'this file could not be read as quiz results.')); return; }
      const prefix = 'File ' + (fi + 1) + ': ';
      const keyOf = new Map();
      exp.students.forEach(s => {
        const key = prefix + s.key;
        keyOf.set(s.key, key);
        const unnamed = s.name === s.key && /^Row \d+$/.test(s.key);
        students.push({ key, name: unnamed ? label + ', ' + s.name : s.name, id: s.id, section: s.section || label });
      });
      const seen = new Map();
      exp.items.forEach(it => {
        const base = norm(it.label) || 'position ' + it.position;
        const k = (seen.get(base) || 0) + 1;
        seen.set(base, k);
        const key = base + ' #' + k;
        if (!items.has(key)) items.set(key, { key, label: it.label, position: items.size + 1, type: it.type, responses: {}, _files: 0 });
        const into = items.get(key);
        into._files += 1;
        Object.keys(it.responses).forEach(sk => { into.responses[keyOf.get(sk)] = it.responses[sk]; });
      });
      exp.notes.forEach(n => { if (!notes.includes(n)) notes.push(n); });
    });
    const good = summary.filter(f => f.ok).length;
    const all = [...items.values()];
    if (all.some(it => it._files < good)) {
      notes.push('Some questions are in only some of the files. Check that every file is from the same test; a question missing from a class\'s file is left out of that class\'s counts.');
    }
    all.forEach(it => { delete it._files; });
    return { layout: 'combined', shape: 'combined', students, items: all, notes, files: summary };
  }

  /* ── matching Canvas's questions to the map ───────────────────────────── */

  function optionIndex(q, response) {
    const r = norm(response);
    if (!r) return -1;
    let i = q._opts.indexOf(r);
    if (i >= 0) return i;
    // A response Canvas cut short, or one carrying a leading "B." or a trailing note.
    if (r.length >= 20) {
      i = q._opts.findIndex(o => o.length >= 20 && (o.startsWith(r) || r.startsWith(o) || r.endsWith(' ' + o)));
    }
    return i;
  }

  function match(map, exp) {
    const candidates = [];
    const stemCount = new Map();
    map.questions.forEach(q => stemCount.set(q._stem, (stemCount.get(q._stem) || 0) + 1));
    exp.items.forEach((it, ii) => {
      const answers = Object.values(it.responses).map(r => r.response).filter(Boolean);
      const distinct = [...new Set(answers.map(norm))].filter(Boolean);
      const label = norm(it.label);
      map.questions.forEach((q, qi) => {
        let hits = 0;
        distinct.forEach(a => { if (optionIndex(q, a) >= 0) hits += 1; });
        const stemHit = q._stem.length >= 12 && label.length >= 12 && (label.includes(q._stem) || q._stem.includes(label));
        const uniqueStem = stemHit && stemCount.get(q._stem) === 1;
        if (!hits && !uniqueStem) return;
        const ratio = distinct.length ? hits / distinct.length : 0;
        // Every distinct answer students gave matches this question's choices: strong.
        // The wording matches: a tiebreaker, or the only evidence when nobody answered.
        const score = ratio * 10 + (stemHit ? 2 : 0) + (it.position === q.n ? 0.25 : 0);
        candidates.push({ ii, qi, score, hits, distinct: distinct.length, stemHit,
          how: hits ? (ratio === 1 ? 'every answer matches its choices' : hits + ' of ' + distinct.length + ' answers match its choices') : 'its wording matches' });
      });
    });
    candidates.sort((a, b) => b.score - a.score || a.qi - b.qi);
    const usedI = new Set();
    const usedQ = new Set();
    const pairs = [];
    candidates.forEach(c => {
      if (usedI.has(c.ii) || usedQ.has(c.qi)) return;
      // Fewer than half the answers matching is not enough to call it this question.
      if (c.hits && c.distinct && c.hits / c.distinct < 0.5 && !c.stemHit) return;
      usedI.add(c.ii); usedQ.add(c.qi);
      // A Map Maker question lists only the answers one set of classes chose, so another
      // class choosing a new wrong answer is expected there, not a sign of a wrong match.
      pairs.push({ item: exp.items[c.ii], q: map.questions[c.qi], how: c.how, partial: c.hits < c.distinct && !map.questions[c.qi].seen });
    });
    pairs.sort((a, b) => map.questions.indexOf(a.q) - map.questions.indexOf(b.q));
    // An item nobody answered with words (no responses at all) is usually a stimulus
    // or a text block, not a missed question; it is listed separately.
    const unmatchedItems = exp.items.filter((it, i) => !usedI.has(i)).map(it => ({
      label: it.label, answered: Object.values(it.responses).filter(r => r.response).length
    }));
    const unmatchedQuestions = map.questions.filter((q, i) => !usedQ.has(i));
    return { pairs, unmatchedItems, unmatchedQuestions };
  }

  /* ── no question map: Canvas's own scores ─────────────────────────────── */

  // A teacher with only the Canvas file still gets right and wrong for every student
  // on every question, because Canvas scored them. Each question is its own group,
  // its "choices" are the answers students gave, and its correct answer is the one a
  // student earned full marks with (unknown when nobody did). Topics and learning
  // targets need a map, since the Canvas file does not carry them (seen 2026-11-23).
  function mapFromExport(exp, title) {
    const questions = [];
    const pairs = [];
    exp.items.forEach((it, i) => {
      const rs = Object.values(it.responses);
      if (!rs.some(r => r.score != null)) return;
      const n = i + 1;
      const options = [];
      rs.forEach(r => { if (r.response && !options.some(o => norm(o) === norm(r.response))) options.push(r.response); });
      const full = rs.find(r => r.response && r.score != null && r.score > 0 && (r.possible == null || r.score >= r.possible - 1e-9));
      const worth = rs.map(r => r.possible).find(p => p != null && p > 0);
      const q = {
        n, topic: '', lt: 'Q' + n, kc: '', skill: '', reasoning: '', source: '', stem: it.label, options,
        answer: full ? options.findIndex(o => norm(o) === norm(full.response)) : -1, points: worth || 1, rationale: '',
        _opts: options.map(norm), _stem: norm(it.label)
      };
      questions.push(q);
      pairs.push({ item: it, q, how: 'scored by Canvas', partial: false });
    });
    if (!questions.length) {
      return { map: null, matched: null, problem: 'The Canvas file has no points for its questions, so right and wrong cannot be told apart without a question map.' };
    }
    return {
      map: { format: MAP_FORMAT, title: title || 'This test', version: '', subtitle: '', targets: {}, questions, keyless: true, _owners: new Map() },
      matched: { pairs, unmatchedItems: [], unmatchedQuestions: [] }
    };
  }

  /* ── the Map Maker: a question map made from the Canvas file ──────────── */

  // Jeff, 2026-11-24: a map written by hand in JSON is more than most teachers will
  // ever do, so the page makes one. The Canvas file already holds each question's
  // wording, the answers students chose and, from Canvas's points, which one is right
  // (mapFromExport). What it lacks is each question's topic and standard. The teacher
  // types those beside each question, or pastes their standards into a prompt for their
  // own AI and pastes the AI's reply back. The prompt carries the test's questions and
  // nothing about any student. A map made this way marks each question "seen": its
  // choices are the answers students chose, not the test's full list.

  // A list of standards, one per line, as a teacher would paste it:
  //   "3.1 LT1: I can explain ...", "KC-3.1.I<tab>The Ottoman ...", "WH.4.2 - Analyze ...",
  //   "SS.9.12 Explain ..." (a code, then a space). A line with no code is numbered T1, T2.
  //   -> { targets: { code: wording }, order: [code, ...] }
  function parseStandards(text) {
    const targets = {};
    const order = [];
    let unnumbered = 0;
    String(text == null ? '' : text).split(/\r?\n/).forEach(line => {
      let code = '';
      let words = '';
      const raw = String(line).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');
      const tab = raw.indexOf('\t');
      if (tab > 0) { code = raw.slice(0, tab); words = raw.slice(tab + 1); }
      else {
        const s = plain(raw);
        const m = /^(.{1,40}?)\s*(?::|\s[-–—|]\s)\s*(.+)$/.exec(s)
          // A code is one word with a digit in it ("SS.9.12", "KC-3.1.I"), then the wording.
          || /^(\S*\d\S*)\s+(.{3,})$/.exec(s);
        if (m) { code = m[1]; words = m[2]; } else { words = s; }
      }
      code = plain(code);
      words = plain(words);
      if (!code && !words) return;
      if (!code) { unnumbered += 1; code = 'T' + unnumbered; }
      if (!(code in targets)) order.push(code);
      targets[code] = words;
    });
    return { targets, order };
  }

  // The prompt the teacher pastes into their own AI. It lists the test's questions,
  // the choices students made and the correct one when Canvas shows it, never a student.
  //   questions: mapFromExport(...).map.questions;  standards: parseStandards(...)
  function tagPrompt(questions, standards, title) {
    const st = standards || { targets: {}, order: [] };
    const has = st.order.length > 0;
    const lines = ['I am a teacher. I am tagging each question on a multiple-choice test, ' + (title || 'my test') + ', with the standard or learning target it assesses, so I can see which standards my students have shown and plan retakes.', ''];
    if (has) {
      lines.push('These are the standards, one per line, each starting with its code:', '');
      st.order.forEach(c => lines.push(c + (st.targets[c] ? ': ' + st.targets[c] : '')));
      lines.push('', 'For each question, choose the one standard it assesses most directly and give its code exactly as written above. Use only codes from this list.');
    } else {
      lines.push('I have not given a list of standards. For each question, write a short code for the learning target it assesses (for example "LT1"), and give the same code to questions that assess the same idea. After the list of questions, add one line per code with what it means, in this form: "LT1: I can explain ...".');
    }
    lines.push('Also give each question a topic: the unit or topic number its standard belongs to (for example 3.1), so related standards group together. If there is no such number, use a short name of two or three words.',
      '', 'Reply with one line per question, in exactly this form, and nothing else before the list:', 'Q1 | topic | code', '', 'The questions:', '');
    questions.forEach(q => {
      lines.push('Q' + q.n + '. ' + plain(q.stem));
      if (q.options.length) lines.push('   Answers students chose: ' + q.options.map(plain).join(' / '));
      if (q.answer >= 0 && q.options[q.answer]) lines.push('   The correct answer: ' + plain(q.options[q.answer]));
      lines.push('');
    });
    return lines.join('\n');
  }

  // The AI's reply, read forgivingly: "Q1 | 3.1 | KC-3.1.I", "1. 3.1 | 3.1 LT2",
  // "Question 4: 3.2 | LT1", a Markdown table row "| Q5 | 3.2 | LT1 |", or just a code
  // ("Q6 | LT3"). Anything else (the AI's opening sentence, a header row) is skipped.
  // A line like "LT1: I can explain ..." after the list is a code's wording.
  //   -> { tags: { n: { topic, lt } }, targets: { code: wording }, read }
  function parseTags(text) {
    const tags = {};
    const targets = {};
    let read = 0;
    String(text == null ? '' : text).split(/\r?\n/).forEach(line => {
      const s = String(line).replace(/[*`]/g, '').replace(/^\s*\|/, '').replace(/\|\s*$/, '').trim();
      // "Q1" or "Question 1" may be followed by anything; a bare number only by a
      // separator and a "|" list, so "3.1 LT1: I can ..." is never read as question 3.
      const m = /^Q(?:uestion)?\s*(\d{1,3})\b\s*[.:)\-|]?\s*(.*)$/i.exec(s)
        || /^(\d{1,3})(?:\s*[.:)]\s+|\s*\|\s*|\t)(.*[|\t].*)$/.exec(s);
      if (m && m[2]) {
        const parts = m[2].split(/\s*\|\s*|\t+/).map(plain).filter(Boolean);
        if (!parts.length) return;
        const topic = parts.length > 1 ? parts[0] : '';
        const lt = parts.length > 1 ? parts[1] : parts[0];
        if (/^(topic|code|standard)$/i.test(lt)) return; // a header row
        tags[Number(m[1])] = { topic, lt };
        read += 1;
        return;
      }
      const w = /^([A-Za-z][\w.\-]{0,20})\s*:\s*(.{3,})$/.exec(plain(s));
      if (w) targets[w[1]] = w[2];
    });
    return { tags, targets, read };
  }

  // The finished map, in the retake-planner-map/1 format parseMap reads.
  //   o: { title, questions (mapFromExport's), tags: { n: { topic, lt } },
  //        targets: { code: wording }, answers: { n: typed correct answer } }
  //   -> { map (a plain object, ready for JSON), problems: [...] }
  function buildMap(o) {
    const tags = o.tags || {};
    const typed = o.answers || {};
    const problems = [];
    const untagged = o.questions.filter(q => !(tags[q.n] && plain(tags[q.n].lt))).map(q => q.n);
    if (untagged.length) problems.push('Give every question a standard or learning target. Still empty: question' + (untagged.length > 1 ? 's ' : ' ') + untagged.join(', ') + '.');
    const questions = o.questions.map(q => {
      const options = q.options.slice();
      let answer = q.answer >= 0 ? q.answer : null;
      const t = plain(typed[q.n]);
      if (answer == null && t) {
        const i = options.findIndex(x => norm(x) === norm(t));
        answer = i >= 0 ? i : options.push(t) - 1;
      }
      const tag = tags[q.n] || {};
      return { n: q.n, topic: plain(tag.topic), lt: plain(tag.lt), stem: q.stem, options, answer, points: q.points, seen: true };
    });
    const targets = {};
    Object.keys(o.targets || {}).forEach(k => { targets[k] = String(o.targets[k] || ''); });
    return {
      map: { format: MAP_FORMAT, title: plain(o.title) || 'Untitled test', version: '', made: 'Retake Planner Map Maker', targets, topics: {}, questions },
      problems
    };
  }

  /* ── the analysis ─────────────────────────────────────────────────────── */

  function judge(pair, r) {
    const q = pair.q;
    if (!r) return { status: 'absent', response: '', choice: -1 };
    if (r.status === 'absent') return { status: 'absent', response: r.response, choice: -1 };
    const choice = optionIndex(q, r.response);
    if (r.status === 'blank' || (!r.response && r.score == null)) return { status: 'blank', response: '', choice: -1 };
    if (r.status === 'ungraded' && r.score == null) return { status: 'absent', response: r.response, choice };
    const keyRight = choice === q.answer;
    let right = keyRight;
    let disagree = false;
    if (r.score != null) {
      const possible = r.possible != null && r.possible > 0 ? r.possible : null;
      right = possible != null ? r.score >= possible - 1e-9 : r.score > 0;
      if (choice >= 0 && q.answer >= 0 && right !== keyRight) disagree = true;
    } else if (choice < 0 || q.answer < 0) {
      return { status: 'unknown', response: r.response, choice };
    }
    if (!r.response && !right) return { status: 'blank', response: '', choice: -1, disagree };
    return { status: right ? 'correct' : 'wrong', response: r.response, choice, disagree };
  }

  // options.rule: 'any' (a target needs a retake if any of its questions was missed,
  // the default) or 'most' (only if more than half were missed).
  // options.by: what a "target" is in every count and view. 'topic' (the default,
  // Jeff 2026-11-23) when the map gives topics, else the learning target; 'lt' for the
  // learning target; 'question' for each question on its own. With no map, every
  // question is its own group, because the Canvas file names no topic.
  const BY_LABEL = { topic: 'Topic', lt: 'Learning target', question: 'Question' };
  function groupingOf(map, want) {
    if (map.keyless) return 'question';
    const hasTopic = map.questions.some(q => q.topic);
    if (want === 'question') return 'question';
    if (want === 'lt') return 'lt';
    return hasTopic ? 'topic' : 'lt';
  }
  function groupKey(by, q) { return by === 'topic' ? (q.topic || q.lt) : (by === 'question' ? 'Q' + q.n : q.lt); }
  function groupWords(by, map, key, q) {
    if (by === 'topic') return (map.topics && map.topics[key]) || '';
    if (by === 'question') return q ? plain(q.stem) : '';
    return map.targets[key] || '';
  }

  // The counts for one set of students: each question, each topic (or target), and
  // the groups who need exactly the same retake.
  function tally(pairs, took, ltOrder, gk, by, map) {
    const questions = pairs.map((p, pi) => {
      const rs = took.map(s => s.results[pi]).filter(r => r.status !== 'absent' && r.status !== 'unknown');
      const correct = rs.filter(r => r.status === 'correct').length;
      const wrongCounts = new Map();
      rs.forEach(r => {
        if (r.status === 'wrong' && r.choice >= 0) wrongCounts.set(r.choice, (wrongCounts.get(r.choice) || 0) + 1);
      });
      let topWrong = null;
      wrongCounts.forEach((count, choice) => { if (!topWrong || count > topWrong.count) topWrong = { choice, text: p.q.options[choice], count }; });
      return { q: p.q, answered: rs.length, correct, blank: rs.filter(r => r.status === 'blank').length,
        pct: rs.length ? correct / rs.length : null, topWrong };
    });
    const targets = ltOrder.map(lt => {
      const qs = questions.filter(x => gk(x.q) === lt);
      const answered = qs.reduce((t, x) => t + x.answered, 0);
      const correct = qs.reduce((t, x) => t + x.correct, 0);
      const need = took.filter(s => s.targetsMissed.some(e => e.lt === lt));
      // The learning targets inside a topic, so a topic's card can say what it asks.
      const lts = [...new Set(qs.map(x => x.q.lt))].filter(x => by === 'topic' && map.targets[x]);
      return { lt, text: groupWords(by, map, lt, qs[0] && qs[0].q), questions: qs.map(x => x.q.n), pct: answered ? correct / answered : null,
        need: need.map(s => s.key), needCount: need.length, answered, correct, missed: answered - correct,
        within: lts.map(x => ({ lt: x, text: map.targets[x] })) };
    });
    // Students who need exactly the same targets can take the same retake.
    const groupMap = new Map();
    took.forEach(s => {
      const key = s.targetsMissed.map(e => e.lt).join(' + ');
      if (!groupMap.has(key)) groupMap.set(key, { lts: s.targetsMissed.map(e => e.lt), students: [] });
      groupMap.get(key).students.push(s.key);
    });
    const groups = [...groupMap.values()].filter(g => g.lts.length).sort((a, b) => b.students.length - a.students.length || a.lts.length - b.lts.length);
    const average = took.length ? took.reduce((t, s) => t + (s.possible ? s.earned / s.possible : 0), 0) / took.length : null;
    return { questions, targets, groups, average };
  }

  function analyze(map, exp, matched, options) {
    const rule = options && options.rule === 'most' ? 'most' : 'any';
    const section = options && options.section ? options.section : '';
    const by = groupingOf(map, options && options.by);
    const gk = q => groupKey(by, q);
    const notes = [];
    const pairs = matched.pairs;
    const ltOrder = [];
    map.questions.forEach(q => { if (!ltOrder.includes(gk(q))) ltOrder.push(gk(q)); });
    // "3.1 LT2" before "3.1 LT10" before "3.2 LT1": course order, not quiz order.
    ltOrder.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

    // What each question is worth, in Canvas's points when the file says, so a score
    // reads as Canvas shows it (41 of 50, not 82 of 100 from a key that counts 2 each).
    // A question nobody got right says nothing; it takes the usual worth of the others.
    const known = pairs.map(p => { const r = Object.values(p.item.responses).find(x => x.possible != null && x.possible > 0); return r ? r.possible : null; });
    const usual = known.filter(x => x != null).sort((x, y) => x - y)[Math.floor(known.filter(x => x != null).length / 2)];
    const worth = pairs.map((p, i) => (known[i] != null ? known[i] : (usual != null ? usual : p.q.points)));
    // Every student in the file is read first, whatever class is chosen, so that a
    // student's number is the same in every class view, every sort and every copy.
    const everyone = exp.students.map(s => {
      let disagree = 0;
      let unknown = 0;
      const results = pairs.map(p => {
        const j = judge(p, p.item.responses[s.key]);
        if (j.disagree) disagree += 1;
        if (j.status === 'unknown') unknown += 1;
        return Object.assign({ q: p.q, worth: worth[pairs.indexOf(p)] }, j);
      });
      const counted = results.filter(r => r.status !== 'absent' && r.status !== 'unknown');
      const earned = counted.filter(r => r.status === 'correct').reduce((t, r) => t + r.worth, 0);
      const possible = counted.reduce((t, r) => t + r.worth, 0);
      const byLt = new Map();
      counted.forEach(r => {
        const g = gk(r.q);
        if (!byLt.has(g)) byLt.set(g, { lt: g, of: 0, missed: 0, questions: [] });
        const e = byLt.get(g);
        e.of += 1;
        if (r.status !== 'correct') { e.missed += 1; e.questions.push(r.q.n); }
      });
      const targetsMissed = ltOrder.map(lt => byLt.get(lt)).filter(e => e && e.missed > 0 && (rule === 'any' || e.missed * 2 > e.of));
      return { key: s.key, name: s.name, id: s.id, section: s.section, results, earned, possible, took: counted.length > 0, targetsMissed, _disagree: disagree, _unknown: unknown };
    });
    // "Student 3" means the same student on every panel and in every copy.
    everyone.filter(s => s.took).forEach((s, i) => { s.n = i + 1; });
    const students = everyone.filter(s => !section || s.section === section);
    const took = students.filter(s => s.took);
    const main = tally(pairs, took, ltOrder, gk, by, map);

    // Class by class, for comparing periods. Only when the file holds more than one
    // class and no single class is chosen.
    const sectionNames = [...new Set(everyone.filter(s => s.took && s.section).map(s => s.section))]
      .sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
    const byClass = !section && sectionNames.length > 1 ? sectionNames.map(name => {
      const t = tally(pairs, everyone.filter(s => s.took && s.section === name), ltOrder, gk, by, map);
      const n = everyone.filter(s => s.took && s.section === name).length;
      return { section: name, took: n, average: t.average, targets: t.targets.map(x => ({ lt: x.lt, pct: x.pct, needCount: x.needCount })) };
    }) : [];

    const disagreements = students.reduce((t, s) => t + s._disagree, 0);
    const unknown = students.reduce((t, s) => t + s._unknown, 0);
    everyone.forEach(s => { delete s._disagree; delete s._unknown; });
    if (disagreements) notes.push(disagreements + ' answer(s) were scored differently by Canvas than by the key. Canvas holds the grade, so Canvas\'s score was used. A regraded question is the usual reason.');
    if (unknown) notes.push(unknown + ' answer(s) could not be read as one of the choices and had no Canvas score, so they are left out of every count.');
    const absent = students.length - took.length;
    if (absent) notes.push(absent + ' student(s) have no answers to any matched question and are left out.');

    return {
      version: VERSION, rule, section, title: map.title, by, byLabel: BY_LABEL[by], keyless: !!map.keyless,
      // The heat map's columns: every question, grouped under its topic or target in
      // course order, each an index into students[].results and questions.
      columns: ltOrder.map(g => ({ key: g,
        cols: pairs.map((p, i) => i).filter(i => gk(pairs[i].q) === g) })).filter(c => c.cols.length),
      students, took: took.length, questions: main.questions, targets: main.targets, groups: main.groups, average: main.average,
      sections: sectionNames, byClass, notes, everyone,
      possible: worth.reduce((t, w) => t + w, 0)
    };
  }

  /* ── output a teacher can keep ───────────────────────────────────────── */

  function display(s, anon) { return anon ? 'Student ' + s.n : (s.name || s.id || s.key); }

  function planText(a, options) {
    const anon = !!(options && options.anon);
    const lines = [a.title + ': retake plan', 'A target is listed when the student ' + (a.rule === 'most' ? 'missed most of its questions.' : 'missed any of its questions.'), ''];
    a.students.filter(s => s.took).forEach(s => {
      lines.push(display(s, anon) + (s.section && !anon ? ' (' + s.section + ')' : '') + ': ' + s.earned + ' of ' + s.possible + ' points');
      if (!s.targetsMissed.length) lines.push('  Nothing to retake.');
      s.targetsMissed.forEach(e => {
        const t = a.targets.find(x => x.lt === e.lt);
        const words = t && t.text && !(anon && a.by === 'question') ? ': ' + t.text : '';
        lines.push('  ' + (a.by === 'topic' ? 'Topic ' : '') + e.lt + ' (missed ' + e.missed + ' of ' + e.of + '; question' + (e.questions.length > 1 ? 's ' : ' ') + e.questions.join(', ') + ')' + (a.by === 'question' ? '' : words));
      });
      lines.push('');
    });
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  function planCsv(a, options) {
    const anon = !!(options && options.anon);
    const head = ['student', 'section', 'points', 'points possible', (a.byLabel || 'Learning target').toLowerCase(), 'missed', 'of', 'questions missed', 'wording'];
    const out = [head.map(csvCell).join(',')];
    a.students.filter(s => s.took).forEach(s => {
      const base = [display(s, anon), anon ? '' : s.section, s.earned, s.possible];
      if (!s.targetsMissed.length) out.push(base.concat(['(none)', 0, '', '', '']).map(csvCell).join(','));
      s.targetsMissed.forEach(e => {
        const t = a.targets.find(x => x.lt === e.lt);
        out.push(base.concat([e.lt, e.missed, e.of, e.questions.join(' '), t && !(anon && a.by === 'question') ? t.text : '']).map(csvCell).join(','));
      });
    });
    return out.join('\r\n') + '\r\n';
  }

  // The class report: one row per topic (or target, or question), most missed first.
  function reportRows(a) {
    return a.targets.slice().sort((x, y) => ((x.pct == null ? 2 : x.pct) - (y.pct == null ? 2 : y.pct)) || (y.needCount - x.needCount)
      || x.lt.localeCompare(y.lt, 'en', { numeric: true }));
  }
  function reportCsv(a, options) {
    const anon = !!(options && options.anon);
    const classes = a.byClass || [];
    const head = [a.byLabel.toLowerCase(), 'wording', 'questions', 'percent correct', 'answers correct', 'answers counted', 'students to retake']
      .concat(classes.map(c => c.section + ' percent correct'));
    const out = [head.map(csvCell).join(',')];
    const pc = p => (p == null ? '' : Math.round(p * 100));
    reportRows(a).forEach(t => {
      // Projector safe: a question's own wording is the test, so it stays out.
      const words = anon && a.by === 'question' ? '' : t.text;
      out.push([t.lt, words, t.questions.join(' '), pc(t.pct), t.correct, t.answered, t.needCount]
        .concat(classes.map(c => pc((c.targets.find(x => x.lt === t.lt) || {}).pct))).map(csvCell).join(','));
    });
    return out.join('\r\n') + '\r\n';
  }

  /* ── standards coverage: which standards this test showed ─────────────── */

  // Jeff, 2026-11-25. A multiple-choice test can show a standard only if it asks enough
  // about it, and a student shows it only by getting all of that right:
  //   - a standard is TESTED when at least MIN_QUESTIONS questions assess it ("2
  //     questions to meet a standard"); with fewer, a lucky guess could pass it;
  //   - a student has SHOWN a tested standard when every one of its questions they were
  //     given is correct ("all questions answered correctly"), and NOT YET otherwise;
  //   - a student given fewer than MIN_QUESTIONS of its questions (the rest unseen) has
  //     too little evidence either way;
  //   - a standard in the map's list that no question assesses is NOT ON THIS TEST.
  // Always by standard (each question's learning target), whatever the grouping chosen
  // elsewhere, and for both the class and each student. It says "shown on multiple
  // choice", never more: a multiple-choice test cannot show a skill such as writing an
  // argument.
  const MIN_QUESTIONS = 2;
  function coverage(map, a) {
    const took = a.students.filter(s => s.took);
    const order = [];
    a.questions.forEach(x => { if (!order.includes(x.q.lt)) order.push(x.q.lt); });
    order.sort((p, q) => p.localeCompare(q, 'en', { numeric: true }));
    const words = map.targets || {};
    const cells = new Map(took.map(s => [s.key, {}]));
    const rows = order.map(lt => {
      const qs = a.questions.filter(x => x.q.lt === lt).map(x => x.q.n);
      const status = qs.length >= MIN_QUESTIONS ? 'tested' : 'thin';
      const shown = [];
      const notYet = [];
      const few = [];
      took.forEach(s => {
        const counted = s.results.filter(r => r.q.lt === lt && r.status !== 'absent' && r.status !== 'unknown');
        let cell;
        if (status === 'thin' || counted.length < MIN_QUESTIONS) cell = 'few';
        else cell = counted.every(r => r.status === 'correct') ? 'shown' : 'notyet';
        cells.get(s.key)[lt] = cell;
        (cell === 'shown' ? shown : cell === 'notyet' ? notYet : few).push(s.key);
      });
      const judged = shown.length + notYet.length;
      return { lt, text: String(words[lt] || ''), questions: qs, status, shown, notYet, few, pct: judged ? shown.length / judged : null };
    });
    // Standards the map lists that this test never asked about (the Map Maker keeps every
    // standard the teacher pasted, tested or not).
    const untested = Object.keys(words).filter(lt => !order.includes(lt))
      .sort((p, q) => p.localeCompare(q, 'en', { numeric: true }))
      .map(lt => ({ lt, text: String(words[lt] || ''), questions: [], status: 'untested' }));
    return {
      min: MIN_QUESTIONS, rows, untested,
      students: took.map(s => ({ key: s.key, n: s.n, cells: cells.get(s.key), shown: rows.filter(r => r.status === 'tested' && cells.get(s.key)[r.lt] === 'shown').length })),
      tested: rows.filter(r => r.status === 'tested').length,
      thin: rows.filter(r => r.status === 'thin').length
    };
  }
  // One row per student, one column per standard, then a row for the class.
  const CELL_WORD = { shown: 'shown', notyet: 'not yet', few: 'too few questions' };
  function coverageCsv(cov, a, options) {
    const anon = !!(options && options.anon);
    const byKey = new Map(a.students.map(s => [s.key, s]));
    const cols = cov.rows;
    const out = [['student', 'section', 'standards shown', 'standards tested'].concat(cols.map(r => r.lt)).map(csvCell).join(',')];
    cov.students.forEach(st => {
      const s = byKey.get(st.key);
      out.push([display(s, anon), anon ? '' : s.section, st.shown, cov.tested].concat(cols.map(r => CELL_WORD[st.cells[r.lt]])).map(csvCell).join(','));
    });
    out.push(['Class: students who showed it', '', '', ''].concat(cols.map(r => (r.status === 'tested' ? r.shown.length + ' of ' + (r.shown.length + r.notYet.length) : 'only ' + r.questions.length + ' question'))).map(csvCell).join(','));
    cov.untested.forEach(r => out.push(['Not on this test: ' + r.lt, '', '', ''].concat(cols.map(() => '')).map(csvCell).join(',')));
    return out.join('\r\n') + '\r\n';
  }

  /* ── retake questions: a prompt for the teacher's own AI ──────────────── */

  // Jeff, 2026-11-21: the planner writes the prompt and the teacher pastes it into
  // whichever AI they use, so nothing leaves this page by itself. A prompt never
  // carries a student's name or id: students are "Student 3", the number every
  // panel shows. It carries the questions the student missed, the answer they chose
  // and, when known, the correct answer, because that is what lets the AI ask about
  // the same idea without asking the same question.
  const STYLES = ['retake', 'corrections'];
  function missedFor(a, s) {
    return s.results.filter(r => r.status === 'wrong' || r.status === 'blank').map(r => {
      const key = groupKey(a.by, r.q);
      const t = a.targets.find(x => x.lt === key);
      return { r, key, words: t ? t.text : '', lt: r.q.lt, ltWords: (t && t.within.find(w => w.lt === r.q.lt) || {}).text || '' };
    });
  }
  function describeMiss(a, m, i) {
    const q = m.r.q;
    const lines = [(i + 1) + '. ' + (a.by === 'question' ? 'Question ' + q.n : a.byLabel + ' ' + m.key + (m.words ? ' (' + m.words + ')' : '') + ', question ' + q.n)];
    if (a.by === 'topic' && m.ltWords) lines.push('   Learning target: ' + m.lt + ', ' + m.ltWords);
    else if (a.by === 'lt' && m.words) lines.push('   Learning target: ' + m.words);
    if (q.source) lines.push('   It was about this source: ' + plain(q.source));
    lines.push('   Question: ' + plain(q.stem));
    lines.push('   The student ' + (m.r.status === 'blank' ? 'left it blank.' : 'chose: ' + plain(m.r.response)));
    if (q.answer >= 0 && q.options[q.answer]) lines.push('   The correct answer: ' + plain(q.options[q.answer]));
    if (q.rationale) lines.push('   Why the other answers are wrong: ' + plain(q.rationale));
    return lines.join('\n');
  }
  // What the AI is told to label each question with, so the student sees what it
  // reassesses ("[Topic 3.4]"). With no map there is no topic to name.
  function labelHint(a, s) {
    if (a.by === 'question') return '';
    const first = missedFor(a, s)[0];
    const example = first ? (a.by === 'topic' ? 'Topic ' + first.key : first.key) : (a.by === 'topic' ? 'Topic 3.1' : '3.1 LT1');
    return 'Begin each question with what it reassesses, in square brackets, using the labels below, for example [' + example + '].';
  }
  // The answer comes back in two parts under fixed headings: a student copy with
  // nothing but the questions, which becomes page 1 of the student's document, and a
  // review guide the student prepares from, which becomes page 2 (Jeff, 2026-12-04).
  // Teacher notes are no longer asked for: Jeff grades from one universal guide of
  // his own, and an old answer that still carries them has them dropped.
  function format(many, n, style, labelled) {
    const who = many ? 'N' : String(n);
    const goal = style === 'corrections' ? 'write their test corrections' : 'take the retake';
    return [
      'Format your answer in two parts, with these headings exactly, each on a line of its own' + (many ? ', for each student in turn (N is the student\'s number)' : '') + ':',
      '=== STUDENT COPY: Student ' + who + ' ===',
      'Only the questions, numbered 1, 2, 3: no answers, no notes, no title, no introduction.',
      '=== REVIEW GUIDE: Student ' + who + ' ===',
      'A review guide the student studies before they ' + goal + '. For each ' + (labelled ? 'topic or learning target' : 'idea') + ' the questions cover, in the same order, write these four lines, each starting on a line of its own:',
      labelled ? '[label] and its name, for example [Topic 3.1] and the topic\'s name' : 'Focus: a short name for the idea',
      'Key ideas: then two or three short points to understand, one per line, each starting with "- "',
      'Key terms: three to five terms, people or places the student should be able to explain, separated by commas',
      'Practice question: one short question the student can use to check themselves, different from the ' + (style === 'corrections' ? 'questions they missed' : 'retake questions'),
      'The review guide must not give the answers to the ' + (style === 'corrections' ? 'questions they missed' : 'retake questions') + ' or to the practice questions. Write no teacher notes and no answer key.'
    ];
  }
  function instructions(style, count, many) {
    const who = many ? 'each student below' : 'this student';
    if (style === 'corrections') {
      return [
        'Write test corrections for ' + who + '. For every question listed, write one open-ended correction prompt that asks the student to explain, in their own words, why the answer they chose is not the best answer and which idea the best answer depends on.',
        'Do not give the correct answer away in the prompt. Do not write multiple-choice questions.'
      ];
    }
    return [
      'Write ' + count + ' new open-ended retake question' + (count > 1 ? 's' : '') + ' for ' + who + '. Each question must check the same understanding the missed questions checked, but must not repeat those questions, their wording or their answer choices.',
      'Spread the questions across what the student missed, giving more to the topics or targets with more misses.',
      'Each question should ask the student to explain, with specific evidence, in a short paragraph. Do not write multiple-choice questions. Match the reading level of the original questions.'
    ];
  }
  function header(a, style) {
    return 'I am a teacher. My students took a multiple-choice test, ' + a.title + ', and I am giving them ' +
      (style === 'corrections' ? 'test corrections' : 'a retake') + ' on what they missed. Student names are left out on purpose.';
  }
  function retakePrompt(a, s, options) {
    const o = options || {};
    const style = STYLES.includes(o.style) ? o.style : 'retake';
    const count = Math.max(1, Math.min(10, Math.round(Number(o.count) || 3)));
    const missed = missedFor(a, s);
    if (!missed.length) return '';
    const hint = labelHint(a, s);
    return [header(a, style), '', ...instructions(style, count, false), ...(hint ? [hint] : []), '', ...format(false, s.n, style, !!hint), '',
      'Student ' + s.n + ' missed these questions:', '', missed.map((m, i) => describeMiss(a, m, i)).join('\n\n'), ''].join('\n');
  }
  // One prompt for the whole class: one paste, every student's questions back,
  // each under the student's number.
  function classPrompt(a, options) {
    const o = options || {};
    const style = STYLES.includes(o.style) ? o.style : 'retake';
    const count = Math.max(1, Math.min(10, Math.round(Number(o.count) || 3)));
    const who = a.students.filter(s => s.took && missedFor(a, s).length);
    if (!who.length) return '';
    const hint = labelHint(a, who[0]);
    return [header(a, style), '', ...instructions(style, count, true), ...(hint ? [hint] : []), '', ...format(true, null, style, !!hint), '',
      who.map(s => '=== Student ' + s.n + ' ===\n' + missedFor(a, s).map((m, i) => describeMiss(a, m, i)).join('\n\n')).join('\n\n'), ''].join('\n');
  }

  /* ── the AI's answer, back in the planner: student handouts ───────────── */

  // Reads what the teacher pasted back from their AI and keeps, for each student, the
  // student copy ("=== STUDENT COPY: Student 4 ===" and its numbered questions) and the
  // review guide ("=== REVIEW GUIDE: Student 4 ==="). Teacher notes, an answer key, and
  // any "What a strong answer includes" or "Answer:" that strayed into either part
  // never reach a handout. Chat AIs decorate headings and numbers with Markdown
  // (###, **bold**), so that is stripped first.
  //   parseAiAnswer(text, { n })  ->  { students: [{ n, questions: [{ label, text }],
  //                                     guide: [{ label, title, ideas, terms, practice }] }], problems }
  // { n } names the student when a single answer arrives without its heading.
  function demark(line) {
    // Last, Markdown's backslash escapes: an AI's copy button turns "[Topic 1.7]" into
    // "\[Topic 1.7\]", which then reached the handout as written (Jeff, 2026-12-21).
    return String(line).replace(/^\s*(?:#{1,6}\s*|>\s*)+/, '').replace(/\*\*|__/g, '').replace(/(^|\s)[*_](\S)/g, '$1$2').replace(/(\S)[*_](?=\s|$|[.,;:!?)])/g, '$1')
      .replace(/\\([\\`*_{}\[\]()#+\-.!|<>~])/g, '$1').replace(/\s*\\$/, '').trim();
  }
  // How a topic label reads on a handout: "Topic 1.7", never "[Topic 1.7]", and a bare
  // "1.7" gets the word Topic.
  function topicLabel(label) {
    const x = String(label == null ? '' : label).replace(/^[\s\[(]+|[\s\])]+$/g, '').trim();
    return /^\d/.test(x) ? 'Topic ' + x : x;
  }
  function topicText(b) {
    const l = topicLabel(b.label);
    return l && b.text ? l + ': ' + b.text : (l || b.text || '');
  }
  // A review guide, in the shape the prompt asks for: per topic a "[label] name" (or
  // "Focus: name") line, then Key ideas, Key terms and Practice question. AIs vary the
  // details, so a field with no topic line above it still opens a topic, and anything
  // that reads like an answer is skipped up to the next field.
  const NOT_FOR_STUDENTS = /^(?:(?:sample|suggested|possible|model|correct)\s+)?answers?\b|^what a strong answer|^teacher\b|^answer key\b|^(?:a\s+)?strong answers?\b|^scoring\b|^rubric\b/i;
  function readGuide(lines) {
    const topics = [];
    let t = null;
    let field = null;
    const open = (label, title) => { t = { label: label || '', title: title || '', ideas: [], terms: '', practice: '' }; topics.push(t); field = null; return t; };
    const need = () => t || open('', '');
    // A chat AI's list can swallow the lines after it (Markdown's "lazy continuation"),
    // so "Key terms:", "Practice question:" or a "[Topic 4.4]" label in the middle of a
    // line starts a line of its own (Jeff, 2026-12-21).
    const split = [];
    lines.forEach(raw => {
      const parts = String(raw || '').split(/\s+(?=(?:Key\s+ideas?|Key\s+terms?|Practice\s+questions?)\s*:|\[Topic\s[^\]]{1,30}\])/i);
      // A bullet that opens with the label ("- [Topic 4.4] ...") keeps its bullet.
      if (parts.length > 1 && /^\s*[-•*‣◦]\s*$/.test(parts[0])) parts.splice(0, 2, parts[0].trim() + ' ' + parts[1]);
      parts.forEach((x, i) => split.push(i ? x.trim() : x));
    });
    split.forEach(raw => {
      if (!raw) return;
      const line = raw.replace(/^\d{1,2}[.)]\s+/, '');
      const bullet = /^[-•*‣◦]\s+(.*)$/.exec(line);
      const body = bullet ? bullet[1].trim() : line;
      if (NOT_FOR_STUDENTS.test(body)) { field = 'skip'; return; }
      const lab = /^\[([^\]]{1,40})\]\s*[:\-]?\s*(.*)$/.exec(body) || /^\((Topic [^)]{1,30})\)\s*[:\-]?\s*(.*)$/i.exec(body);
      if (lab && (!bullet || /^(?:topic\b|\d)/i.test(lab[1].trim()))) { open(lab[1].trim(), lab[2].trim()); return; }
      const focus = /^(?:Focus|Topic to review|Review topic)\s*:\s*(.+)$/i.exec(body);
      if (focus && !bullet) { open('', focus[1].trim()); return; }
      const f = /^(Key\s+ideas?|Key\s+terms?|Practice\s+questions?)\s*:?\s*(.*)$/i.exec(body);
      if (f) {
        need();
        field = /ideas?/i.test(f[1]) ? 'ideas' : (/terms?/i.test(f[1]) ? 'terms' : 'practice');
        const rest = f[2].trim();
        if (rest) add(rest, false);
        return;
      }
      if (field === 'skip') return;
      add(body, !!bullet);
    });
    function add(text, isBullet) {
      need();
      if (field === 'terms') t.terms += (t.terms ? (/[,;]$/.test(t.terms) ? ' ' : ', ') : '') + text;
      else if (field === 'practice') t.practice += (t.practice ? ' ' : '') + text;
      else if (field === 'ideas' || isBullet || !t.title) {
        if (field !== 'ideas' && !isBullet && !t.title) t.title = text;
        else t.ideas.push(text);
      } else if (t.ideas.length) t.ideas[t.ideas.length - 1] += ' ' + text;
      else t.ideas.push(text);
    }
    return topics.filter(x => x.title || x.ideas.length || x.terms || x.practice);
  }
  function parseAiAnswer(text, options) {
    const o = options || {};
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n').map(demark);
    const problems = [];
    const sections = [];
    let cur = null;
    const head = /^(?:=+\s*)?(STUDENT\s+COPY|TEACHER\s+NOTES|REVIEW\s+GUIDE|STUDY\s+GUIDE|ANSWER\s+KEY)\b[^0-9\n]*?(?:Student\s*#?\s*(\d+))?\s*(?:=+)?\s*:?\s*$/i;
    lines.forEach(line => {
      const m = head.exec(line);
      if (m) {
        const kind = /student/i.test(m[1]) ? 'student' : (/guide/i.test(m[1]) ? 'guide' : 'teacher');
        cur = { kind, n: m[2] ? Number(m[2]) : null, lines: [] };
        sections.push(cur);
        return;
      }
      if (/^=+\s*Student\s+\d+\s*=+$/i.test(line)) { cur = null; return; }
      if (cur) cur.lines.push(line);
    });
    let copies = sections.filter(x => x.kind === 'student');
    const guides = sections.filter(x => x.kind === 'guide');
    if (!sections.length) {
      // No headings: a single student's answer, when the teacher says whose it is.
      if (o.n) copies = [{ kind: 'student', n: Number(o.n), lines: lines.slice(0, (lines.findIndex(l => /what a strong answer includes/i.test(l)) + 1 || lines.length + 1) - 1) }];
      else problems.push('No "STUDENT COPY: Student N" heading was found. Paste the AI\'s whole answer, or choose whose answer it is.');
    }
    // A section with no number belongs to the one student the answer is about.
    const lone = copies.length === 1 && o.n ? Number(o.n) : (copies.length === 1 && copies[0].n ? copies[0].n : null);
    const students = [];
    copies.forEach(sec => {
      const n = sec.n || (copies.length === 1 && o.n ? Number(o.n) : null);
      if (!n) { problems.push('A STUDENT COPY heading has no student number, so it was left out.'); return; }
      const questions = [];
      let q = null;
      let notes = false;
      sec.lines.forEach(line => {
        if (!line) return;
        const num = /^(?:Question\s+)?(\d{1,2})[.):]\s+(.*)$/i.exec(line);
        if (num) {
          notes = false;
          q = { text: num[2], label: '' };
          questions.push(q);
          return;
        }
        if (/^what a strong answer includes/i.test(line)) { notes = true; return; }
        if (notes || !q) return;
        if (/^[-•*]\s/.test(line) && /strong answer/i.test(line)) return;
        q.text += ' ' + line;
      });
      questions.forEach(x => {
        x.text = x.text.replace(/\s*what a strong answer includes:?.*$/i, '').trim();
        const lab = /^\[([^\]]{1,40})\]\s*[:\-]?\s*/.exec(x.text) || /^\((Topic [^)]{1,30})\)\s*[:\-]?\s*/i.exec(x.text);
        if (lab) { x.label = lab[1].trim(); x.text = x.text.slice(lab[0].length).trim(); }
      });
      const kept = questions.filter(x => x.text);
      if (!kept.length) { problems.push('Student ' + n + '\'s copy has no numbered questions.'); return; }
      const already = students.find(x => x.n === n);
      if (already) { problems.push('Student ' + n + ' appears twice; the later copy was used.'); already.questions = kept; }
      else students.push({ n, questions: kept, guide: [] });
    });
    guides.forEach(sec => {
      const n = sec.n || lone;
      const st = students.find(x => x.n === n);
      if (!n || !st) { problems.push(n ? 'Student ' + n + ' has a review guide but no questions, so it was left out.' : 'A REVIEW GUIDE heading has no student number, so it was left out.'); return; }
      st.guide = readGuide(sec.lines);
    });
    if (students.length && copies.length) {
      if (!guides.length) problems.push('No "REVIEW GUIDE" part was found, so each copy is the questions only. Prompts written by this version ask for one.');
      else students.filter(x => !x.guide.length).forEach(x => problems.push('Student ' + x.n + ' has no review guide, so their copy is the questions only.'));
    }
    return { students, problems };
  }

  // A student's handout: page 1 is the test title, the name line, one line of
  // directions, and each question with its label and lines to write on; page 2, when
  // the AI wrote one, is the review guide (Jeff, 2026-12-04). Several students: each
  // starts on a new page. The student's name is added here, on the teacher's computer;
  // it was never in the prompt. One list of blocks is drawn three ways, as HTML for
  // Word's clipboard, as plain text, and as a Word file, so the three cannot disagree.
  //   handouts([{ name, n, questions, guide }], { title, style, lines })  ->  { html, text, title, directions, guideTitle, guideDirections }
  //   wordFile(same arguments)                                            ->  Uint8Array, a .docx
  function sheetText(options) {
    const o = options || {};
    const style = o.style === 'corrections' ? 'corrections' : 'retake';
    const base = String(o.title || 'Test');
    return {
      style,
      title: base + (style === 'corrections' ? ': Test Corrections' : ': Retake'),
      directions: style === 'corrections'
        ? 'For each question, explain in your own words why your first answer was not the best answer, and what idea the best answer depends on.'
        : 'Answer each question in a short paragraph. Use specific evidence.',
      guideTitle: base + ': Review Guide',
      guideDirections: style === 'corrections'
        ? 'Study these before you write your corrections. Use your notes and the reading to explain each key idea and term, then try the practice questions.'
        : 'Study these before your retake. Use your notes and the reading to explain each key idea and term, then try the practice questions.'
    };
  }
  // Writing lines under each question. Unless the teacher sets a number, as many as
  // fit, up to six, so the questions stay on page 1 and the guide starts on page 2: a
  // letter page holds about 31 writing lines once the heading and questions are on it.
  function linesFor(options, count) {
    const o = options || {};
    if (o.lines != null) return Math.max(0, Math.min(15, Number(o.lines) || 0));
    return Math.max(2, Math.min(6, Math.floor((31 - 2.2 * count) / Math.max(1, count))));
  }
  function blocks(list, options) {
    const s = sheetText(options);
    const pages = [];
    list.forEach(st => {
      s.lines = linesFor(options, (st.questions || []).length);
      // No Date line (Jeff, 2026-12-21): the name is the only thing a student writes in.
      const p1 = [{ k: 'title', text: s.title }, { k: 'name', name: st.name || '' }, { k: 'dir', text: s.directions }];
      (st.questions || []).forEach((q, i) => {
        p1.push({ k: 'q', num: i + 1, label: q.label || '', text: q.text });
        for (let j = 0; j < s.lines; j++) p1.push({ k: 'rule' });
      });
      pages.push(p1);
      const guide = (st.guide || []).filter(t => t.title || t.ideas.length || t.terms || t.practice);
      if (!guide.length) return;
      const p2 = [{ k: 'title', text: s.guideTitle }, { k: 'name', name: st.name || '' }, { k: 'dir', text: s.guideDirections }];
      guide.forEach(t => {
        p2.push({ k: 'topic', label: t.label || '', text: t.title || '' });
        if (t.ideas.length) { p2.push({ k: 'field', head: 'Key ideas' }); t.ideas.forEach(x => p2.push({ k: 'bullet', text: x })); }
        if (t.terms) p2.push({ k: 'field', head: 'Key terms', text: t.terms });
        if (t.practice) { p2.push({ k: 'field', head: 'Practice question', text: t.practice }); p2.push({ k: 'rule' }); p2.push({ k: 'rule' }); }
      });
      pages.push(p2);
    });
    return { s, pages };
  }
  function handouts(list, options) {
    const { s, pages } = blocks(list, options);
    const h = x => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const rule = '_'.repeat(78);
    // The look (Jeff, 2026-12-21): Georgia, a serif every computer and Google Docs has,
    // for the title and headings, bold and ruled; Calibri for reading. Topic labels read
    // "Topic 1.7", and each guide field opens with a small capital heading.
    const font = 'font-family:Calibri,Arial,sans-serif;';
    const serif = 'font-family:Georgia,Cambria,serif;';
    const html1 = b => {
      switch (b.k) {
        case 'title': return '<p style="' + serif + 'font-size:20pt;font-weight:bold;margin:0 0 8pt;padding-bottom:4pt;border-bottom:2pt solid #1F2A44;color:#1F2A44">' + h(b.text) + '</p>';
        case 'name': return '<p style="' + font + 'font-size:12pt;margin:0 0 6pt">Name: ' + (b.name ? '<b>' + h(b.name) + '</b>' : '_______________________________') + '</p>';
        case 'dir': return '<p style="' + font + 'font-size:11pt;font-style:italic;margin:0 0 8pt">' + h(b.text) + '</p>';
        case 'q': return '<p style="' + font + 'font-size:12pt;margin:14pt 0 4pt"><b>' + b.num + '.</b> ' + (b.label ? '<b style="color:#1F2A44">' + h(topicLabel(b.label)) + ':</b> ' : '') + h(b.text) + '</p>';
        case 'rule': return '<p style="' + font + 'font-size:12pt;margin:0;line-height:22pt;color:#999999">' + rule + '</p>';
        case 'topic': return '<p style="' + serif + 'font-size:14pt;font-weight:bold;margin:13pt 0 4pt;padding-bottom:2pt;border-bottom:1pt solid #8A94A6;color:#1F2A44">' + h(topicText(b)) + '</p>';
        case 'field': return '<p style="' + font + 'font-size:12pt;margin:5pt 0 1pt"><b style="font-size:10.5pt;letter-spacing:.5pt;text-transform:uppercase;color:#1F2A44">' + h(b.head) + '</b>' + (b.text ? '&nbsp;&nbsp; ' + h(b.text) : '') + '</p>';
        case 'bullet': return '<p style="' + font + 'font-size:12pt;margin:0 0 2pt 18pt">&bull; ' + h(b.text) + '</p>';
        default: return '';
      }
    };
    const html = '<html><body>' + pages.map((p, i) => (i ? '<br clear="all" style="page-break-before:always">' : '') + p.map(html1).join('')).join('') + '</body></html>';
    const text1 = b => {
      switch (b.k) {
        case 'title': case 'dir': return b.text;
        case 'name': return 'Name: ' + (b.name || '______________________');
        case 'q': return '\n' + b.num + '. ' + (b.label ? topicLabel(b.label) + ': ' : '') + b.text;
        case 'rule': return rule;
        case 'topic': return '\n' + topicText(b).toUpperCase();
        case 'field': return b.head + ':' + (b.text ? ' ' + b.text : '');
        case 'bullet': return '  - ' + b.text;
        default: return '';
      }
    };
    const text = pages.map(p => p.map(text1).join('\n') + '\n').join('\n\f\n');
    return { html, text, title: s.title, directions: s.directions, guideTitle: s.guideTitle, guideDirections: s.guideDirections };
  }

  // The Word file: a real .docx, built here with no library and no network. A .docx
  // is a zip of a few XML files; this writes them uncompressed ("stored"), which Word
  // reads like any other. Letter paper, one-inch side margins and three-quarter-inch top and bottom, so
  // a three-topic review guide fits its page (2026-12-21); Calibri, with Georgia headings.
  function xmlText(x) {
    return String(x == null ? '' : x).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function wordFile(list, options) {
    const { pages } = blocks(list, options);
    const run = (text, r) => '<w:r>' + (r ? '<w:rPr>' + r + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + xmlText(text) + '</w:t></w:r>';
    const para = (pPr, runs) => '<w:p><w:pPr>' + pPr + '</w:pPr>' + runs + '</w:p>';
    const sp = (before, after) => '<w:spacing w:before="' + before + '" w:after="' + after + '"/>';
    const SERIF = '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/>';
    const body = [];
    pages.forEach((p, i) => p.forEach((b, j) => {
      const brk = i && !j ? '<w:pageBreakBefore/>' : '';
      switch (b.k) {
        case 'title': body.push(para(brk + '<w:pBdr><w:bottom w:val="single" w:sz="16" w:space="4" w:color="1F2A44"/></w:pBdr>' + sp(0, 120), run(b.text, SERIF + '<w:b/><w:color w:val="1F2A44"/><w:sz w:val="38"/>'))); break;
        case 'name': body.push(para(brk + sp(0, 100), run('Name: ') + (b.name ? run(b.name, '<w:b/>') : run('_______________________________')))); break;
        case 'dir': body.push(para(brk + sp(0, 100), run(b.text, '<w:i/><w:sz w:val="22"/>'))); break;
        case 'q': body.push(para(brk + '<w:keepNext/>' + sp(280, 80), run(b.num + '. ', '<w:b/>') + (b.label ? run(topicLabel(b.label) + ': ', '<w:b/><w:color w:val="1F2A44"/>') : '') + run(b.text))); break;
        // A writing line: a tab out to the right margin with an underscore leader.
        case 'rule': body.push('<w:p><w:pPr>' + brk + '<w:tabs><w:tab w:val="right" w:leader="underscore" w:pos="9360"/></w:tabs><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:color w:val="999999"/></w:rPr><w:tab/></w:r></w:p>'); break;
        case 'topic': body.push(para(brk + '<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="8A94A6"/></w:pBdr>' + sp(180, 60), run(topicText(b), SERIF + '<w:b/><w:color w:val="1F2A44"/><w:sz w:val="28"/>'))); break;
        case 'field': body.push(para(brk + '<w:keepNext/>' + sp(100, 20), run(b.head, '<w:b/><w:caps/><w:color w:val="1F2A44"/><w:spacing w:val="10"/><w:sz w:val="21"/>') + (b.text ? run('   ' + b.text) : ''))); break;
        case 'bullet': body.push(para(brk + '<w:ind w:left="600" w:hanging="240"/>' + sp(0, 20), run('•\t' + b.text))); break;
      }
    }));
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const files = [
      ['[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
      ['_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="word/document.xml"/></Relationships>'],
      ['word/_rels/document.xml.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + R + '/styles" Target="styles.xml"/></Relationships>'],
      ['word/styles.xml', head + '<w:styles xmlns:w="' + W + '"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'],
      ['word/document.xml', head + '<w:document xmlns:w="' + W + '" xmlns:r="' + R + '"><w:body>' + body.join('')
        + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1440" w:bottom="1080" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>']
    ];
    return zipStore(files);
  }
  // A zip with every file stored, not compressed: the smallest correct zip writer.
  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcTable[i] = c >>> 0; }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const DATE = 33; // 1980-01-01: a fixed date, so the same handout gives the same bytes
    files.forEach(([name, text]) => {
      const nm = enc.encode(name);
      const data = enc.encode(text);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, DATE, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nm.length, 2], [28, 0, 2]]
        .forEach(([at, v, size]) => size === 4 ? local.setUint32(at, v, true) : local.setUint16(at, v, true));
      const cen = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, DATE, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nm.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
        .forEach(([at, v, size]) => size === 4 ? cen.setUint32(at, v, true) : cen.setUint16(at, v, true));
      parts.push(new Uint8Array(local.buffer), nm, data);
      central.push(new Uint8Array(cen.buffer), nm);
      offset += 30 + nm.length + data.length;
    });
    const cenSize = central.reduce((n, b) => n + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cenSize, 4], [16, offset, 4], [20, 0, 2]]
      .forEach(([at, v, size]) => size === 4 ? end.setUint32(at, v, true) : end.setUint16(at, v, true));
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
    let at = 0;
    all.forEach(b => { out.set(b, at); at += b.length; });
    return out;
  }

  return { VERSION, topicLabel, MAP_FORMAT, MAP_FORMATS, BY_LABEL, parseCsv, csvCell, norm, plain, display, parseMap, readExport, combineExports, match, mapFromExport,
    parseStandards, tagPrompt, parseTags, buildMap, analyze, planText, planCsv, reportRows, reportCsv, MIN_QUESTIONS, coverage, coverageCsv,
    retakePrompt, classPrompt, parseAiAnswer, handouts, wordFile };
});
