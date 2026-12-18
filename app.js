/* Kakuro app: screens, game play, settings, statistics and progress sharing. */
(function () {
  'use strict';
  const E = window.KakuroEngine;
  const VERSION = '0.1.0';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));

  // ---------------- storage ----------------
  const KEY = { settings: 'kakuro.settings', game: 'kakuro.game', stats: 'kakuro.stats', last: 'kakuro.lastChoice' };
  function load(k, fallback) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

  const DEFAULT_SETTINGS = { theme: 'system', accent: '#1D4ED8', largeNumbers: false, mistakes: 'check', showTimer: true, helper: true,
    highlightRuns: true, showRemaining: true, autoClearNotes: true, vibration: true, leftHanded: false };
  let settings = Object.assign({}, DEFAULT_SETTINGS, load(KEY.settings, {}));
  // stats.records: { [puzzleId]: {d: difficulty, n: size, t: seconds, at: ISO date, daily: 'YYYY-MM-DD'|undefined, h: hints} }
  let stats = Object.assign({ records: {}, started: 0 }, load(KEY.stats, {}));

  const ACCENTS = [['Blue', '#1D4ED8'], ['Amber', '#B45309'], ['Indigo', '#5145CD'], ['Teal', '#0F766E'], ['Rose', '#BE123C']];
  const DIFFS = [['Easy', 'Short sums, few options'], ['Medium', 'Some pair logic'], ['Hard', 'Longer runs'], ['Expert', 'May need trial']];
  const SIZES = [6, 7, 8, 9, 10, 12];
  const LIVE_MAX = 8; // sizes up to this are generated on the device; larger ones come from the bundled packs

  // ---------------- helpers ----------------
  function fmtTime(s) { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0'); }
  function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function hashRows(rows) { let h = 2166136261; const s = rows.join('|'); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  function sizeLabel(n) { return n + '×' + n; }
  function vibrate(ms) { if (settings.vibration && navigator.vibrate) try { navigator.vibrate(ms); } catch (e) { } }
  let toastTimer = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600); }

  function dialog(title, bodyNodes, actions) {
    const ov = $('#overlay');
    $('#dlg-title').textContent = title;
    const body = $('#dlg-body'); body.replaceChildren(...bodyNodes);
    const act = $('#dlg-actions'); act.replaceChildren();
    for (const a of actions) {
      const b = document.createElement('button'); b.textContent = a.label; if (a.cls) b.className = a.cls;
      b.addEventListener('click', () => { if (a.keepOpen !== true) closeDialog(); if (a.run) a.run(); });
      act.appendChild(b);
    }
    ov.hidden = false;
    const first = act.querySelector('button'); if (first) first.focus();
  }
  function closeDialog() { $('#overlay').hidden = true; }
  function p(text) { const el = document.createElement('p'); el.textContent = text; return el; }

  // ---------------- theme ----------------
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applySettings() {
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq && mq.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--accent', settings.accent);
    document.documentElement.style.setProperty('--num-scale', settings.largeNumbers ? '1.15' : '1');
    const meta = $('meta[name="theme-color"]'); if (meta) meta.content = dark ? '#0E1014' : '#FAFAF7';
    $('#pad').classList.toggle('left', !!settings.leftHanded);
    $('#timer').style.visibility = settings.showTimer ? 'visible' : 'hidden';
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', applySettings);

  // ---------------- navigation ----------------
  const SCREENS = ['menu', 'new', 'game', 'settings', 'stats', 'help'];
  function show(name, push) {
    if (!SCREENS.includes(name)) name = 'menu';
    for (const s of SCREENS) $('#screen-' + s).hidden = s !== name;
    if (name !== 'game') pauseClock(); else resumeClockIfPlaying();
    if (name === 'menu') renderMenu();
    if (name === 'new') renderNew();
    if (name === 'settings') renderSettings();
    if (name === 'stats') renderStats();
    if (name === 'help') renderHelp();
    if (push !== false) { const h = name === 'menu' ? '' : '#' + name; if (location.hash !== h) history.pushState({ s: name }, '', h || location.pathname + location.search); }
    window.scrollTo(0, 0);
  }
  window.addEventListener('popstate', () => { const h = location.hash.slice(1); if (h.startsWith('sync=')) return; show(h || 'menu', false); });
  document.addEventListener('click', e => {
    const go = e.target.closest('[data-go]'); if (go) { show(go.dataset.go); return; }
    if (e.target.closest('.back')) { if (history.length > 1 && location.hash) history.back(); else show('menu'); }
  });

  // ---------------- game state ----------------
  let game = null;   // {id, rows, n, difficulty, daily, vals[], notes[], hints, elapsed, updatedAt, solved, wrong[]}
  let model = null;  // engine model built from rows
  let sel = -1, notesMode = false, undoStack = [], redoStack = [];
  let clockStart = 0, clockTimer = 0, paused = false;

  function newGameFromPuzzle(puz, difficulty, daily) {
    const n = puz.rows.length;
    game = { id: hashRows(puz.rows), rows: puz.rows, n, difficulty, daily: daily || null,
      vals: new Array(n * n).fill(0), notes: new Array(n * n).fill(0), hints: 0, elapsed: 0, solved: false,
      updatedAt: Date.now(), hinted: [] };
    stats.started = (stats.started || 0) + 1; save(KEY.stats, stats);
    startGame();
  }
  function startGame() {
    model = E.fromSolution(game.rows);
    sel = model.whites.find(i => !game.vals[i]); if (sel === undefined) sel = model.whites[0];
    notesMode = false; undoStack = []; redoStack = []; paused = false;
    game.wrong = [];
    buildBoard($('#board'), model, true);
    $('#puzzle-name').textContent = (game.daily ? 'Daily · ' : game.difficulty + ' · ') + sizeLabel(game.n);
    renderGame();
    persist();
    show('game');
  }
  function persist() { if (game) { game.updatedAt = Date.now(); save(KEY.game, game); } }

  // clock
  function elapsedNow() { return game ? game.elapsed + (clockStart ? (Date.now() - clockStart) / 1000 : 0) : 0; }
  function tick() { $('#timer').textContent = fmtTime(elapsedNow()); }
  function startClock() { if (!game || game.solved || paused || clockStart) return; clockStart = Date.now(); clockTimer = setInterval(tick, 500); tick(); }
  function pauseClock() { if (clockStart && game) { game.elapsed = elapsedNow(); clockStart = 0; clearInterval(clockTimer); persist(); } }
  function resumeClockIfPlaying() { if (game && !game.solved && !paused && !$('#screen-game').hidden) startClock(); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseClock(); else resumeClockIfPlaying(); });
  window.addEventListener('pagehide', pauseClock);

  // ---------------- board rendering ----------------
  function buildBoard(el, m, interactive) {
    el.style.setProperty('--n', m.n);
    el.replaceChildren();
    const frag = document.createDocumentFragment();
    const across = {}, down = {};
    for (const run of m.runs) (run.dir ? down : across)[run.head] = run;
    for (let i = 0; i < m.n * m.n; i++) {
      const r = Math.floor(i / m.n), c = i % m.n;
      let cell;
      if (m.blocks[r][c]) {
        cell = document.createElement('div');
        const a = across[i], d = down[i];
        if (a || d) {
          cell.className = 'cell clue';
          const label = [];
          if (a) { const s = document.createElement('span'); s.className = 'across'; s.textContent = a.sum; cell.appendChild(s); label.push('across ' + a.sum); }
          if (d) { const s = document.createElement('span'); s.className = 'down'; s.textContent = d.sum; cell.appendChild(s); label.push('down ' + d.sum); }
          cell.setAttribute('aria-label', 'Clue ' + label.join(', '));
        } else cell.className = 'cell block';
      } else {
        cell = document.createElement(interactive ? 'button' : 'div');
        cell.className = 'cell white';
        cell.dataset.i = i;
        if (interactive) { cell.type = 'button'; cell.tabIndex = -1; }
        const v = document.createElement('span'); v.className = 'val'; cell.appendChild(v);
        const nt = document.createElement('span'); nt.className = 'notes';
        for (let d = 1; d <= 9; d++) nt.appendChild(document.createElement('span'));
        cell.appendChild(nt);
      }
      frag.appendChild(cell);
    }
    el.appendChild(frag);
  }

  function runOf(i, dir) { return model.runs[model.cellRuns[i][dir]]; }
  function renderGame() {
    if (!game || !model) return;
    const board = $('#board');
    const cells = board.children;
    const selRuns = sel >= 0 && settings.highlightRuns ? new Set([...runOf(sel, 0).cells, ...runOf(sel, 1).cells]) : new Set();
    const wrong = new Set(game.wrong || []);
    if (settings.mistakes === 'instant') for (const i of model.whites) if (game.vals[i] && game.vals[i] !== model.solution[i]) wrong.add(i);
    // duplicates inside a run are always flagged: they break the rules, so they are not a spoiler
    const dup = new Set();
    for (const run of model.runs) {
      const seen = {};
      for (const i of run.cells) { const v = game.vals[i]; if (!v) continue; if (seen[v] !== undefined) { dup.add(i); dup.add(seen[v]); } else seen[v] = i; }
    }
    const hinted = new Set(game.hinted || []);
    for (const i of model.whites) {
      const el = cells[i];
      const v = game.vals[i];
      el.children[0].textContent = v ? v : '';
      const nm = v ? 0 : game.notes[i];
      const spans = el.children[1].children;
      for (let d = 1; d <= 9; d++) spans[d - 1].textContent = nm & (1 << d) ? d : '';
      el.classList.toggle('selected', i === sel);
      el.classList.toggle('in-run', selRuns.has(i));
      el.classList.toggle('dup', dup.has(i));
      el.classList.toggle('wrong', wrong.has(i));
      el.classList.toggle('hinted', hinted.has(i));
      const r = Math.floor(i / model.n), c = i % model.n;
      el.setAttribute('aria-label', 'Row ' + r + ' column ' + c + (v ? ', ' + v : ', empty'));
    }
    // dim clues whose run is complete and correct-looking (sum reached, no duplicates)
    for (const run of model.runs) {
      const head = cells[run.head]; const span = head.querySelector(run.dir ? '.down' : '.across');
      let s = 0, full = true; for (const i of run.cells) { if (!game.vals[i]) full = false; s += game.vals[i]; }
      const done = full && s === run.sum && !run.cells.some(i => dup.has(i));
      span.classList.toggle('done', done); head.classList.toggle('done', head.querySelector('.done') !== null);
    }
    board.classList.toggle('solved', !!game.solved);
    board.classList.toggle('paused', paused);
    $('#paused-cover').hidden = !paused;
    $('#btn-notes').setAttribute('aria-pressed', String(notesMode));
    $('#pad').classList.toggle('notes-mode', notesMode);
    $('#btn-undo').disabled = !undoStack.length;
    $('#btn-redo').disabled = !redoStack.length;
    $('#btn-check').hidden = settings.mistakes === 'off';
    renderHelper();
    tick();
  }

  function renderHelper() {
    const h = $('#helper');
    h.hidden = !settings.helper;
    if (!settings.helper || sel < 0 || !game) return;
    h.replaceChildren();
    for (const dir of [0, 1]) {
      const run = runOf(sel, dir);
      let used = 0, s = 0, placed = [];
      for (const i of run.cells) if (game.vals[i] && i !== sel) { used |= 1 << game.vals[i]; s += game.vals[i]; placed.push(game.vals[i]); }
      const emptyCount = run.cells.filter(i => !game.vals[i] || i === sel).length;
      const left = run.sum - s;
      const combos = E.combosFor(emptyCount, left, used);
      const line = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = (dir ? 'Down ' : 'Across ') + run.sum + ' in ' + run.cells.length + (placed.length ? ' · ' + placed.sort((a, c) => a - c).join(', ') + ' placed' : '');
      line.appendChild(b);
      const t = document.createElement('div');
      let txt;
      if (!combos.length) txt = placed.length ? 'No combination fits — check this run' : 'No combination fits';
      else {
        const shown = combos.slice(0, 6).map(c => c.join('+')).join(', ') + (combos.length > 6 ? ' … (' + combos.length + ' sets)' : '');
        txt = settings.showRemaining && placed.length ? left + ' left in ' + emptyCount + (emptyCount === 1 ? ' cell: ' : ' cells: ') + shown : shown;
      }
      t.textContent = txt;
      if (!combos.length) t.className = 'muted';
      line.appendChild(t);
      h.appendChild(line);
    }
  }

  // ---------------- input ----------------
  function snapshot(i) { return { i, v: game.vals[i], n: game.notes[i], peers: null }; }
  function enter(d) {
    if (!game || game.solved || paused || sel < 0) return;
    const i = sel;
    if (notesMode && d) {
      if (game.vals[i]) return;
      pushUndo([{ i, v: game.vals[i], n: game.notes[i] }]);
      game.notes[i] ^= 1 << d;
    } else {
      const newV = d && game.vals[i] === d ? 0 : d; // tapping the same digit again clears it
      if (newV === game.vals[i] && !(d === 0 && game.notes[i])) return;
      const changes = [{ i, v: game.vals[i], n: game.notes[i] }];
      if (newV && settings.autoClearNotes) {
        for (const dir of [0, 1]) for (const j of runOf(i, dir).cells) if (j !== i && (game.notes[j] & (1 << newV))) changes.push({ i: j, v: game.vals[j], n: game.notes[j] });
      }
      pushUndo(changes);
      game.vals[i] = newV;
      if (d === 0) game.notes[i] = 0;
      if (newV && settings.autoClearNotes) for (const c of changes) if (c.i !== i) game.notes[c.i] &= ~(1 << newV);
      game.wrong = (game.wrong || []).filter(x => x !== i);
      vibrate(8);
    }
    startClock();
    persist();
    renderGame();
    if (!notesMode) checkSolved();
  }
  function pushUndo(changes) { undoStack.push(changes); if (undoStack.length > 500) undoStack.shift(); redoStack = []; }
  function applyHistory(from, to) {
    const changes = from.pop(); if (!changes) return;
    const back = changes.map(c => ({ i: c.i, v: game.vals[c.i], n: game.notes[c.i] }));
    for (const c of changes) { game.vals[c.i] = c.v; game.notes[c.i] = c.n; }
    to.push(back);
    sel = changes[0].i;
    persist(); renderGame();
  }
  function moveSel(dr, dc) {
    if (!model) return;
    const n = model.n; let r = Math.floor(sel / n), c = sel % n;
    for (let k = 0; k < n * n; k++) {
      r += dr; c += dc;
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      if (!model.blocks[r][c]) { sel = r * n + c; renderGame(); return; }
    }
  }
  function nextEmpty(back) {
    const w = model.whites; let k = w.indexOf(sel);
    for (let t = 0; t < w.length; t++) { k = (k + (back ? -1 : 1) + w.length) % w.length; if (!game.vals[w[k]]) { sel = w[k]; renderGame(); return; } }
  }
  function check() {
    if (!game || game.solved) return;
    game.wrong = model.whites.filter(i => game.vals[i] && game.vals[i] !== model.solution[i]);
    persist(); renderGame();
    toast(game.wrong.length ? game.wrong.length + (game.wrong.length === 1 ? ' square is' : ' squares are') + ' wrong' : 'No mistakes so far');
  }
  function hint() {
    if (!game || game.solved || paused) return;
    let i = sel;
    if (i < 0 || game.vals[i] === model.solution[i]) i = model.whites.find(j => game.vals[j] !== model.solution[j]);
    if (i === undefined) return;
    pushUndo([{ i, v: game.vals[i], n: game.notes[i] }]);
    game.vals[i] = model.solution[i]; game.notes[i] = 0; game.hints++;
    game.hinted = (game.hinted || []).concat(i);
    game.wrong = (game.wrong || []).filter(x => x !== i);
    sel = i; startClock(); persist(); renderGame(); checkSolved();
  }
  function restart() {
    dialog('Restart this puzzle?', [p('Your entries and notes will be cleared. The timer keeps running.')], [
      { label: 'Restart', cls: 'danger', run: () => { game.vals.fill(0); game.notes.fill(0); game.wrong = []; game.hinted = []; undoStack = []; redoStack = []; persist(); renderGame(); } },
      { label: 'Cancel' }]);
  }
  function togglePause() {
    if (!game || game.solved) return;
    paused = !paused;
    if (paused) pauseClock(); else startClock();
    renderGame();
  }

  function checkSolved() {
    if (!game || game.solved) return;
    if (!model.whites.every(i => game.vals[i] === model.solution[i])) return;
    pauseClock();
    game.solved = true;
    const t = Math.round(game.elapsed);
    const prev = stats.records[game.id];
    if (!prev || t < prev.t) stats.records[game.id] = { d: game.difficulty, n: game.n, t, at: new Date().toISOString(), daily: game.daily || undefined, h: game.hints };
    save(KEY.stats, stats);
    persist();
    renderGame();
    vibrate([20, 40, 20]);
    const best = bestTime(game.difficulty, game.n);
    const body = [p('Time: ' + fmtTime(t) + (game.hints ? ' · ' + game.hints + (game.hints === 1 ? ' hint' : ' hints') : ''))];
    if (best === t && Object.keys(stats.records).length > 1) body.push(p('New best for ' + game.difficulty + ' ' + sizeLabel(game.n) + '!'));
    if (game.daily) body.push(p('Daily streak: ' + streak().current + ' days'));
    dialog('Solved!', body, [
      { label: 'New game', cls: 'primary', run: () => show('new') },
      { label: 'Menu', run: () => show('menu') },
      { label: 'Look at the grid' }]);
  }

  // board taps
  $('#board').addEventListener('click', e => {
    const c = e.target.closest('.cell.white'); if (!c) return;
    if (paused) return;
    sel = +c.dataset.i; renderGame();
  });
  $('#pad').addEventListener('click', e => { const b = e.target.closest('button'); if (b) enter(+b.dataset.n); });
  $('#btn-undo').addEventListener('click', () => applyHistory(undoStack, redoStack));
  $('#btn-redo').addEventListener('click', () => applyHistory(redoStack, undoStack));
  $('#btn-notes').addEventListener('click', () => { notesMode = !notesMode; renderGame(); });
  $('#btn-check').addEventListener('click', check);
  $('#btn-hint').addEventListener('click', hint);
  $('#btn-restart').addEventListener('click', restart);
  $('#btn-pause').addEventListener('click', togglePause);
  $('#btn-resume').addEventListener('click', togglePause);

  document.addEventListener('keydown', e => {
    if (!$('#overlay').hidden) { if (e.key === 'Escape') closeDialog(); return; }
    if ($('#screen-game').hidden || !game) return;
    if (e.target.matches && e.target.matches('input, textarea')) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); if (e.shiftKey) applyHistory(redoStack, undoStack); else applyHistory(undoStack, redoStack); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'Y')) { e.preventDefault(); applyHistory(redoStack, undoStack); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[1-9]$/.test(k)) { enter(+k); e.preventDefault(); }
    else if (k === '0' || k === 'Backspace' || k === 'Delete') { enter(0); e.preventDefault(); }
    else if (k === 'ArrowUp') { moveSel(-1, 0); e.preventDefault(); }
    else if (k === 'ArrowDown') { moveSel(1, 0); e.preventDefault(); }
    else if (k === 'ArrowLeft') { moveSel(0, -1); e.preventDefault(); }
    else if (k === 'ArrowRight') { moveSel(0, 1); e.preventDefault(); }
    else if (k === 'Tab') { nextEmpty(e.shiftKey); e.preventDefault(); }
    else if (k === 'n' || k === 'N') { notesMode = !notesMode; renderGame(); }
    else if (k === 'c' || k === 'C') { if (settings.mistakes !== 'off') check(); }
    else if (k === 'h' || k === 'H') hint();
    else if (k === 'r' || k === 'R') restart();
    else if (k === ' ') { togglePause(); e.preventDefault(); }
  });

  // ---------------- puzzles ----------------
  function pickFromPack(n, difficulty) {
    const pack = (window.KAKURO_PACKS || []).filter(p => p.n === n && p.difficulty === difficulty);
    const all = (window.KAKURO_PACKS || []).filter(p => p.n === n);
    const pool = pack.length ? pack : all;
    if (!pool.length) return null;
    const unsolved = pool.filter(p => !stats.records[hashRows(p.rows)]);
    const from = unsolved.length ? unsolved : pool;
    return from[Math.floor(Math.random() * from.length)];
  }
  function makePuzzle(n, difficulty, seed) {
    if (n > LIVE_MAX) return pickFromPack(n, difficulty) || E.generate(n, difficulty, seed, 8000);
    return E.generate(n, difficulty, seed, 4000) || pickFromPack(n, difficulty);
  }
  function startNew(n, difficulty) {
    const btn = $('#btn-start'); btn.disabled = true; const old = btn.lastChild.textContent; btn.lastChild.textContent = 'Making a puzzle…';
    setTimeout(() => {
      const puz = makePuzzle(n, difficulty);
      btn.disabled = false; btn.lastChild.textContent = old;
      if (!puz) { toast('Could not make a puzzle of that size. Try again or pick a smaller grid.'); return; }
      save(KEY.last, { n, difficulty });
      newGameFromPuzzle(puz, difficulty);
    }, 30);
  }
  function dailySeed(dateStr) { let h = 7; for (const ch of 'kakuro-daily-' + dateStr) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0; return h || 1; }
  function startDaily() {
    const d = today();
    if (game && game.daily === d && !game.solved) { startGame(); return; }
    const rec = Object.values(stats.records).find(r => r.daily === d);
    toast('Making today\u2019s puzzle…');
    setTimeout(() => {
      // same seed everywhere: the daily puzzle is identical on every device
      const puz = E.generate(8, 'Medium', dailySeed(d), 20000);
      if (!puz) { toast('Could not make today\u2019s puzzle'); return; }
      newGameFromPuzzle(puz, 'Medium', d);
      if (rec) toast('You already solved today\u2019s puzzle. Playing again won\u2019t change your streak.');
    }, 30);
  }

  // ---------------- screens ----------------
  function renderMenu() {
    const g = load(KEY.game, null);
    if (g && !g.solved && g.rows) {
      if (!game || game.id !== g.id) game = g;
      $('#btn-continue').hidden = false;
      $('#continue-title').textContent = (g.daily ? 'Daily' : g.difficulty) + ' · ' + sizeLabel(g.n);
      const filled = g.vals.filter(v => v).length;
      const total = E.fromSolution(g.rows).whites.length;
      $('#continue-sub').textContent = fmtTime(g.elapsed) + ' played · ' + filled + ' of ' + total + ' squares filled';
    } else $('#btn-continue').hidden = true;
    const st = streak();
    const doneToday = Object.values(stats.records).some(r => r.daily === today());
    $('#daily-sub').textContent = doneToday ? 'Solved today ✓ · streak: ' + st.current + (st.current === 1 ? ' day' : ' days') : 'A new 8×8 every day' + (st.current ? ' · streak: ' + st.current + (st.current === 1 ? ' day' : ' days') : '');
  }
  $('#btn-continue').addEventListener('click', () => { if (game) { model = null; startGameResume(); } });
  function startGameResume() {
    model = E.fromSolution(game.rows);
    sel = model.whites.find(i => !game.vals[i]); if (sel === undefined) sel = model.whites[0];
    notesMode = false; undoStack = []; redoStack = []; paused = false;
    buildBoard($('#board'), model, true);
    $('#puzzle-name').textContent = (game.daily ? 'Daily · ' : game.difficulty + ' · ') + sizeLabel(game.n);
    renderGame(); show('game');
  }
  $('#btn-daily').addEventListener('click', startDaily);

  let choice = Object.assign({ n: 8, difficulty: 'Medium' }, load(KEY.last, {}));
  function renderNew() {
    const sp = $('#size-pills'); sp.replaceChildren();
    for (const n of SIZES) {
      const b = document.createElement('button'); b.className = 'pill'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(choice.n === n)); b.textContent = sizeLabel(n);
      b.addEventListener('click', () => { choice.n = n; renderNew(); }); sp.appendChild(b);
    }
    const dp = $('#diff-pills'); dp.replaceChildren();
    for (const [d, sub] of DIFFS) {
      const b = document.createElement('button'); b.className = 'pill'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(choice.difficulty === d));
      b.append(d); const s = document.createElement('small'); s.textContent = sub; b.appendChild(s);
      b.addEventListener('click', () => { choice.difficulty = d; renderNew(); }); dp.appendChild(b);
    }
    const packCount = (window.KAKURO_PACKS || []).filter(p => p.n === choice.n && p.difficulty === choice.difficulty).length;
    $('#new-note').textContent = choice.n > LIVE_MAX ? 'Big grids come from a built-in set of ' + packCount + ' puzzles at this level.' : 'A fresh puzzle with exactly one solution is made on your device.';
  }
  $('#btn-start').addEventListener('click', () => startNew(choice.n, choice.difficulty));

  function renderSettings() {
    for (const seg of $$('.seg[data-setting]')) for (const b of $$('button', seg)) b.setAttribute('aria-pressed', String(settings[seg.dataset.setting] === b.dataset.v));
    for (const inp of $$('input[data-setting]')) inp.checked = !!settings[inp.dataset.setting];
    const sw = $('#swatches'); sw.replaceChildren();
    for (const [name, col] of ACCENTS) {
      const b = document.createElement('button'); b.style.background = col; b.setAttribute('aria-label', name + ' accent');
      b.setAttribute('aria-pressed', String(settings.accent.toLowerCase() === col.toLowerCase()));
      b.addEventListener('click', () => { settings.accent = col; saveSettings(); renderSettings(); }); sw.appendChild(b);
    }
    $('#version').textContent = VERSION;
  }
  function saveSettings() { save(KEY.settings, settings); applySettings(); if (game && model) renderGame(); }
  for (const seg of $$('.seg[data-setting]')) seg.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; settings[seg.dataset.setting] = b.dataset.v; saveSettings(); renderSettings(); });
  for (const inp of $$('input[data-setting]')) inp.addEventListener('change', () => { settings[inp.dataset.setting] = inp.checked; saveSettings(); });
  $('#btn-reset').addEventListener('click', () => dialog('Reset statistics?', [p('This clears solved puzzles, best times and your daily streak on this device. It cannot be undone.')], [
    { label: 'Reset', cls: 'danger', run: () => { stats = { records: {}, started: 0 }; save(KEY.stats, stats); toast('Statistics reset'); } }, { label: 'Cancel' }]));

  function bestTime(d, n) { let b = null; for (const r of Object.values(stats.records)) if (r.d === d && (n == null || r.n === n) && (b === null || r.t < b)) b = r.t; return b; }
  function streak() {
    const days = new Set(Object.values(stats.records).map(r => r.daily).filter(Boolean));
    let best = 0, run = 0, prev = null;
    for (const d of Array.from(days).sort()) { const t = Date.parse(d + 'T12:00:00'); run = prev !== null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = t; }
    let current = 0; const dt = new Date(); dt.setHours(12, 0, 0, 0);
    const key = x => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    if (!days.has(key(dt))) dt.setDate(dt.getDate() - 1); // today not done yet: the streak still counts until midnight
    while (days.has(key(dt))) { current++; dt.setDate(dt.getDate() - 1); }
    return { current, best };
  }
  function renderStats() {
    const recs = Object.values(stats.records);
    const st = streak();
    const tiles = $('#stat-tiles'); tiles.replaceChildren();
    for (const [val, label] of [[recs.length, 'Solved'], [st.current, 'Daily streak'], [st.best, 'Best streak']]) {
      const t = document.createElement('div'); t.className = 'tile'; const b = document.createElement('b'); b.textContent = val; const s = document.createElement('small'); s.textContent = label; t.append(b, s); tiles.appendChild(t);
    }
    const tbl = $('#stats-table'); tbl.replaceChildren();
    const head = document.createElement('tr'); for (const h of ['Difficulty', 'Solved', 'Best', 'Average']) { const th = document.createElement('th'); th.textContent = h; head.appendChild(th); } tbl.appendChild(head);
    for (const [d] of DIFFS) {
      const rs = recs.filter(r => r.d === d);
      const tr = document.createElement('tr');
      const avg = rs.length ? rs.reduce((s, r) => s + r.t, 0) / rs.length : null;
      for (const v of [d, rs.length, rs.length ? fmtTime(Math.min(...rs.map(r => r.t))) : '–', avg !== null ? fmtTime(avg) : '–']) { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); }
      tbl.appendChild(tr);
    }
  }
  let helpBuilt = false;
  function renderHelp() {
    if (helpBuilt) return; helpBuilt = true;
    const m = E.fromSolution(['###', '#13', '#79']);
    const el = $('#help-board'); buildBoard(el, m, false);
    for (const i of m.whites) el.children[i].children[0].textContent = m.solution[i];
  }

  // ---------------- progress sharing ----------------
  // Progress is packed into a link: deflate-compressed JSON, base64url, after #sync=
  async function packProgress() {
    const g = load(KEY.game, null);
    const data = { v: 1, at: Date.now(), records: stats.records, started: stats.started || 0, game: g && !g.solved ? g : null };
    const json = JSON.stringify(data);
    let bytes = new TextEncoder().encode(json), tag = 'j';
    if (window.CompressionStream) {
      const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      bytes = new Uint8Array(await new Response(cs).arrayBuffer()); tag = 'z';
    }
    let bin = ''; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return tag + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function unpackProgress(code) {
    const tag = code[0]; const b64 = code.slice(1).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64); let bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (tag === 'z') { const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')); bytes = new Uint8Array(await new Response(ds).arrayBuffer()); }
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || data.v !== 1 || typeof data.records !== 'object') throw new Error('bad data');
    return data;
  }
  function mergeProgress(data) {
    let added = 0, improved = 0;
    for (const [id, r] of Object.entries(data.records || {})) {
      if (!r || typeof r.t !== 'number') continue;
      const mine = stats.records[id];
      if (!mine) { stats.records[id] = r; added++; }
      else if (r.t < mine.t) { stats.records[id] = Object.assign({}, mine, { t: r.t, h: r.h }); improved++; }
    }
    stats.started = Math.max(stats.started || 0, data.started || 0);
    save(KEY.stats, stats);
    let tookGame = false;
    const mineGame = load(KEY.game, null);
    const theirs = data.game;
    if (theirs && theirs.rows && !stats.records[theirs.id] && (!mineGame || mineGame.solved || (theirs.updatedAt || 0) > (mineGame.updatedAt || 0))) {
      save(KEY.game, theirs); game = theirs; tookGame = true;
    }
    return { added, improved, tookGame };
  }
  function syncBase() {
    // the link must point at where the app is hosted; a local file path only works on this computer
    return location.href.split('#')[0];
  }
  async function shareProgress() {
    try {
      const code = await packProgress();
      const url = syncBase() + '#sync=' + code;
      if (navigator.share && location.protocol === 'https:') {
        try { await navigator.share({ title: 'Kakuro progress', text: 'Open this on your other device to sync Kakuro progress:', url }); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }
      }
      const ta = document.createElement('textarea'); ta.readOnly = true; ta.value = url;
      dialog('Sync link', [p('Send this link to your other device, for example in WhatsApp, and open it there.'), ta], [
        { label: 'Copy link', cls: 'primary', keepOpen: true, run: async () => { try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch (e) { ta.select(); document.execCommand('copy'); toast('Link copied'); } } },
        { label: 'Done' }]);
    } catch (e) { toast('Could not make a sync link'); }
  }
  async function importCode(code) {
    try {
      const data = await unpackProgress(code);
      const theirCount = Object.keys(data.records || {}).length;
      dialog('Sync progress?', [p('This link holds ' + theirCount + ' solved ' + (theirCount === 1 ? 'puzzle' : 'puzzles') + (data.game ? ' and a game in progress' : '') + '. It will be merged with this device: nothing here is lost, best times are kept.')], [
        { label: 'Merge', cls: 'primary', run: () => { const r = mergeProgress(data); toast('Synced: ' + r.added + ' new, ' + r.improved + ' faster times' + (r.tookGame ? ', game in progress updated' : '')); show('menu'); } },
        { label: 'Cancel' }]);
    } catch (e) { toast('That sync link is not valid'); }
  }
  $('#btn-share').addEventListener('click', shareProgress);
  $('#btn-share2').addEventListener('click', shareProgress);
  $('#btn-import').addEventListener('click', () => {
    const ta = document.createElement('textarea'); ta.placeholder = 'Paste the sync link here';
    dialog('Import progress', [p('Paste a sync link from your other device.'), ta], [
      { label: 'Import', cls: 'primary', run: () => { const m = ta.value.match(/#sync=([\w-]+)/) || ta.value.trim().match(/^([jz][\w-]+)$/); if (m) importCode(m[1]); else toast('No sync link found in that text'); } },
      { label: 'Cancel' }]);
  });

  // ---------------- install (PWA) ----------------
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#btn-install').hidden = false; });
  $('#btn-install').addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#btn-install').hidden = true; });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }

  // ---------------- start ----------------
  applySettings();
  const saved = load(KEY.game, null);
  if (saved && saved.rows) game = saved;
  const h = location.hash.slice(1);
  if (h.startsWith('sync=')) { history.replaceState(null, '', location.pathname + location.search); show('menu', false); importCode(h.slice(5)); }
  else if (h === 'game' && game && !game.solved) startGameResume();
  else show(h && h !== 'game' ? h : 'menu', false);
})();
