/* Kakuro engine: puzzle model, solver, difficulty rating and generator.
   Works in the browser (window.KakuroEngine) and in Node (module.exports). */
(function (root) {
  'use strict';

  // ---------- digit-set tables ----------
  // Digit d is bit d (bits 1..9). COMBOS[len][sum] = list of masks with that many digits and that sum.
  const COMBOS = [];
  for (let len = 0; len <= 9; len++) { COMBOS.push([]); for (let s = 0; s <= 45; s++) COMBOS[len].push([]); }
  const POP = new Uint8Array(1024);
  for (let m = 0; m < 1024; m++) { let c = 0, x = m; while (x) { c += x & 1; x >>= 1; } POP[m] = c; }
  for (let sub = 0; sub < 512; sub++) {
    const mask = sub << 1;
    let sum = 0; for (let d = 1; d <= 9; d++) if (mask & (1 << d)) sum += d;
    COMBOS[POP[mask]][sum].push(mask);
  }
  const allowedCache = new Map();
  // union of digits that can still appear in a run with `remLen` empty cells needing `remSum`, avoiding `used`
  function allowed(remLen, remSum, used) {
    if (remLen === 0) return 0;
    if (remSum < 1 || remSum > 45 || remLen > 9) return 0;
    const key = (remLen * 64 + remSum) * 1024 + used;
    let v = allowedCache.get(key);
    if (v !== undefined) return v;
    v = 0;
    for (const m of COMBOS[remLen][remSum]) if ((m & used) === 0) v |= m;
    allowedCache.set(key, v);
    return v;
  }
  // digits that appear in EVERY remaining combo (must be placed somewhere in the run)
  function required(remLen, remSum, used) {
    let v = 1022, any = false;
    if (remLen === 0 || remSum < 1 || remSum > 45) return 0;
    for (const m of COMBOS[remLen][remSum]) if ((m & used) === 0) { v &= m; any = true; }
    return any ? v : 0;
  }
  function combosFor(len, sum, used) {
    // list of digit arrays for a run, given digits already placed (`used` mask, `placedSum`)
    const out = [];
    if (len < 0 || sum < 0 || sum > 45 || len > 9) return out;
    for (const m of COMBOS[len][sum]) if ((m & used) === 0) {
      const ds = []; for (let d = 1; d <= 9; d++) if (m & (1 << d)) ds.push(d);
      out.push(ds);
    }
    return out;
  }
  function digitsOf(mask) { const ds = []; for (let d = 1; d <= 9; d++) if (mask & (1 << d)) ds.push(d); return ds; }

  // ---------- model ----------
  // rows: array of strings, '#' = block, digit = solution digit (solution strings), or
  // pass {n, blocks, sums} to build from layout + sums.
  function fromSolution(rows) {
    const n = rows.length;
    const blocks = rows.map(r => r.split('').map(ch => ch === '#'));
    const sol = new Int8Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!blocks[r][c]) sol[r * n + c] = +rows[r][c];
    const m = buildModel(n, blocks);
    for (const run of m.runs) run.sum = run.cells.reduce((s, i) => s + sol[i], 0);
    m.solution = sol;
    return m;
  }
  function buildModel(n, blocks) {
    const runs = [], cellRuns = new Array(n * n).fill(null).map(() => [-1, -1]);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (!blocks[r][c]) continue;
      // across (dir 0) then down (dir 1)
      for (let dir = 0; dir < 2; dir++) {
        const cells = []; let a = r + (dir ? 1 : 0), b = c + (dir ? 0 : 1);
        while (a < n && b < n && !blocks[a][b]) { cells.push(a * n + b); if (dir) a++; else b++; }
        if (cells.length) { const id = runs.length; runs.push({ id, dir, head: r * n + c, cells, sum: 0 }); for (const i of cells) cellRuns[i][dir] = id; }
      }
    }
    const whites = []; for (let i = 0; i < n * n; i++) if (!blocks[Math.floor(i / n)][i % n]) whites.push(i);
    return { n, blocks, runs, cellRuns, whites };
  }

  // ---------- solver ----------
  // Counts solutions up to `limit`. Returns {count, solution, nodes, aborted}.
  function solve(model, opts) {
    const limit = (opts && opts.limit) || 2, maxNodes = (opts && opts.maxNodes) || 2e6, prefer = opts && opts.prefer;
    const { runs, cellRuns, whites, n } = model;
    const val = new Int8Array(n * n);
    const used = new Int32Array(runs.length), fsum = new Int32Array(runs.length), fcnt = new Int32Array(runs.length);
    let count = 0, nodes = 0, aborted = false, solution = null; const solutions = [];
    function cand(i) {
      const a = runs[cellRuns[i][0]], b = runs[cellRuns[i][1]];
      return allowed(a.cells.length - fcnt[a.id], a.sum - fsum[a.id], used[a.id]) &
             allowed(b.cells.length - fcnt[b.id], b.sum - fsum[b.id], used[b.id]);
    }
    function place(i, d, sign) {
      for (const rid of cellRuns[i]) { used[rid] ^= (1 << d); fsum[rid] += sign * d; fcnt[rid] += sign; }
      val[i] = sign > 0 ? d : 0;
    }
    function undo(trail) { for (let k = trail.length - 1; k >= 0; k--) place(trail[k], val[trail[k]], -1); }
    // place forced digits (single candidates, and digits with only one home in a run); false on contradiction
    function propagate(trail) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const i of whites) {
          if (val[i]) continue;
          const m = cand(i);
          if (m === 0) return false;
          if (POP[m] === 1) { place(i, 31 - Math.clz32(m), 1); trail.push(i); changed = true; }
        }
        if (changed) continue;
        for (const run of runs) {
          const remLen = run.cells.length - fcnt[run.id];
          if (remLen === 0) { if (fsum[run.id] !== run.sum) return false; continue; }
          const req = required(remLen, run.sum - fsum[run.id], used[run.id]);
          if (!req) continue;
          for (let d = 1; d <= 9; d++) {
            if (!(req & (1 << d))) continue;
            let home = -1, homes = 0;
            for (const i of run.cells) if (!val[i] && (cand(i) & (1 << d))) { homes++; home = i; if (homes > 1) break; }
            if (homes === 0) return false;
            if (homes === 1) { place(home, d, 1); trail.push(home); changed = true; break; }
          }
          if (changed) break;
        }
      }
      return true;
    }
    function rec() {
      if (count >= limit || aborted) return;
      if (++nodes > maxNodes) { aborted = true; return; }
      const trail = [];
      if (!propagate(trail)) { undo(trail); return; }
      let best = -1, bestMask = 0, bestPop = 10;
      for (const i of whites) {
        if (val[i]) continue;
        const m = cand(i), p = POP[m];
        if (p === 0) { undo(trail); return; }
        if (p < bestPop) { best = i; bestMask = m; bestPop = p; if (p === 2) break; }
      }
      if (best < 0) { count++; const cp = Int8Array.from(val); solutions.push(cp); if (!solution) solution = cp; undo(trail); return; }
      // try the preferred digit first (the known solution): the search then finds it at once and
      // explores the nearest alternatives next, which is where a second solution usually hides
      const pd = prefer ? prefer[best] : 0;
      if (pd && (bestMask & (1 << pd))) { place(best, pd, 1); rec(); place(best, pd, -1); }
      for (let d = 1; d <= 9 && count < limit && !aborted; d++) if (d !== pd && (bestMask & (1 << d))) { place(best, d, 1); rec(); place(best, d, -1); }
      undo(trail);
    }
    rec();
    return { count, solution, solutions, nodes, aborted };
  }

  // ---------- logic rating ----------
  // Solves using human-style steps only. Returns {solved, level} where level is the hardest technique used:
  // 1 = single candidate, 2 = digit forced into one place in a run, 3 = pair/combination elimination.
  function rate(model) {
    const { runs, cellRuns, whites, n } = model;
    const cands = new Int32Array(n * n);
    for (const i of whites) {
      const a = runs[cellRuns[i][0]], b = runs[cellRuns[i][1]];
      cands[i] = allowed(a.cells.length, a.sum, 0) & allowed(b.cells.length, b.sum, 0);
    }
    const val = new Int8Array(n * n);
    let level = 1, guard = 0;
    function runState(run) {
      let usedM = 0, s = 0, cnt = 0;
      for (const i of run.cells) if (val[i]) { usedM |= 1 << val[i]; s += val[i]; cnt++; }
      return { usedM, s, cnt };
    }
    function setVal(i, d) { val[i] = d; cands[i] = 1 << d; }
    while (guard++ < 500) {
      let progress = false;
      // refine candidates by each run's remaining combos, restricted to what the empty cells can hold
      for (const run of runs) {
        const st = runState(run);
        const empty = run.cells.filter(i => !val[i]);
        if (!empty.length) continue;
        let union = 0; for (const i of empty) union |= cands[i];
        let possible = 0;
        for (const m of COMBOS[empty.length][run.sum - st.s] || []) {
          if ((m & st.usedM) || (m & ~union)) continue;
          // every digit of m must have a home, and every cell a digit (quick check)
          let ok = true; for (const i of empty) if (!(cands[i] & m)) { ok = false; break; }
          if (ok) possible |= m;
        }
        for (const i of empty) { const nm = cands[i] & possible; if (nm !== cands[i]) { cands[i] = nm; progress = true; } }
      }
      // level 1: a cell with one candidate
      let placed = false;
      for (const i of whites) if (!val[i] && POP[cands[i]] === 1) {
        setVal(i, 31 - Math.clz32(cands[i]));
        for (const rid of cellRuns[i]) for (const j of runs[rid].cells) if (j !== i && !val[j] && (cands[j] & cands[i])) cands[j] &= ~cands[i];
        placed = true;
      }
      if (placed) continue;
      // level 2: a digit required in a run fits in only one cell
      for (const run of runs) {
        const st = runState(run); const empty = run.cells.filter(i => !val[i]);
        if (!empty.length) continue;
        let req = 1022, any = false;
        let union = 0; for (const i of empty) union |= cands[i];
        for (const m of COMBOS[empty.length][run.sum - st.s] || []) if (!(m & st.usedM) && !(m & ~union)) { req &= m; any = true; }
        if (!any) continue;
        for (const d of digitsOf(req)) {
          const homes = empty.filter(i => cands[i] & (1 << d));
          if (homes.length === 1) { cands[homes[0]] = 1 << d; placed = true; }
        }
      }
      if (placed) { level = Math.max(level, 2); continue; }
      // level 3: naked pairs inside a run
      for (const run of runs) {
        const empty = run.cells.filter(i => !val[i]);
        for (let x = 0; x < empty.length; x++) for (let y = x + 1; y < empty.length; y++) {
          const m = cands[empty[x]];
          if (POP[m] === 2 && cands[empty[y]] === m) {
            for (const k of empty) if (k !== empty[x] && k !== empty[y] && (cands[k] & m)) { cands[k] &= ~m; placed = true; }
          }
        }
      }
      if (placed) { level = Math.max(level, 3); continue; }
      if (!progress) break;
    }
    const solved = whites.every(i => val[i]);
    return { solved, level: solved ? level : 4 };
  }

  // ---------- generator ----------
  function makeRng(seed) {
    let s = seed >>> 0 || 1;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  function makePattern(n, density, rng, maxRun) {
    maxRun = maxRun || 9;
    for (let tries = 0; tries < 500; tries++) {
      const b = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => r === 0 || c === 0));
      for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) {
        if (rng() < density) { b[r][c] = true; b[n - r][n - c] = true; } // point symmetry, like printed puzzles
      }
      let changed = true;
      while (changed) {
        changed = false;
        for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) {
          if (b[r][c]) continue;
          const h = lineLen(b, r, c, 0), v = lineLen(b, r, c, 1);
          if (h < 2 || v < 2) { b[r][c] = true; changed = true; continue; }
          for (const [len, dir] of [[h, 0], [v, 1]]) {
            if (len <= maxRun) continue;
            // split an over-long run by blocking one cell, keeping both parts at least 2 long
            let a = r, k = c; while (!b[a][k]) { if (dir) a--; else k--; }
            const off = 3 + Math.floor(rng() * (len - 4));
            const br = dir ? a + off : a, bc = dir ? k : k + off;
            b[br][bc] = true; b[n - br][n - bc] = true; changed = true; break;
          }
        }
      }
      let whites = 0; for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) if (!b[r][c]) whites++;
      if (whites < (n - 1) * (n - 1) * 0.5) continue;
      if (!coversGrid(b, n) || !connected(b, n)) continue;
      return b;
    }
    return null;
  }
  function lineLen(b, r, c, dir) {
    let a = r, k = c; while (!b[a][k]) { if (dir) a--; else k--; }
    let len = 0; if (dir) a++; else k++;
    while (a < b.length && k < b.length && !b[a][k]) { len++; if (dir) a++; else k++; }
    return len;
  }
  function connected(b, n) {
    let start = -1, total = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!b[r][c]) { total++; if (start < 0) start = r * n + c; }
    if (start < 0) return false;
    const seen = new Set([start]), q = [start];
    while (q.length) {
      const i = q.pop(), r = Math.floor(i / n), c = i % n;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = r + dr, k = c + dc;
        if (a >= 0 && k >= 0 && a < n && k < n && !b[a][k] && !seen.has(a * n + k)) { seen.add(a * n + k); q.push(a * n + k); }
      }
    }
    return seen.size === total;
  }
  // block any white cell left in a run shorter than 2
  function cleanup(b, n) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) {
        if (!b[r][c] && (lineLen(b, r, c, 0) < 2 || lineLen(b, r, c, 1) < 2)) { b[r][c] = true; changed = true; }
      }
    }
  }
  function validLayout(b, n) {
    for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) {
      if (b[r][c]) continue;
      if (lineLen(b, r, c, 0) < 2 || lineLen(b, r, c, 1) < 2) return false;
    }
    return coversGrid(b, n) && connected(b, n);
  }
  // every row and column (after the clue row/column) must hold at least two white squares
  function coversGrid(b, n) {
    for (let k = 1; k < n; k++) {
      let row = 0, col = 0;
      for (let j = 1; j < n; j++) { if (!b[k][j]) row++; if (!b[j][k]) col++; }
      if (row < 2 || col < 2) return false;
    }
    return true;
  }
  // Make a non-unique puzzle unique by turning cells where two solutions differ into blocks.
  function repair(n, blocks, sol, rng, minWhite) {
    for (let iter = 0; iter < 3000; iter++) {
      const model = buildModel(n, blocks);
      for (const run of model.runs) run.sum = run.cells.reduce((s, i) => s + sol[i], 0);
      const res = solve(model, { limit: 2, maxNodes: 1000000, prefer: sol });
      if (res.aborted) return null;
      if (res.count === 1) return { model, blocks };
      const [A, B] = res.solutions;
      const diff = model.whites.filter(i => A[i] !== B[i]);
      for (let k = diff.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [diff[k], diff[j]] = [diff[j], diff[k]]; }
      let fixed = false;
      const tryDigit = () => {
        // change one differing digit: the clues change and the ambiguity usually goes away
        for (const i of diff) {
          let usedMask = 0;
          for (const rid of model.cellRuns[i]) for (const j of model.runs[rid].cells) if (j !== i) usedMask |= 1 << sol[j];
          const opts = digitsOf(~usedMask & 1022 & ~(1 << sol[i]) & ~(1 << B[i]));
          if (opts.length) { sol[i] = opts[Math.floor(rng() * opts.length)]; return true; }
        }
        return false;
      };
      const tryBlock = () => {
        // turn a differing square into a block (plus any square left in a run of one)
        for (const i of diff) {
          const nb = blocks.map(row => row.slice());
          nb[Math.floor(i / n)][i % n] = true;
          cleanup(nb, n);
          if (validLayout(nb, n)) { blocks = nb; return true; }
        }
        return false;
      };
      fixed = rng() < 0.03 ? (tryBlock() || tryDigit()) : (tryDigit() || tryBlock());
      if (!fixed) return null;
      let whites = 0; for (let r = 1; r < n; r++) for (let c = 1; c < n; c++) if (!blocks[r][c]) whites++;
      if (whites < minWhite) return null;
    }
    return null;
  }

  function randomFill(model, rng) {
    const { runs, cellRuns, whites, n } = model;
    const val = new Int8Array(n * n), used = new Int32Array(runs.length);
    const order = whites.slice();
    let nodes = 0;
    function rec(k) {
      if (++nodes > 20000) return false;
      if (k === order.length) return true;
      // most constrained next
      let bi = k, bp = 10;
      for (let j = k; j < order.length; j++) {
        const i = order[j]; const m = ~(used[cellRuns[i][0]] | used[cellRuns[i][1]]) & 1022; const p = POP[m];
        if (p < bp) { bp = p; bi = j; }
      }
      [order[k], order[bi]] = [order[bi], order[k]];
      const i = order[k];
      const free = ~(used[cellRuns[i][0]] | used[cellRuns[i][1]]) & 1022;
      const ds = digitsOf(free);
      // bias toward extreme digits: extreme sums have fewer combinations, so puzzles are more often unique
      ds.sort((x, y) => (Math.abs(y - 5) - Math.abs(x - 5)) + (rng() - 0.5) * 6);
      for (const d of ds) {
        val[i] = d; used[cellRuns[i][0]] |= 1 << d; used[cellRuns[i][1]] |= 1 << d;
        if (rec(k + 1)) return true;
        used[cellRuns[i][0]] &= ~(1 << d); used[cellRuns[i][1]] &= ~(1 << d); val[i] = 0;
      }
      return false;
    }
    return rec(0) ? val : null;
  }

  const LEVELS = {
    Easy:   { density: 0.22, maxRun: 4, maxLevel: 1 },
    Medium: { density: 0.2,  maxRun: 5, maxLevel: 2 },
    Hard:   { density: 0.18, maxRun: 6, maxLevel: 3 },
    Expert: { density: 0.16, maxRun: 7, maxLevel: 4 }
  };
  // big grids use fewer random blocks: splitting long runs already adds blocks
  function specFor(n, difficulty) {
    const base = LEVELS[difficulty] || LEVELS.Medium;
    if (n <= 9) return base;
    const k = n >= 16 ? 0.4 : 0.6;
    return Object.assign({}, base, { density: base.density * k, maxRun: Math.min(9, base.maxRun + 2) });
  }

  // Generate a puzzle with a unique solution. n includes the clue row/column.
  // difficulty: 'Easy'|'Medium'|'Hard'|'Expert'. Returns {n, rows, difficulty, level, seed} or null.
  function generate(n, difficulty, seed, timeBudgetMs, minWhiteFrac) {
    const spec = specFor(n, difficulty);
    seed = seed || (Math.floor(Math.random() * 2 ** 31) + 1);
    const rng = makeRng(seed);
    const t0 = Date.now(), budget = timeBudgetMs || 4000;
    let fallback = null;
    while (Date.now() - t0 < budget) {
      const blocks = makePattern(n, spec.density, rng, spec.maxRun); if (!blocks) continue;
      const model = buildModel(n, blocks);
      for (let refill = 0; refill < 6; refill++) {
        const sol = randomFill(model, rng); if (!sol) break;
        const fixedUp = repair(n, blocks, sol, rng, (n - 1) * (n - 1) * (minWhiteFrac || 0.45));
        if (!fixedUp) continue;
        const r = rate(fixedUp.model);
        const blocksOut = fixedUp.blocks;
        const rows = blocksOut.map((row, rr) => row.map((b, cc) => b ? '#' : String(sol[rr * n + cc])).join(''));
        const out = { n, rows, difficulty, level: r.level, seed };
        if (r.level <= spec.maxLevel && (difficulty === 'Easy' || r.level >= Math.min(spec.maxLevel, 2))) return out;
        if (!fallback || Math.abs(r.level - spec.maxLevel) < Math.abs(fallback.level - spec.maxLevel)) fallback = out;
      }
    }
    return fallback;
  }

  const api = { COMBOS, allowed, required, combosFor, digitsOf, fromSolution, buildModel, solve, rate, generate, makeRng, LEVELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KakuroEngine = api;
})(typeof self !== 'undefined' ? self : this);
