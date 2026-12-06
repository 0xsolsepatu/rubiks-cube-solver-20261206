// Rubik's Cube solver — a fresh Kociemba two-phase implementation, written from
// scratch for rubiks-cube-solver-01-run-20261206.
//
// One program answers all 10 cubes of a set in a single run: it reads
// /input/<id>/cube.txt (a 54-letter Kociemba facelet string) and writes
// /output/<id>/solution.txt (moves separated by spaces, half-turn metric).
//
// Method: the cube is tracked as corner/edge cubies. Phase 1 drives it into the
// subgroup where every edge is oriented, every corner is oriented and the four
// middle-slice edges sit in the middle slice; phase 2 finishes it using only
// moves that preserve that subgroup (quarter turns of U/D, half turns of the
// rest). Each phase is an iterative-deepening depth-first search (IDA*) guided
// by pruning tables that are generated at program start from the move rules, so
// the repository stays small. All budgets are fixed node counts: the program
// never reads the clock and never uses unseeded randomness, so two runs on the
// same set write byte-identical output.
//
// Node 22, standard library only, no network, no files outside /input, /output,
// /bot and /tmp.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Small utilities: factorials and binomial coefficients for coordinate ranks.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// ---------------------------------------------------------------------------
// The six face turns. A face turn is a permutation of the 8 corner cubies and
// the 12 edge cubies plus an orientation change for each piece it moves.
// Faces are numbered U=0, R=1, F=2, D=3, L=4, B=5; corners URF=0, UFL=1,
// ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7; edges UR=0, UF=1, UL=2, UB=3,
// DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11. These tables state what a
// clockwise quarter turn of each face does, as the competition defines it.
// ---------------------------------------------------------------------------

// For each face: cp[to] = corner that moves into slot `to`; co[to] = twist added.
// ep[to] = edge that moves into slot `to`; eo[to] = flip added.
const TURN = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const FACE_LETTER = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACE_LETTER[f] + s);
// Move number m: face m/3, power m%3 (0 = quarter, 1 = half, 2 = counter-quarter).

// ---------------------------------------------------------------------------
// Cubie state: cp/co for corners, ep/eo for edges. A state is a plain object
// of four arrays so the search can copy it cheaply.
// ---------------------------------------------------------------------------

function solvedCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one clockwise quarter turn of face f to cubie c, in place.
function quarterTurn(c, f) {
  const t = TURN[f];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = c.cp[t.cp[i]];
    co[i] = (c.co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = c.ep[t.ep[i]];
    eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Apply move number m (face + power) to cubie c, in place.
function applyMove(c, m) {
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, (m / 3) | 0);
}

function isSolvedCubie(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie state. Facelet order is U,R,F,D,L,B, nine letters
// per face, row by row as seen from outside. The facelet positions of each
// corner and edge slot, and the colour letters of each piece, are the
// competition's published encoding.
// ---------------------------------------------------------------------------

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubieFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_LETTER[i]) return null;
  const c = solvedCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === a && CORNER_COLOR[k][1] === b && CORNER_COLOR[k][2] === d) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
      }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Each coordinate is a single number that captures one aspect of
// the cube; a move table maps (coordinate, move) -> new coordinate, and a
// pruning table maps a coordinate -> a lower bound on moves still needed.
// ---------------------------------------------------------------------------

// Edge orientation: bits of eo[0..10]; eo[11] follows from even parity.
function flipIndex(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = (v << 1) | c.eo[i];
  return v;
}
function cubieFromFlip(v) {
  const c = solvedCubie();
  for (let i = 10; i >= 0; i--) { c.eo[i] = v & 1; v >>= 1; }
  let sum = 0;
  for (let i = 0; i < 11; i++) sum += c.eo[i];
  c.eo[11] = sum % 2;
  return c;
}

// Corner orientation: base-3 digits of co[0..6]; co[7] follows from mod-3 sum 0.
function twistIndex(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + c.co[i];
  return v;
}
function cubieFromTwist(v) {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}

// UD-slice placement: which 4 of the 12 edge slots hold the slice edges
// (FR, FL, BL, BR = edges 8..11) and in which order. Rank of the 4-subset of
// slots (combinatorial number system) times 24 plus the permutation rank of
// the four slice edges in those slots. The solved cube has value 11856.
function sliceIndex(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  let rank = 0;
  for (let i = 0; i < 4; i++) rank += CNK[pos[i]][i + 1];
  // Permutation rank (factorial / Lehmer code) of the four slice edges in
  // slot order.
  let perm = 0;
  const vals = pos.map((p) => c.ep[p] - 8);
  for (let i = 0; i < 4; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 4; j++) if (vals[j] < vals[i]) cnt++;
    perm += cnt * FACT[3 - i];
  }
  return rank * 24 + perm;
}
const SLICE_SOLVED = 494 * 24; // rank of slots {8,9,10,11} is 494, identity order

function cubieFromSlice(v) {
  const rank = (v / 24) | 0;
  let perm = v % 24;
  // Unrank the 4-subset: pick the largest slot p with C(p, k) <= remaining.
  const pos = new Array(4);
  let rem = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= rem) p++;
    pos[k - 1] = p;
    rem -= CNK[p][k];
  }
  // Unrank the permutation of the four slice edges (factorial number system).
  const pool = [8, 9, 10, 11];
  const order = new Array(4);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const idx = (perm / f) | 0;
    perm %= f;
    order[i] = pool.splice(idx, 1)[0];
  }
  const c = solvedCubie();
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) c.ep[i] = order[pos.indexOf(i)];
    else c.ep[i] = rest[ri++];
  }
  return c;
}

// Corner permutation: factorial (Lehmer) rank of cp.
function cornerPermIndex(c) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 8; j++) if (c.cp[j] < c.cp[i]) cnt++;
    v += cnt * FACT[7 - i];
  }
  return v;
}
function cubieFromCornerPerm(v) {
  const c = solvedCubie();
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const idx = (v / f) | 0;
    v %= f;
    c.cp[i] = pool.splice(idx, 1)[0];
  }
  return c;
}

// U/D edge permutation: factorial rank of ep[0..7] (edges UR..DB).
function edgePermIndex(c) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 8; j++) if (c.ep[j] < c.ep[i]) cnt++;
    v += cnt * FACT[7 - i];
  }
  return v;
}
function cubieFromEdgePerm(v) {
  const c = solvedCubie();
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const idx = (v / f) | 0;
    v %= f;
    c.ep[i] = pool.splice(idx, 1)[0];
  }
  return c;
}

// Slice-edge permutation: factorial rank of ep[8..11] minus 8.
function slicePermIndex(c) {
  let v = 0;
  for (let i = 0; i < 4; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 4; j++) if (c.ep[8 + j] < c.ep[8 + i]) cnt++;
    v += cnt * FACT[3 - i];
  }
  return v;
}
function cubieFromSlicePerm(v) {
  const c = solvedCubie();
  const pool = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const idx = (v / f) | 0;
    v %= f;
    c.ep[8 + i] = pool.splice(idx, 1)[0];
  }
  return c;
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables, generated once at startup from the rules
// above: for each coordinate value, build a cube carrying just that coordinate,
// apply the move, and read the coordinate back. BFS from the solved value
// fills each pruning table with the shortest distance in that coordinate.
// ---------------------------------------------------------------------------

function buildMoveTable(size, moves, fromCoord, toCoord) {
  const table = new Uint16Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    for (let mi = 0; mi < moves.length; mi++) {
      const c = fromCoord(v);
      applyMove(c, moves[mi]);
      table[v * moves.length + mi] = toCoord(c);
    }
  }
  return table;
}

function buildPruneTable(size, moves, table, solved) {
  const prune = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  // `solved` may be one value or a list: phase 1's slice goal is any of the 24
  // orders of the slice edges inside the slice, so that table is seeded from
  // all 24 of them and its 0 means "slice edges in the slice", not "sorted".
  for (const s of Array.isArray(solved) ? solved : [solved]) {
    prune[s] = 0;
    queue[tail++] = s;
  }
  while (head < tail) {
    const cur = queue[head++];
    const d = prune[cur];
    for (let mi = 0; mi < moves.length; mi++) {
      const nxt = table[cur * moves.length + mi];
      if (prune[nxt] < 0) {
        prune[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return prune;
}

const MOVES18 = [];
for (let m = 0; m < 18; m++) MOVES18.push(m);
// Phase 2 moves only: quarter turns of U and D, half turns of R, L, F, B.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

let FLIP_MOVE, TWIST_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, SP_MOVE;
let FLIP_PRUNE, TWIST_PRUNE, SLICE_PRUNE, CP_PRUNE, EP_PRUNE, SP_PRUNE;

function initTables() {
  FLIP_MOVE = buildMoveTable(2048, MOVES18, cubieFromFlip, flipIndex);
  TWIST_MOVE = buildMoveTable(2187, MOVES18, cubieFromTwist, twistIndex);
  SLICE_MOVE = buildMoveTable(11880, MOVES18, cubieFromSlice, sliceIndex);
  CP_MOVE = buildMoveTable(40320, MOVES2, cubieFromCornerPerm, cornerPermIndex);
  EP_MOVE = buildMoveTable(40320, MOVES2, cubieFromEdgePerm, edgePermIndex);
  SP_MOVE = buildMoveTable(24, MOVES2, cubieFromSlicePerm, slicePermIndex);
  FLIP_PRUNE = buildPruneTable(2048, MOVES18, FLIP_MOVE, 0);
  TWIST_PRUNE = buildPruneTable(2187, MOVES18, TWIST_MOVE, 0);
  const sliceGoals = [];
  for (let p = 0; p < 24; p++) sliceGoals.push(494 * 24 + p);
  SLICE_PRUNE = buildPruneTable(11880, MOVES18, SLICE_MOVE, sliceGoals);
  CP_PRUNE = buildPruneTable(40320, MOVES2, CP_MOVE, 0);
  EP_PRUNE = buildPruneTable(40320, MOVES2, EP_MOVE, 0);
  SP_PRUNE = buildPruneTable(24, MOVES2, SP_MOVE, 0);
}

// ---------------------------------------------------------------------------
// Search. Both phases are iterative-deepening depth-first search guided by the
// pruning tables. A move never repeats the face of the previous move, and
// within one axis the two faces are only ever tried in one order (D after U,
// L after R, B after F are skipped: the faces commute, so any solution using
// the skipped order has an equally short twin using the kept order). Children
// are tried in ascending heuristic order, ties broken by move number, so the
// search is fully deterministic. Every budget below is a node count, never a
// clock reading.
// ---------------------------------------------------------------------------

let nodesUsed = 0;
let nodeBudget = 0;
let nodes1 = 0; // nodes spent in phase-1 search only (level caps count these)

function oppositeSkipped(face, lastFace) {
  return (lastFace === 0 && face === 3) || (lastFace === 1 && face === 4) || (lastFace === 2 && face === 5);
}

// Phase 1: depth-first search that hands each prefix to `state.onPrefix` the
// moment it reaches the subgroup, so phase 2 runs on it right away and the
// search resumes only if it is still needed. `state.levelCap` bounds the
// nodes spent on this depth level; `state.stop` ends the search early.
function dfs1(f, t, s, depth, maxDepth, lastFace, prefix, state) {
  if (state.stop || nodes1 >= state.levelCap1 || nodesUsed >= nodeBudget) return;
  nodesUsed++;
  nodes1++;
  const h = Math.max(FLIP_PRUNE[f], TWIST_PRUNE[t], SLICE_PRUNE[s]);
  if (depth + h > maxDepth) return;
  if (h === 0) {
    state.onPrefix(prefix.slice());
    return;
  }
  if (depth === maxDepth) return;
  // Fixed move order: sorting children by heuristic was measured to cost 2-4x
  // more nodes here (the heuristic is weak, so the greedy dive wanders into
  // dead ends); a plain depth-first order finds prefixes sooner.
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace || oppositeSkipped(face, lastFace)) continue;
    if (state.stop || nodes1 >= state.levelCap1 || nodesUsed >= nodeBudget) return;
    prefix.push(m);
    dfs1(FLIP_MOVE[f * 18 + m], TWIST_MOVE[t * 18 + m], SLICE_MOVE[s * 18 + m], depth + 1, maxDepth, face, prefix, state);
    prefix.pop();
  }
}

// Phase 2: find one completion within maxDepth moves; returns true and fills
// `path`, or false. One fixed-depth search per call; solveCube sets the depth
// from its current target total.
function dfs2(cp, ep, sp, depth, maxDepth, lastFace, path, limit) {
  if (nodesUsed >= limit) return false;
  nodesUsed++;
  const h = Math.max(CP_PRUNE[cp], EP_PRUNE[ep], SP_PRUNE[sp]);
  if (depth + h > maxDepth) return false;
  if (h === 0) return true;
  if (depth === maxDepth) return false;
  const order = [];
  for (let mi = 0; mi < MOVES2.length; mi++) {
    const m = MOVES2[mi];
    const face = (m / 3) | 0;
    if (face === lastFace || oppositeSkipped(face, lastFace)) continue;
    const ncp = CP_MOVE[cp * 10 + mi];
    const nep = EP_MOVE[ep * 10 + mi];
    const nsp = SP_MOVE[sp * 10 + mi];
    order.push([Math.max(CP_PRUNE[ncp], EP_PRUNE[nep], SP_PRUNE[nsp]), m, ncp, nep, nsp]);
  }
  order.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  for (const entry of order) {
    if (nodesUsed >= limit) return false;
    path.push(entry[1]);
    if (dfs2(entry[2], entry[3], entry[4], depth + 1, maxDepth, (entry[1] / 3) | 0, path, limit)) return true;
    path.pop();
  }
  return false;
}

// Phase 2 runs one fixed-depth search per prefix (no iterative deepening:
// proving a short depth impossible costs far more than finding a solution at
// the target depth), called from solveCube's prefix callback.

// Merge adjacent moves on the same face (can happen across the phase boundary).
function cleanup(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const top = out.length ? out[out.length - 1] : -1;
    if (top >= 0 && ((top / 3) | 0) === face) {
      const q = (((top % 3) + 1 + (m % 3) + 1) % 4);
      out.pop();
      if (q === 1) out.push(face * 3);
      else if (q === 2) out.push(face * 3 + 1);
      else if (q === 3) out.push(face * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Budgets, in nodes. The whole set must fit in 60 s on 1 CPU; these are tuned
// on the practice set to land near a third of that. Phase 1 hands each prefix
// to phase 2 as soon as it is found, so no nodes are spent collecting prefixes
// that are never tried.
const CUBE_NODE_BUDGET = 24000000;
// Per-level search cap, by depth: shallow levels either yield a prefix
// quickly or have none at all (proving none exists at depth 9 costs ~4M
// nodes and buys nothing), so they get a small cap; deep levels, where the
// first prefix can sit 3-7M nodes in, get a large one.
function levelNodeCap(d1) {
  if (d1 <= 8) return 1000000;
  if (d1 === 9) return 1500000;
  return 10000000;
}
const PHASE2_NODE_CAP = 400000;
const SHORTEN_NODE_CAP = 2000000; // shortening tries get more room: a shorter completion, when it exists, is worth the nodes (2M measured better than 1M: i003 25 -> 22; 3M adds nothing)
const PREFIXES_PER_LEVEL = 30;
const MAX_D1 = 12;
const FIRST_TARGET = 24; // first aim: land a solution, then tighten toward 21

function solveCube(cube, target0, minD1) {
  const f0 = flipIndex(cube);
  const t0 = twistIndex(cube);
  const s0 = sliceIndex(cube);
  let best = null;
  let bestLen = 99;
  let target = target0;
  const seenPrefixes = new Set();
  const h0 = Math.max(FLIP_PRUNE[f0], TWIST_PRUNE[t0], SLICE_PRUNE[s0]);
  for (let d1 = Math.max(h0, minD1); d1 <= MAX_D1 && d1 < bestLen; d1++) {
    if (nodesUsed >= nodeBudget || bestLen <= 18) break;
    let tried = 0;
    const state = {
      stop: false,
      levelCap1: nodes1 + levelNodeCap(d1),
      onPrefix: (pre) => {
        if (tried >= PREFIXES_PER_LEVEL) { state.stop = true; return; }
        const key = pre.join(',');
        if (seenPrefixes.has(key)) return;
        seenPrefixes.add(key);
        tried++;
        const c2 = cloneCubie(cube);
        for (const m of pre) applyMove(c2, m);
        const cp = cornerPermIndex(c2);
        const ep = edgePermIndex(c2);
        const sp = slicePermIndex(c2);
        const h2 = Math.max(CP_PRUNE[cp], EP_PRUNE[ep], SP_PRUNE[sp]);
        const maxD2 = target - pre.length;
        if (maxD2 < h2) return;
        // One fixed-depth phase-2 search, then shorten the completion while
        // it keeps working: a first-found solution is often a few moves
        // longer than the shortest completion of the same prefix, and a
        // shorter one, when it exists, is usually found fast. Each
        // shortening try is node-capped so a hopeless one cannot eat the
        // budget proving it.
        let curMax = maxD2;
        let curPath = null;
        let firstTry = true;
        for (;;) {
          const path = [];
          const cap = firstTry ? PHASE2_NODE_CAP : SHORTEN_NODE_CAP;
          firstTry = false;
          const limit = Math.min(nodeBudget, nodesUsed + cap);
          if (!dfs2(cp, ep, sp, 0, curMax, -1, path, limit)) break;
          curPath = path;
          if (path.length <= h2) break;
          curMax = path.length - 1;
          if (curMax < h2) break;
        }
        if (curPath !== null) {
          const total = cleanup(pre.concat(curPath));
          if (total.length < bestLen) {
            best = total;
            bestLen = total.length;
            target = bestLen - 1;
            if (bestLen <= 17) state.stop = true;
          }
        }
      },
    };
    dfs1(f0, t0, s0, 0, d1, -1, [], state);
  }
  return best;
}

// Solve one cube; if the first attempt finds nothing (or the answer does not
// verify), retry once with a much larger budget and a looser target: any
// solution beats none. Always returns an array.
function solveCubeSafe(cube) {
  nodeBudget = CUBE_NODE_BUDGET;
  nodesUsed = 0;
  nodes1 = 0;
  let sol = solveCube(cube, FIRST_TARGET, 0);
  if (sol !== null && verifies(cube, sol)) return sol;
  nodeBudget = CUBE_NODE_BUDGET;
  nodesUsed = 0;
  nodes1 = 0;
  sol = solveCube(cube, 25, 10);
  if (sol !== null && verifies(cube, sol)) return sol;
  return [];
}


function verifies(cube, moves) {
  const c = cloneCubie(cube);
  for (const m of moves) applyMove(c, m);
  return isSolvedCubie(c);
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = cubieFromFacelets(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const sol = solveCubeSafe(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
