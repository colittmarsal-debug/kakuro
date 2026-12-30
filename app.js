/* Kakuro app: screens, game play, saved games, history, settings, statistics, sync and backup. */
(function () {
  'use strict';
  const E = window.KakuroEngine;
  const H = window.KakuroHistory;
  const VERSION = '0.3.0';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));

  // ---------------- storage ----------------
  const KEY = { settings: 'kakuro.settings', games: 'kakuro.games', current: 'kakuro.current', oldGame: 'kakuro.game',
    stats: 'kakuro.stats', last: 'kakuro.lastChoice', sync: 'kakuro.sync' };
  function load(k, fallback) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Could not save: storage is full'); } }

  const DEFAULT_SETTINGS = { theme: 'system', accent: '#1D4ED8', largeNumbers: false, mistakes: 'check', showTimer: true, helper: true,
    highlightRuns: true, showRemaining: true, showSums: false, autoClearNotes: true, vibration: true, leftHanded: false };
  let settings = Object.assign({}, DEFAULT_SETTINGS, load(KEY.settings, {}));
  if (!settings.v03) { settings.v03 = true; settings.helper = true; settings.showSums = false; save(KEY.settings, settings); }
  // stats.records: { [puzzleId]: {d, n, t (seconds), at (ISO), daily?, h} } = best result per puzzle
  let stats = Object.assign({ records: {}, started: 0 }, load(KEY.stats, {}));
  let syncMeta = Object.assign({ lastShareAt: 0 }, load(KEY.sync, {}));
  const MAX_SAVED = 5;

  // unfinished games (up to 5); migrate the single saved game of v0.1
  let games = load(KEY.games, null);
  if (!games) {
    games = [];
    const old = load(KEY.oldGame, null);
    if (old && old.rows && !old.solved) games.push(Object.assign({ uid: uid(), startedAt: old.updatedAt || Date.now(), name: '', desc: '' }, old));
    save(KEY.games, games);
    try { localStorage.removeItem(KEY.oldGame); } catch (e) { }
  }

  const ACCENTS = [['Blue', '#1D4ED8'], ['Amber', '#B45309'], ['Indigo', '#5145CD'], ['Teal', '#0F766E'], ['Rose', '#BE123C']];
  const DIFFS = [['Easy', 'Short sums, few options'], ['Medium', 'Some pair logic'], ['Hard', 'Longer runs'], ['Expert', 'May need trial']];
  const SIZES = [6, 7, 8, 9, 10, 12, 20];
  const LIVE_MAX = 8; // sizes up to this are generated on the device; larger ones come from the bundled packs

  // ---------------- helpers ----------------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function fmtTime(s) { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0'); }
  function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function today() { return dayKey(new Date()); }
  function fmtDate(ms) { return ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
  function hashRows(rows) { let h = 2166136261; const s = rows.join('|'); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  function sizeLabel(n) { return n + '×' + n; }
  function plural(k, one, many) { return k + ' ' + (k === 1 ? one : (many || one + 's')); }
  function vibrate(ms) { if (settings.vibration && navigator.vibrate) try { navigator.vibrate(ms); } catch (e) { } }
  function gameTitle(g) { return g.name || ((g.daily ? 'Daily ' + g.daily : g.difficulty) + ' · ' + sizeLabel(g.n)); }
  let toastTimer = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2800); }

  function el(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) { if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    if (kids) for (const k of kids) if (k) e.append(k);
    return e;
  }
  function p(text) { return el('p', { text }); }
  function dialog(title, bodyNodes, actions) {
    $('#dlg-title').textContent = title;
    $('#dlg-body').replaceChildren(...bodyNodes);
    const act = $('#dlg-actions'); act.replaceChildren();
    for (const a of actions) {
      const b = el('button', { text: a.label }); if (a.cls) b.className = a.cls;
      b.addEventListener('click', () => { if (a.keepOpen !== true) closeDialog(); if (a.run) a.run(); });
      act.appendChild(b);
    }
    $('#overlay').hidden = false;
    const focus = $('#dlg-body input, #dlg-body textarea') || act.querySelector('button'); if (focus) focus.focus();
  }
  function closeDialog() { $('#overlay').hidden = true; }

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
  const SCREENS = ['menu', 'new', 'game', 'saved', 'history', 'settings', 'stats', 'help'];
  function show(name, push) {
    if (!SCREENS.includes(name)) name = 'menu';
    if (name === 'game' && !game) name = 'menu';
    for (const s of SCREENS) $('#screen-' + s).hidden = s !== name;
    if (name !== 'game') pauseClock(); else { resumeClockIfPlaying(); layoutBoard(); }
    if (name === 'menu') renderMenu();
    if (name === 'new') renderNew();
    if (name === 'saved') renderSaved();
    if (name === 'history') renderHistory(true);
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
  let game = null;   // the open unfinished game (one of `games`)
  let model = null;  // engine model built from game.rows
  let sel = -1, notesMode = false, undoStack = [], redoStack = [];
  let clockStart = 0, clockTimer = 0, paused = false;

  function saveGames() { save(KEY.games, games); }
  function persist() { if (game && !game.solved) { game.updatedAt = Date.now(); saveGames(); save(KEY.current, game.uid); } }
  function newGameFromPuzzle(puz, difficulty, daily) {
    if (games.length >= MAX_SAVED) { tooManyGames(() => newGameFromPuzzle(puz, difficulty, daily)); return; }
    const n = puz.rows.length;
    game = { uid: uid(), id: hashRows(puz.rows), rows: puz.rows, n, difficulty, daily: daily || null, name: '', desc: '',
      vals: new Array(n * n).fill(0), notes: new Array(n * n).fill(0), hints: 0, hinted: [], elapsed: 0,
      startedAt: Date.now(), updatedAt: Date.now() };
    games.unshift(game);
    stats.started = (stats.started || 0) + 1; save(KEY.stats, stats);
    openGame(game, true);
  }
  function tooManyGames(then) {
    dialog('5 unfinished games', [p('You can keep up to 5 unfinished games. Delete one to start a new puzzle, or finish one first.')], [
      { label: 'Delete the oldest and continue', cls: 'danger', run: () => { const oldest = games.slice().sort((a, b) => a.updatedAt - b.updatedAt)[0]; games = games.filter(g => g !== oldest); saveGames(); then(); } },
      { label: 'Open saved games', run: () => show('saved') },
      { label: 'Cancel' }]);
  }
  function openGame(g, fresh) {
    pauseClock();
    game = g; model = E.fromSolution(game.rows);
    sel = model.whites.find(i => !game.vals[i]); if (sel === undefined) sel = model.whites[0];
    notesMode = false; undoStack = []; redoStack = []; paused = false; game.wrong = [];
    buildBoard($('#board'), model, true);
    zoom = autoZoom();
    renderTitle(); persist();
    show('game');
    renderGame(); scrollToSel();
    if (fresh && game.n > LIVE_MAX) toast('Pinch or use + and − to zoom');
  }
  function renderTitle() {
    $('#puzzle-name').textContent = (game.daily ? 'Daily · ' : game.difficulty + ' · ') + sizeLabel(game.n);
    $('#game-label').textContent = game.name || '';
  }

  // clock
  function elapsedNow() { return game ? game.elapsed + (clockStart ? (Date.now() - clockStart) / 1000 : 0) : 0; }
  function tick() { $('#timer').textContent = fmtTime(elapsedNow()); }
  function startClock() { if (!game || game.solved || paused || clockStart) return; clockStart = Date.now(); clockTimer = setInterval(tick, 500); tick(); }
  function pauseClock() { if (clockStart && game) { game.elapsed = elapsedNow(); clockStart = 0; clearInterval(clockTimer); persist(); } }
  function resumeClockIfPlaying() { if (game && !game.solved && !paused && !$('#screen-game').hidden) startClock(); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseClock(); else resumeClockIfPlaying(); });
  window.addEventListener('pagehide', pauseClock);

  // ---------------- board rendering ----------------
  function buildBoard(boardEl, m, interactive) {
    boardEl.style.setProperty('--n', m.n);
    boardEl.replaceChildren();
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
          if (a) { cell.appendChild(el('span', { cls: 'across', text: a.sum })); label.push('across ' + a.sum); }
          if (d) { cell.appendChild(el('span', { cls: 'down', text: d.sum })); label.push('down ' + d.sum); }
          cell.setAttribute('aria-label', 'Clue ' + label.join(', '));
        } else cell.className = 'cell block';
      } else {
        cell = document.createElement(interactive ? 'button' : 'div');
        cell.className = 'cell white';
        cell.dataset.i = i;
        if (interactive) { cell.type = 'button'; cell.tabIndex = -1; }
        cell.appendChild(el('span', { cls: 'val' }));
        const nt = el('span', { cls: 'notes' });
        for (let d = 1; d <= 9; d++) nt.appendChild(document.createElement('span'));
        cell.appendChild(nt);
      }
      frag.appendChild(cell);
    }
    boardEl.appendChild(frag);
  }
  function fillBoard(boardEl, m, vals) { for (const i of m.whites) boardEl.children[i].children[0].textContent = vals[i] || ''; }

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
      const c = cells[i];
      const v = game.vals[i];
      c.children[0].textContent = v ? v : '';
      const nm = v ? 0 : game.notes[i];
      const spans = c.children[1].children;
      for (let d = 1; d <= 9; d++) spans[d - 1].textContent = nm & (1 << d) ? d : '';
      c.classList.toggle('selected', i === sel);
      c.classList.toggle('in-run', selRuns.has(i));
      c.classList.toggle('dup', dup.has(i));
      c.classList.toggle('wrong', wrong.has(i));
      c.classList.toggle('hinted', hinted.has(i));
      c.setAttribute('aria-label', 'Row ' + Math.floor(i / model.n) + ' column ' + (i % model.n) + (v ? ', ' + v : ', empty'));
    }
    for (const run of model.runs) {
      const head = cells[run.head]; const span = head.querySelector(run.dir ? '.down' : '.across');
      let s = 0, full = true; for (const i of run.cells) { if (!game.vals[i]) full = false; s += game.vals[i]; }
      span.classList.toggle('done', full && s === run.sum && !run.cells.some(i => dup.has(i)));
      head.classList.toggle('done', head.querySelector('.done') !== null);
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
    const btn = el('button', { cls: 'sums-btn', text: settings.showSums ? 'Hide sums' : 'Show sums', 'aria-pressed': String(!!settings.showSums),
      title: 'Show or hide the possible sums (S)', onclick: toggleSums });
    h.appendChild(btn);
    for (const dir of [0, 1]) {
      const run = runOf(sel, dir);
      let used = 0, s = 0; const placed = [];
      for (const i of run.cells) if (game.vals[i] && i !== sel) { used |= 1 << game.vals[i]; s += game.vals[i]; placed.push(game.vals[i]); }
      const emptyCount = run.cells.filter(i => !game.vals[i] || i === sel).length;
      const left = run.sum - s;
      const line = el('div', { cls: 'helper-line' });
      line.appendChild(el('b', { text: (dir ? 'Down ' : 'Across ') + run.sum + ' in ' + run.cells.length + (placed.length ? ' · ' + placed.sort((a, c) => a - c).join(', ') + ' placed' : '') }));
      if (!settings.showSums) {
        if (settings.showRemaining && placed.length) line.appendChild(el('div', { text: left + ' left in ' + plural(emptyCount, 'cell') }));
        h.appendChild(line); continue;
      }
      const combos = E.combosFor(emptyCount, left, used);
      let txt;
      if (!combos.length) txt = placed.length ? 'No combination fits — check this run' : 'No combination fits';
      else {
        const shown = combos.slice(0, 6).map(c => c.join('+')).join(', ') + (combos.length > 6 ? ' … (' + combos.length + ' sets)' : '');
        txt = settings.showRemaining && placed.length ? left + ' left in ' + plural(emptyCount, 'cell') + ': ' + shown : shown;
      }
      line.appendChild(el('div', { text: txt, cls: combos.length ? '' : 'muted' }));
      h.appendChild(line);
    }
  }
  function toggleSums() { settings.showSums = !settings.showSums; save(KEY.settings, settings); renderHelper(); }

  // ---------------- zoom ----------------
  let zoom = 1;
  const ZMIN = 1, ZMAX = 4;
  function baseSize() {
    const area = $('.board-area'); const wide = window.innerWidth >= 900 && window.innerHeight >= 560;
    const availW = wide ? Math.min(640, window.innerWidth - 480) : Math.min(560, area.clientWidth || window.innerWidth - 32);
    const availH = wide ? window.innerHeight - 130 : window.innerHeight - 400;
    return Math.max(240, Math.floor(Math.min(availW, Math.max(availH, 300))));
  }
  function autoZoom() {
    // start big grids zoomed in so squares are at least ~34px (easy to tap); laptops fit the whole grid
    if (!model) return 1;
    const base = baseSize(), cell = base / model.n;
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return coarse && cell < 34 ? Math.min(ZMAX, 34 / cell) : 1;
  }
  function layoutBoard() {
    if (!model) return;
    const base = baseSize(), wrap = $('#board-wrap'), board = $('#board');
    wrap.style.width = base + 'px'; wrap.style.height = base + 'px';
    board.style.width = Math.round(base * zoom) + 'px';
    $('#btn-zoom-out').disabled = zoom <= ZMIN + 0.01;
    $('#btn-zoom-in').disabled = zoom >= ZMAX - 0.01;
    $('.zoom').classList.toggle('small', base < 340);
  }
  function setZoom(z, cx, cy) {
    const wrap = $('#board-wrap'); const old = zoom;
    z = Math.max(ZMIN, Math.min(ZMAX, z)); if (Math.abs(z - old) < 0.001) return;
    // keep the point under (cx, cy) in place while zooming
    const rect = wrap.getBoundingClientRect();
    if (cx == null) { cx = rect.left + rect.width / 2; cy = rect.top + rect.height / 2; }
    const px = wrap.scrollLeft + (cx - rect.left), py = wrap.scrollTop + (cy - rect.top);
    zoom = z; layoutBoard();
    wrap.scrollLeft = px * z / old - (cx - rect.left);
    wrap.scrollTop = py * z / old - (cy - rect.top);
  }
  function scrollToSel() {
    if (sel < 0 || zoom <= 1.01) return;
    const c = $('#board').children[sel]; if (!c) return;
    const wrap = $('#board-wrap'), cr = c.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), pad = cr.width;
    if (cr.left < wr.left + pad) wrap.scrollLeft -= wr.left + pad - cr.left;
    else if (cr.right > wr.right - pad) wrap.scrollLeft += cr.right - (wr.right - pad);
    if (cr.top < wr.top + pad) wrap.scrollTop -= wr.top + pad - cr.top;
    else if (cr.bottom > wr.bottom - pad) wrap.scrollTop += cr.bottom - (wr.bottom - pad);
  }
  $('#btn-zoom-in').addEventListener('click', () => setZoom(zoom * 1.35));
  $('#btn-zoom-out').addEventListener('click', () => setZoom(zoom / 1.35));
  $('#btn-zoom-fit').addEventListener('click', () => setZoom(1));
  window.addEventListener('resize', () => { if (!$('#screen-game').hidden) layoutBoard(); });
  // pinch with two fingers; one finger still scrolls the grid
  const pointers = new Map(); let pinch = null; let pinchMoved = false;
  const wrapEl = $('#board-wrap');
  wrapEl.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; pointers.set(e.pointerId, e); if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom }; pinchMoved = false; } });
  wrapEl.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return; pointers.set(e.pointerId, e);
    if (pinch && pointers.size === 2) { const [a, b] = [...pointers.values()]; const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); if (Math.abs(d - pinch.d) > 8) pinchMoved = true; setZoom(pinch.z * d / pinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2); }
  });
  const endPointer = e => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; };
  wrapEl.addEventListener('pointerup', endPointer); wrapEl.addEventListener('pointercancel', endPointer);
  wrapEl.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  wrapEl.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY); }, { passive: false });

  // ---------------- input ----------------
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
    startClock(); persist(); renderGame();
    if (!notesMode) checkSolved();
  }
  function pushUndo(changes) { undoStack.push(changes); if (undoStack.length > 500) undoStack.shift(); redoStack = []; }
  function applyHistory(from, to) {
    const changes = from.pop(); if (!changes) return;
    const back = changes.map(c => ({ i: c.i, v: game.vals[c.i], n: game.notes[c.i] }));
    for (const c of changes) { game.vals[c.i] = c.v; game.notes[c.i] = c.n; }
    to.push(back);
    sel = changes[0].i;
    persist(); renderGame(); scrollToSel();
  }
  function moveSel(dr, dc) {
    if (!model) return;
    const n = model.n; let r = Math.floor(sel / n), c = sel % n;
    for (let k = 0; k < n * n; k++) {
      r += dr; c += dc;
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      if (!model.blocks[r][c]) { sel = r * n + c; renderGame(); scrollToSel(); return; }
    }
  }
  function nextEmpty(back) {
    const w = model.whites; let k = w.indexOf(sel);
    for (let t = 0; t < w.length; t++) { k = (k + (back ? -1 : 1) + w.length) % w.length; if (!game.vals[w[k]]) { sel = w[k]; renderGame(); scrollToSel(); return; } }
  }
  function check() {
    if (!game || game.solved) return;
    game.wrong = model.whites.filter(i => game.vals[i] && game.vals[i] !== model.solution[i]);
    persist(); renderGame();
    toast(game.wrong.length ? plural(game.wrong.length, 'square is', 'squares are') + ' wrong' : 'No mistakes so far');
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
    sel = i; startClock(); persist(); renderGame(); scrollToSel(); checkSolved();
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
    const prevBest = bestTime(game.difficulty, game.n);
    const prev = stats.records[game.id];
    if (!prev || t < prev.t) stats.records[game.id] = { d: game.difficulty, n: game.n, t, at: new Date().toISOString(), daily: game.daily || undefined, h: game.hints };
    save(KEY.stats, stats);
    const entry = { uid: game.uid, id: game.id, rows: game.rows, n: game.n, difficulty: game.difficulty, daily: game.daily || null,
      time: t, hints: game.hints, startedAt: game.startedAt || Date.now(), finishedAt: Date.now(), name: game.name || '', desc: game.desc || '' };
    H.put(entry).catch(() => { });
    games = games.filter(g => g.uid !== game.uid); saveGames();
    renderGame();
    vibrate([20, 40, 20]);
    const body = [p('Time: ' + fmtTime(t) + (game.hints ? ' · ' + plural(game.hints, 'hint') : ''))];
    if (prevBest !== null && t < prevBest) body.push(p('New best for ' + game.difficulty + ' ' + sizeLabel(game.n) + '!'));
    if (game.daily) body.push(p('Daily streak: ' + plural(streak().current, 'day')));
    body.push(p('Saved to your history.'));
    dialog('Solved!', body, [
      { label: 'New game', cls: 'primary', run: () => show('new') },
      { label: 'Menu', run: () => show('menu') },
      { label: 'Look at the grid' }]);
  }

  function renameDialog(item, onSave) {
    const name = el('input', { type: 'text', maxlength: '60', placeholder: 'e.g. Train puzzle' }); name.value = item.name || '';
    const desc = el('textarea', { maxlength: '400', placeholder: 'Anything you want to remember about this game' }); desc.value = item.desc || '';
    dialog('Name this game', [
      el('label', { cls: 'field' }, ['Name', name]),
      el('label', { cls: 'field' }, ['Description', desc])], [
      { label: 'Save', cls: 'primary', run: () => { item.name = name.value.trim(); item.desc = desc.value.trim(); onSave(); } },
      { label: 'Cancel' }]);
  }

  // board taps
  $('#board').addEventListener('click', e => {
    const c = e.target.closest('.cell.white'); if (!c || paused || pinchMoved) { pinchMoved = false; return; }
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
  $('#btn-rename').addEventListener('click', () => { if (game && !game.solved) renameDialog(game, () => { persist(); renderTitle(); }); });

  document.addEventListener('keydown', e => {
    if (!$('#overlay').hidden) { if (e.key === 'Escape') closeDialog(); return; }
    if ($('#screen-game').hidden || !game) return;
    if (e.target.matches && e.target.matches('input, textarea, select')) return;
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
    else if (k === 's' || k === 'S') { if (settings.helper) toggleSums(); }
    else if (k === 'r' || k === 'R') restart();
    else if (k === '+' || k === '=') setZoom(zoom * 1.25);
    else if (k === '-' || k === '_') setZoom(zoom / 1.25);
    else if (k === ' ') { togglePause(); e.preventDefault(); }
  });

  // ---------------- puzzles ----------------
  function pickFromPack(n, difficulty) {
    const packs = window.KAKURO_PACKS || [];
    const pack = packs.filter(q => q.n === n && q.difficulty === difficulty);
    const pool = pack.length ? pack : packs.filter(q => q.n === n);
    if (!pool.length) return null;
    const open = new Set(games.map(g => g.id));
    const unsolved = pool.filter(q => { const id = hashRows(q.rows); return !stats.records[id] && !open.has(id); });
    const from = unsolved.length ? unsolved : pool;
    return from[Math.floor(Math.random() * from.length)];
  }
  function makePuzzle(n, difficulty) {
    if (n > LIVE_MAX) return pickFromPack(n, difficulty) || (n <= 12 ? E.generate(n, difficulty, null, 8000) : null);
    return E.generate(n, difficulty, null, 4000) || pickFromPack(n, difficulty);
  }
  function startNew(n, difficulty) {
    if (games.length >= MAX_SAVED) { tooManyGames(() => startNew(n, difficulty)); return; }
    const btn = $('#btn-start'); btn.disabled = true; const label = btn.lastChild; const old = label.textContent; label.textContent = 'Making a puzzle…';
    setTimeout(() => {
      const puz = makePuzzle(n, difficulty);
      btn.disabled = false; label.textContent = old;
      if (!puz) { toast('Could not make a puzzle of that size. Try again or pick a smaller grid.'); return; }
      save(KEY.last, { n, difficulty });
      newGameFromPuzzle(puz, difficulty);
    }, 30);
  }
  function dailySeed(dateStr) { let h = 7; for (const ch of 'kakuro-daily-' + dateStr) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0; return h || 1; }
  function startDaily() {
    const d = today();
    const open = games.find(g => g.daily === d);
    if (open) { openGame(open); return; }
    if (games.length >= MAX_SAVED) { tooManyGames(startDaily); return; }
    const done = Object.values(stats.records).some(r => r.daily === d);
    toast('Making today\u2019s puzzle…');
    setTimeout(() => {
      // same seed everywhere: the daily puzzle is identical on every device
      const puz = E.generate(8, 'Medium', dailySeed(d), 20000);
      if (!puz) { toast('Could not make today\u2019s puzzle'); return; }
      newGameFromPuzzle(puz, 'Medium', d);
      if (done) toast('You already solved today\u2019s puzzle. Playing again won\u2019t change your streak.');
    }, 30);
  }

  // ---------------- menu & new game ----------------
  function progressText(g) {
    const total = E.fromSolution(g.rows).whites.length, filled = g.vals.filter(v => v).length;
    return fmtTime(g.elapsed) + ' played · ' + filled + ' of ' + total + ' squares';
  }
  function renderMenu() {
    const recent = games.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];
    $('#btn-continue').hidden = !recent;
    if (recent) {
      $('#continue-title').textContent = gameTitle(recent);
      $('#continue-sub').textContent = progressText(recent);
      $('#btn-continue').onclick = () => openGame(recent);
    }
    $('#saved-sub').textContent = games.length ? plural(games.length, 'unfinished game') + ' of ' + MAX_SAVED : 'Up to ' + MAX_SAVED + ' unfinished games';
    H.count().then(c => { $('#history-sub').textContent = c ? plural(c, 'finished game') + ', searchable' : 'Every game you finish'; }).catch(() => { });
    const st = streak();
    const doneToday = Object.values(stats.records).some(r => r.daily === today());
    $('#daily-sub').textContent = doneToday ? 'Solved today ✓ · streak: ' + plural(st.current, 'day') : 'A new 8×8 every day' + (st.current ? ' · streak: ' + plural(st.current, 'day') : '');
  }
  $('#btn-daily').addEventListener('click', startDaily);

  let choice = Object.assign({ n: 8, difficulty: 'Medium' }, load(KEY.last, {}));
  function renderNew() {
    const sp = $('#size-pills'); sp.replaceChildren();
    for (const n of SIZES) {
      sp.appendChild(el('button', { cls: 'pill', role: 'radio', 'aria-checked': String(choice.n === n), text: sizeLabel(n), onclick: () => { choice.n = n; renderNew(); } }));
    }
    const dp = $('#diff-pills'); dp.replaceChildren();
    for (const [d, sub] of DIFFS) {
      dp.appendChild(el('button', { cls: 'pill', role: 'radio', 'aria-checked': String(choice.difficulty === d), onclick: () => { choice.difficulty = d; renderNew(); } }, [d, el('small', { text: sub })]));
    }
    const packCount = (window.KAKURO_PACKS || []).filter(q => q.n === choice.n && q.difficulty === choice.difficulty).length;
    $('#new-note').textContent = choice.n > LIVE_MAX ? 'Big grids come from a built-in set of ' + plural(packCount, 'puzzle') + ' at this level. Zoom in with two fingers or the + button.' : 'A fresh puzzle with exactly one solution is made on your device.';
  }
  $('#btn-start').addEventListener('click', () => startNew(choice.n, choice.difficulty));

  // ---------------- saved games ----------------
  function matches(item, q) {
    if (!q) return true;
    const hay = [item.name, item.desc, item.difficulty, sizeLabel(item.n), item.n + 'x' + item.n, item.daily, fmtDate(item.finishedAt || item.startedAt)].join(' ').toLowerCase();
    return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
  }
  function renderSaved() {
    const q = $('#saved-search').value.trim();
    const list = $('#saved-list'); list.replaceChildren();
    const items = games.slice().sort((a, b) => b.updatedAt - a.updatedAt).filter(g => matches(g, q));
    if (!items.length) list.appendChild(el('div', { cls: 'list-empty', text: games.length ? 'No saved game matches that search.' : 'No unfinished games. Start one from New game.' }));
    for (const g of items) {
      list.appendChild(el('button', { cls: 'list-item', onclick: () => savedActions(g) }, [
        el('span', { cls: 'main' }, [el('b', { text: gameTitle(g) }), el('small', { text: (g.name ? (g.daily ? 'Daily' : g.difficulty) + ' · ' + sizeLabel(g.n) + ' · ' : '') + progressText(g) }), g.desc ? el('small', { text: g.desc }) : null])]));
    }
  }
  $('#saved-search').addEventListener('input', renderSaved);
  function savedActions(g) {
    dialog(gameTitle(g), [p(progressText(g)), g.desc ? p(g.desc) : el('span')], [
      { label: 'Continue', cls: 'primary', run: () => openGame(g) },
      { label: 'Name and description', run: () => renameDialog(g, () => { saveGames(); renderSaved(); }) },
      { label: 'Delete', cls: 'danger', run: () => dialog('Delete this game?', [p('Your progress on it will be lost.')], [
        { label: 'Delete', cls: 'danger', run: () => { games = games.filter(x => x !== g); saveGames(); if (game === g) game = null; renderSaved(); } }, { label: 'Cancel' }]) },
      { label: 'Close' }]);
  }

  // ---------------- history ----------------
  let historyCache = [], historyShown = 50;
  async function renderHistory(reload) {
    if (reload) { historyCache = await H.all().catch(() => []); historyShown = 50; fillHistoryFilters(); }
    const q = $('#history-search').value.trim(), fs = $('#history-size').value, fd = $('#history-diff').value;
    const items = historyCache.filter(h => (!fs || String(h.n) === fs) && (!fd || h.difficulty === fd) && matches(h, q));
    const list = $('#history-list'); list.replaceChildren();
    if (!items.length) list.appendChild(el('div', { cls: 'list-empty', text: historyCache.length ? 'No finished game matches.' : 'Games you finish will appear here.' }));
    for (const h of items.slice(0, historyShown)) {
      list.appendChild(el('button', { cls: 'list-item', onclick: () => historyActions(h) }, [
        el('span', { cls: 'main' }, [el('b', { text: gameTitle(h) }), el('small', { text: fmtDate(h.finishedAt) + (h.name ? ' · ' + (h.daily ? 'Daily' : h.difficulty) + ' ' + sizeLabel(h.n) : '') + (h.hints ? ' · ' + plural(h.hints, 'hint') : '') }), h.desc ? el('small', { text: h.desc }) : null]),
        el('span', { cls: 'side-val', text: fmtTime(h.time) })]));
    }
    $('#history-more').hidden = items.length <= historyShown;
  }
  function fillHistoryFilters() {
    const sizes = [...new Set(historyCache.map(h => h.n))].sort((a, b) => a - b);
    const ss = $('#history-size'), keep = ss.value; ss.replaceChildren(el('option', { value: '', text: 'All sizes' }));
    for (const n of sizes) ss.appendChild(el('option', { value: String(n), text: sizeLabel(n) }));
    ss.value = sizes.includes(+keep) ? keep : '';
    const ds = $('#history-diff'); if (ds.options.length < 2) for (const [d] of DIFFS) ds.appendChild(el('option', { value: d, text: d }));
  }
  $('#history-search').addEventListener('input', () => renderHistory(false));
  $('#history-size').addEventListener('change', () => renderHistory(false));
  $('#history-diff').addEventListener('change', () => renderHistory(false));
  $('#history-more').addEventListener('click', () => { historyShown += 50; renderHistory(false); });
  function historyActions(h) {
    const m = E.fromSolution(h.rows); const b = el('div', { cls: 'board mini' }); buildBoard(b, m, false); fillBoard(b, m, m.solution);
    dialog(gameTitle(h), [p(fmtDate(h.finishedAt) + ' · ' + fmtTime(h.time) + (h.hints ? ' · ' + plural(h.hints, 'hint') : '')), h.desc ? p(h.desc) : el('span'), b], [
      { label: 'Play it again', cls: 'primary', run: () => { if (games.length >= MAX_SAVED) { tooManyGames(() => replay(h)); return; } replay(h); } },
      { label: 'Name and description', run: () => renameDialog(h, () => { H.put(h).then(() => renderHistory(false)); }) },
      { label: 'Delete from history', cls: 'danger', run: () => dialog('Delete from history?', [p('This removes the game from your history. Your statistics are kept.')], [
        { label: 'Delete', cls: 'danger', run: () => { H.remove(h.uid).then(() => renderHistory(true)); } }, { label: 'Cancel' }]) },
      { label: 'Close' }]);
  }
  function replay(h) {
    newGameFromPuzzle({ rows: h.rows }, h.difficulty, null);
    if (h.name) { game.name = h.name + ' (again)'; game.desc = h.desc || ''; persist(); renderTitle(); }
  }

  // ---------------- settings ----------------
  function renderSettings() {
    for (const seg of $$('.seg[data-setting]')) for (const b of $$('button', seg)) b.setAttribute('aria-pressed', String(settings[seg.dataset.setting] === b.dataset.v));
    for (const inp of $$('input[data-setting]')) inp.checked = !!settings[inp.dataset.setting];
    const sw = $('#swatches'); sw.replaceChildren();
    for (const [name, col] of ACCENTS) {
      const b = el('button', { 'aria-label': name + ' accent', 'aria-pressed': String(settings.accent.toLowerCase() === col.toLowerCase()), onclick: () => { settings.accent = col; saveSettings(); renderSettings(); } });
      b.style.background = col; sw.appendChild(b);
    }
    $('#version').textContent = VERSION; $('#version-now').textContent = VERSION;
  }
  function saveSettings() { save(KEY.settings, settings); applySettings(); if (game && model) renderGame(); }
  for (const seg of $$('.seg[data-setting]')) seg.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; settings[seg.dataset.setting] = b.dataset.v; saveSettings(); renderSettings(); });
  for (const inp of $$('input[data-setting]')) inp.addEventListener('change', () => { settings[inp.dataset.setting] = inp.checked; saveSettings(); });
  $('#btn-reset').addEventListener('click', () => dialog('Reset statistics?', [p('This clears best times and your daily streak on this device. Your history and saved games are kept.')], [
    { label: 'Reset', cls: 'danger', run: () => { stats = { records: {}, started: 0 }; save(KEY.stats, stats); toast('Statistics reset'); } }, { label: 'Cancel' }]));

  // ---------------- statistics ----------------
  function bestTime(d, n) { let b = null; for (const r of Object.values(stats.records)) if (r.d === d && (n == null || r.n === n) && (b === null || r.t < b)) b = r.t; return b; }
  function streak() {
    const days = new Set(Object.values(stats.records).map(r => r.daily).filter(Boolean));
    let best = 0, run = 0, prev = null;
    for (const d of Array.from(days).sort()) { const t = Date.parse(d + 'T12:00:00'); run = prev !== null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = t; }
    let current = 0; const dt = new Date(); dt.setHours(12, 0, 0, 0);
    if (!days.has(dayKey(dt))) dt.setDate(dt.getDate() - 1); // today not done yet: the streak still counts until midnight
    while (days.has(dayKey(dt))) { current++; dt.setDate(dt.getDate() - 1); }
    return { current, best };
  }
  function renderStats() {
    const recs = Object.values(stats.records);
    const st = streak();
    const tiles = $('#stat-tiles'); tiles.replaceChildren();
    for (const [val, label] of [[recs.length, 'Puzzles solved'], [st.current, 'Daily streak'], [st.best, 'Best streak']]) tiles.appendChild(el('div', { cls: 'tile' }, [el('b', { text: val }), el('small', { text: label })]));
    const tbl = $('#stats-table'); tbl.replaceChildren();
    tbl.appendChild(el('tr', null, ['Difficulty', 'Solved', 'Best', 'Average'].map(h => el('th', { text: h }))));
    for (const [d] of DIFFS) {
      const rs = recs.filter(r => r.d === d);
      const avg = rs.length ? rs.reduce((s, r) => s + r.t, 0) / rs.length : null;
      tbl.appendChild(el('tr', null, [d, rs.length, rs.length ? fmtTime(Math.min(...rs.map(r => r.t))) : '–', avg !== null ? fmtTime(avg) : '–'].map(v => el('td', { text: v }))));
    }
  }
  let helpBuilt = false;
  function renderHelp() {
    if (helpBuilt) return; helpBuilt = true;
    const m = E.fromSolution(['###', '#13', '#79']);
    const b = $('#help-board'); buildBoard(b, m, false); fillBoard(b, m, m.solution);
  }

  // ---------------- sync & backup ----------------
  // A sync code holds: best results, unfinished games, and finished games (all, or only those since the last share).
  async function collect(since) {
    const hist = await H.all().catch(() => []);
    return { v: 2, at: Date.now(), since: since || 0, records: stats.records, started: stats.started || 0,
      games: games, history: hist.filter(h => (h.finishedAt || 0) > (since || 0)) };
  }
  async function encode(data) {
    let bytes = new TextEncoder().encode(JSON.stringify(data)), tag = 'j';
    if (window.CompressionStream) {
      const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      bytes = new Uint8Array(await new Response(cs).arrayBuffer()); tag = 'z';
    }
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return tag + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function decode(code) {
    const tag = code[0]; const b64 = code.slice(1).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64); let bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (tag === 'z') { const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')); bytes = new Uint8Array(await new Response(ds).arrayBuffer()); }
    return checkData(JSON.parse(new TextDecoder().decode(bytes)));
  }
  function checkData(data) {
    if (!data || typeof data.records !== 'object') throw new Error('bad data');
    if (data.v === 1) { data.games = data.game ? [Object.assign({ uid: uid(), startedAt: data.game.updatedAt || 0 }, data.game)] : []; data.history = []; data.since = 0; }
    data.games = (data.games || []).filter(g => g && Array.isArray(g.rows) && Array.isArray(g.vals));
    data.history = (data.history || []).filter(h => h && h.uid && Array.isArray(h.rows));
    return data;
  }
  async function merge(data) {
    const res = { records: 0, faster: 0, history: 0, games: 0, dropped: 0 };
    for (const [id, r] of Object.entries(data.records || {})) {
      if (!r || typeof r.t !== 'number') continue;
      const mine = stats.records[id];
      if (!mine) { stats.records[id] = r; res.records++; }
      else if (r.t < mine.t) { stats.records[id] = Object.assign({}, mine, { t: r.t, h: r.h }); res.faster++; }
    }
    stats.started = Math.max(stats.started || 0, data.started || 0);
    save(KEY.stats, stats);
    const hist = await H.all().catch(() => []);
    const have = new Map(hist.map(h => [h.uid, h]));
    const toPut = [];
    for (const h of data.history) { const mine = have.get(h.uid); if (!mine) { toPut.push(h); res.history++; } else if (!mine.name && h.name) toPut.push(Object.assign({}, mine, { name: h.name, desc: h.desc })); }
    if (toPut.length) await H.put(toPut);
    const finished = new Set([...have.keys(), ...data.history.map(h => h.uid)]);
    const byUid = new Map(games.map(g => [g.uid, g]));
    for (const g of data.games) {
      const mine = byUid.get(g.uid);
      if (!mine) { byUid.set(g.uid, g); res.games++; } else if ((g.updatedAt || 0) > (mine.updatedAt || 0)) byUid.set(g.uid, g);
    }
    let all = [...byUid.values()].filter(g => !finished.has(g.uid)).sort((a, b) => b.updatedAt - a.updatedAt);
    if (all.length > MAX_SAVED) { res.dropped = all.length - MAX_SAVED; all = all.slice(0, MAX_SAVED); }
    const openUid = game && game.uid; games = all; saveGames();
    if (openUid) game = games.find(g => g.uid === openUid) || null;
    return res;
  }
  function mergeSummary(r) {
    const parts = [];
    if (r.history) parts.push(plural(r.history, 'finished game'));
    if (r.records) parts.push(plural(r.records, 'new best result'));
    if (r.faster) parts.push(plural(r.faster, 'faster time'));
    if (r.games) parts.push(plural(r.games, 'unfinished game'));
    let s = parts.length ? 'Added ' + parts.join(', ') + '.' : 'Nothing new: this device already had everything.';
    if (r.dropped) s += ' ' + plural(r.dropped, 'older unfinished game was', 'older unfinished games were') + ' left out (limit ' + MAX_SAVED + ').';
    return s;
  }
  function syncBase() { return location.href.split('#')[0]; }
  async function shareCode(data, title) {
    const code = await encode(data);
    const url = location.protocol === 'https:' ? syncBase() + '#sync=' + code : code;
    syncMeta.lastShareAt = data.at; save(KEY.sync, syncMeta);
    if (navigator.share && location.protocol === 'https:') {
      try { await navigator.share({ title: 'Kakuro progress', text: 'Open this on your other device to sync Kakuro:', url }); toast('Shared'); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const ta = el('textarea', { readonly: '' }); ta.value = url;
    dialog(title || 'Sync code', [p('Send this to your other device, for example in WhatsApp. There, tap the link, or paste it into Settings → Import.'), ta], [
      { label: 'Copy', cls: 'primary', keepOpen: true, run: async () => { try { await navigator.clipboard.writeText(url); toast('Copied'); } catch (e) { ta.select(); document.execCommand('copy'); toast('Copied'); } } },
      { label: 'Done' }]);
  }
  async function shareProgress() {
    const hist = await H.all().catch(() => []);
    const since = syncMeta.lastShareAt || 0;
    const newCount = hist.filter(h => (h.finishedAt || 0) > since).length;
    const rNew = el('input', { type: 'radio', name: 'scope', value: 'new' }), rAll = el('input', { type: 'radio', name: 'scope', value: 'all' });
    (since ? rNew : rAll).checked = true;
    dialog('Share progress', [
      p('Your best results and unfinished games are always included. Choose which finished games to send:'),
      el('label', { cls: 'choice' }, [rNew, since ? 'New since your last share (' + plural(newCount, 'game') + ')' : 'New since your last share (none yet)']),
      el('label', { cls: 'choice' }, [rAll, 'Everything (' + plural(hist.length, 'game') + ')'])], [
      { label: 'Share', cls: 'primary', run: async () => { try { await shareCode(await collect(rAll.checked ? 0 : since)); } catch (e) { toast('Could not make a sync code'); } } },
      { label: 'Cancel' }]);
  }
  async function importCode(code) {
    let data;
    try { data = await decode(code); } catch (e) { toast('That sync code is not valid'); return; }
    dialog('Sync progress?', [p('This holds ' + plural(Object.keys(data.records).length, 'best result') + ', ' + plural(data.history.length, 'finished game') + ' and ' + plural(data.games.length, 'unfinished game') + '. It is merged with this device: nothing here is lost and best times are kept.')], [
      { label: 'Merge', cls: 'primary', run: async () => {
        const r = await merge(data);
        show('menu');
        if (data.reply) { dialog('Synced', [p(mergeSummary(r)), p('Both devices now match.')], [{ label: 'Done', cls: 'primary' }]); return; }
        dialog('Synced', [p(mergeSummary(r)), p('Send this device\u2019s progress back, so both devices match?')], [
          { label: 'Send back', cls: 'primary', run: () => sendBack(data) }, { label: 'Not now' }]);
      } },
      { label: 'Cancel' }]);
  }
  async function sendBack(incoming) {
    // everything the other device didn't send: it may be missing these
    const theirHist = new Set(incoming.history.map(h => h.uid));
    const all = await collect(incoming.since || 0);
    all.history = all.history.filter(h => !theirHist.has(h.uid));
    const recs = {}; for (const [id, r] of Object.entries(stats.records)) { const t = incoming.records[id]; if (!t || r.t < t.t) recs[id] = r; }
    all.records = recs; all.reply = true;
    try { await shareCode(all, 'Send back'); } catch (e) { toast('Could not make a sync code'); }
  }
  $('#btn-share').addEventListener('click', shareProgress);
  $('#btn-share2').addEventListener('click', shareProgress);
  $('#btn-import').addEventListener('click', () => {
    const ta = el('textarea', { placeholder: 'Paste the sync code or link here' });
    dialog('Import progress', [p('Paste a sync code or link from your other device.'), ta], [
      { label: 'Import', cls: 'primary', run: () => { const m = ta.value.match(/#sync=([\w-]+)/) || ta.value.trim().match(/^([jz][\w-]+)$/); if (m) importCode(m[1]); else toast('No sync code found in that text'); } },
      { label: 'Cancel' }]);
  });

  $('#btn-backup').addEventListener('click', async () => {
    const data = await collect(0); data.settings = settings; data.kind = 'kakuro-backup';
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'kakuro-backup-' + today() + '.json' });
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Backup saved: ' + plural(data.history.length, 'finished game') + ', ' + plural(games.length, 'unfinished game'));
  });
  $('#btn-restore').addEventListener('click', () => $('#restore-file').click());
  $('#restore-file').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let data;
    try { data = checkData(JSON.parse(await f.text())); } catch (err) { toast('That file is not a Kakuro backup'); return; }
    dialog('Restore this backup?', [p('It holds ' + plural(data.history.length, 'finished game') + ' and ' + plural(data.games.length, 'unfinished game') + '. It is merged with this device: nothing here is deleted.')], [
      { label: 'Restore', cls: 'primary', run: async () => { const r = await merge(data); if (data.settings) { settings = Object.assign({}, DEFAULT_SETTINGS, data.settings); saveSettings(); } toast(mergeSummary(r)); show('menu'); } },
      { label: 'Cancel' }]);
  });

  // ---------------- updates (only when the player asks) ----------------
  function cmpVer(a, b) {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
    return 0;
  }
  async function checkUpdate() {
    if (location.protocol === 'file:') { toast('Updates work in the app installed from the website'); return; }
    const btn = $('#btn-check-update'); btn.disabled = true; btn.textContent = 'Checking…';
    let info = null;
    try {
      const r = await fetch('version.json?check=' + Date.now(), { cache: 'no-store' });
      if (r.ok) info = await r.json();
    } catch (e) { }
    btn.disabled = false; btn.textContent = 'Check for updates';
    if (!info || !info.version) { toast("Couldn't reach the website. Check your internet connection."); return; }
    const when = new Date().toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    $('#update-status').textContent = 'Last checked ' + when + '.';
    if (cmpVer(info.version, VERSION) <= 0) { dialog("You're up to date", [p('Version ' + VERSION + ' is the newest.')], [{ label: 'OK' }]); return; }
    const notes = el('ul', { cls: 'dlg-list' }, (info.notes || []).map(n => el('li', { text: n })));
    dialog('Version ' + info.version + ' is available', [p('You have version ' + VERSION + '. What\'s new:'), notes,
      p('Your games, history, statistics and settings are kept.')],
      [{ label: 'Update now', cls: 'primary', run: installUpdate }, { label: 'Not now' }]);
  }
  async function installUpdate() {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sw = reg && reg.active;
    if (!sw) { location.reload(); return; }
    toast('Downloading the update…');
    const res = await new Promise(resolve => {
      const ch = new MessageChannel(); ch.port1.onmessage = e => resolve(e.data);
      sw.postMessage({ type: 'update' }, [ch.port2]);
      setTimeout(() => resolve({ ok: false }), 90000);
    });
    if (res && res.ok) { if (game) persist(); toast('Updated. Restarting…'); setTimeout(() => location.reload(), 700); }
    else toast("The update didn't finish. Nothing was changed.");
  }
  $('#btn-check-update').addEventListener('click', checkUpdate);

  // ---------------- install (PWA) ----------------
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#btn-install').hidden = false; });
  $('#btn-install').addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#btn-install').hidden = true; });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }

  // ---------------- start ----------------
  applySettings();
  const curUid = load(KEY.current, null);
  game = games.find(g => g.uid === curUid) || null;
  const h0 = location.hash.slice(1);
  if (h0.startsWith('sync=')) { history.replaceState(null, '', location.pathname + location.search); show('menu', false); importCode(h0.slice(5)); }
  else if (h0 === 'game' && game) openGame(game);
  else show(h0 && h0 !== 'game' ? h0 : 'menu', false);
})();
