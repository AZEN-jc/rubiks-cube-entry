// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Written from scratch for this competition: Herbert Kociemba's two-phase
// search (phase 1 into the <U,D,R2,L2,F2,B2> subgroup, phase 2 inside it).
// Pruning uses combined coordinate tables (slice+flip, slice+twist for
// phase 1; corner+middle, edge+middle for phase 2), which is what makes the
// search tight enough to find short solutions. All tables are built at run
// time from the cube geometry; a deterministic node budget (never the wall
// clock) caps every search, so two runs write identical bytes.
//
// Usage (as the grader runs it): node main.ts
//   reads  /input/<id>/cube.txt  (or $MAKEFUN_INPUT_DIR)
//   writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
// Local practice run:
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Cube model (cubie form). Faces in the order U, R, F, D, L, B.
// A corner is named by its home position: 0 URF, 1 UFL, 2 ULB, 3 UBR,
// 4 DFR, 5 DLF, 6 DBL, 7 DRB. An edge: 0 UR, 1 UF, 2 UL, 3 UB, 4 DR,
// 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR.
// A move is face*3 + power: power 0 quarter turn (clockwise as seen looking
// at the face), 1 half turn, 2 counter-quarter. The 18 moves are the whole
// move set; the half-turn metric counts each as one move.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
// Opposite face of each face (U<->D, R<->L, F<->B).
const OPPOSITE = [3, 4, 5, 0, 1, 2];

// The six quarter turns, as cubie permutations and orientation deltas.
// move.cp[to] = the corner that moves into position `to`; move.co[to] is the
// twist added to it. move.ep / move.eo are the same for edges. These six
// tables are the geometry of the cube itself (a U turn cycles the four U
// corners, and so on); everything else below is derived from them.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply `a` then `b`. (a*b).cp[to] = a.cp[b.cp[to]],
// because after a then b, the cubie now at `to` is the one b brought from
// b.cp[to], which a had brought from a.cp[b.cp[to]].
function composeMove(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves, built from the six quarter turns.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(BASIC[f]);
  MOVES.push(composeMove(BASIC[f], BASIC[f]));
  MOVES.push(composeMove(MOVES[f * 3 + 1], BASIC[f]));
}

// A cube state: corner/edge permutation and orientation.
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Apply move m to cube c in place (c = c * MOVES[m]).
function applyMove(c, m) {
  const mv = MOVES[m];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[mv.cp[to]];
    co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[mv.ep[to]];
    eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet layout: faces U,R,F,D,L,B, nine facelets each, row by row as the
// face is seen from outside with U up (F at the bottom of U's picture, F at
// the top of D's). CORNER_FACELET[i] lists the three facelet indices of
// corner position i, in the order of the corner's home colours; EDGE_FACELET
// the same for edges.
const F = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// Parse a 54-letter facelet string into a cube, or null when it names none.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1 works in (twist, flip, slice); phase 2 in
// (corner permutation, UD-edge permutation, middle-edge permutation).
// ---------------------------------------------------------------------------

function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Lehmer code: rank of a permutation (0..n!-1), and back.
function permRank(p) {
  const n = p.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permFromRank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  let r = rank;
  for (let i = n - 1; i >= 0; i--) {
    const f = FACT[i];
    const idx = Math.floor(r / f);
    r -= idx * f;
    p[n - 1 - i] = avail.splice(idx, 1)[0];
  }
  return p;
}

// Corner orientation as a base-3 number over the first seven corners
// (the eighth is fixed by the orientation sum). Solved = 0.
function twistOf(c) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
// Edge orientation as a base-2 number over the first eleven edges.
function flipOf(c) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
// Which four of the twelve edge slots hold the middle-slice edges
// (FR, FL, BL, BR = cubies 8..11), as a combination rank. Solved = 494.
function sliceOf(c) {
  const pos = [];
  for (let p = 0; p < 12; p++) if (c.ep[p] >= 8) pos.push(p);
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
const SLICE_SOLVED = 494;
// Corner permutation rank (0..40319). Solved = 0.
function cornerPermOf(c) { return permRank(c.cp); }
// Permutation of the eight U/D edges among their slots (0..40319).
// Only meaningful inside the phase-1 subgroup, where those slots hold
// exactly those edges. Solved = 0.
function edgePermUDOf(c) { return permRank(c.ep.slice(0, 8)); }
// Permutation of the four middle edges among their slots (0..23).
function middlePermOf(c) { return permRank(c.ep.slice(8, 12).map((v) => v - 8)); }

// Build a cube holding one coordinate value, everything else solved.
// These make the move tables self-consistent: a table entry is read off a
// real cube that is turned and re-read, never hand-derived.
function cubeFromTwist(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; sum += c.co[i]; t = Math.floor(t / 3); }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeFromFlip(f) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f % 2; sum += c.eo[i]; f = Math.floor(f / 2); }
  c.eo[11] = sum % 2;
  return c;
}
function cubeFromSlice(s) {
  const c = solvedCube();
  let rem = s;
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= rem) p++;
    pos[k - 1] = p;
    rem -= binom(p, k);
  }
  const middle = [8, 9, 10, 11];
  const ud = [0, 1, 2, 3, 4, 5, 6, 7];
  let mi = 0; let ui = 0;
  for (let p = 0; p < 12; p++) {
    if (mi < 4 && pos[mi] === p) { c.ep[p] = middle[mi]; mi++; }
    else { c.ep[p] = ud[ui]; ui++; }
  }
  return c;
}
function cubeFromCornerPerm(p) {
  const c = solvedCube();
  c.cp = permFromRank(p, 8);
  return c;
}
function cubeFromEdgePermUD(p) {
  const c = solvedCube();
  const perm = permFromRank(p, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = perm[i];
  return c;
}
function cubeFromMiddlePerm(p) {
  const c = solvedCube();
  const perm = permFromRank(p, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + perm[i];
  return c;
}

// ---------------------------------------------------------------------------
// Tables. Move tables are flat typed arrays, built by turning a real cube
// and re-reading the coordinate. Pruning tables are BFS depths from solved.
// The search uses combined pruning tables (a pair of coordinates at once),
// which bound the distance far more tightly than either coordinate alone.
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_EP = 40320;
const N_MP = 24;

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// The ten subgroup moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Allowed next moves after a move on face `last` (6 = none yet): never the
// same face twice in a row (two same-face moves collapse to one), and never
// an opposite face out of order (U then D is the same state as D then U).
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const n1 = [];
  const n2 = [];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (last <= 5) {
      if (face === last) continue;
      if (OPPOSITE[face] === last && face < last) continue;
    }
    n1.push(m);
  }
  for (let j = 0; j < 10; j++) {
    const m = G1_MOVES[j];
    const face = (m / 3) | 0;
    if (last <= 5) {
      if (face === last) continue;
      if (OPPOSITE[face] === last && face < last) continue;
    }
    n2.push(j);
  }
  NEXT1.push(n1);
  NEXT2.push(n2);
}

function buildMoveTable(size, fromCoord, toCoord, moves) {
  const table = new Int32Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    for (let j = 0; j < moves.length; j++) {
      const c = fromCoord(v);
      applyMove(c, moves[j]);
      table[v * moves.length + j] = toCoord(c);
    }
  }
  return table;
}

// Combined pruning table for a pair of coordinates (a, b), indexed
// a * sizeB + b. BFS from the solved pair over the move tables.
function buildCombinedPrune(sizeA, sizeB, aSolved, bSolved, moveA, moveB, moveCount) {
  const total = sizeA * sizeB;
  const prune = new Int8Array(total).fill(-1);
  const start = aSolved * sizeB + bSolved;
  prune[start] = 0;
  let frontier = [start];
  let depth = 0;
  while (frontier.length > 0) {
    depth++;
    const next = [];
    for (let fi = 0; fi < frontier.length; fi++) {
      const idx = frontier[fi];
      const a = (idx / sizeB) | 0;
      const b = idx - a * sizeB;
      const baseA = a * moveCount;
      const baseB = b * moveCount;
      for (let m = 0; m < moveCount; m++) {
        const nidx = moveA[baseA + m] * sizeB + moveB[baseB + m];
        if (prune[nidx] === -1) { prune[nidx] = depth; next.push(nidx); }
      }
    }
    frontier = next;
  }
  return prune;
}

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE;
let CP_MOVE, EP_MOVE, MP_MOVE;
// Combined pruning tables (the search's heuristic).
let SLICE_FLIP_PRUNE, SLICE_TWIST_PRUNE, CP_MP_PRUNE, EP_MP_PRUNE;

function initTables() {
  TWIST_MOVE = buildMoveTable(N_TWIST, cubeFromTwist, twistOf, ALL_MOVES);
  FLIP_MOVE = buildMoveTable(N_FLIP, cubeFromFlip, flipOf, ALL_MOVES);
  SLICE_MOVE = buildMoveTable(N_SLICE, cubeFromSlice, sliceOf, ALL_MOVES);
  CP_MOVE = buildMoveTable(N_CP, cubeFromCornerPerm, cornerPermOf, G1_MOVES);
  EP_MOVE = buildMoveTable(N_EP, cubeFromEdgePermUD, edgePermUDOf, G1_MOVES);
  MP_MOVE = buildMoveTable(N_MP, cubeFromMiddlePerm, middlePermOf, G1_MOVES);
  // Phase 1: (slice, flip) and (slice, twist). Solved pair: slice 494, flip/twist 0.
  SLICE_FLIP_PRUNE = buildCombinedPrune(N_SLICE, N_FLIP, SLICE_SOLVED, 0, SLICE_MOVE, FLIP_MOVE, 18);
  SLICE_TWIST_PRUNE = buildCombinedPrune(N_SLICE, N_TWIST, SLICE_SOLVED, 0, SLICE_MOVE, TWIST_MOVE, 18);
  // Phase 2: (corner perm, middle perm) and (UD-edge perm, middle perm).
  CP_MP_PRUNE = buildCombinedPrune(N_CP, N_MP, 0, 0, CP_MOVE, MP_MOVE, 10);
  EP_MP_PRUNE = buildCombinedPrune(N_EP, N_MP, 0, 0, EP_MOVE, MP_MOVE, 10);
}

// Phase-1 lower bound: the most either combined table says is still needed.
function dist1(flip, twist, slice) {
  const a = SLICE_FLIP_PRUNE[slice * N_FLIP + flip];
  const b = SLICE_TWIST_PRUNE[slice * N_TWIST + twist];
  return a > b ? a : b;
}
// Phase-2 lower bound.
function dist2(cp, ep, mp) {
  const a = CP_MP_PRUNE[cp * N_MP + mp];
  const b = EP_MP_PRUNE[ep * N_MP + mp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Search. Deterministic node budgets cap every search (never the clock),
// so two runs write identical bytes.
// ---------------------------------------------------------------------------

let nodes = 0;
let nodeLimit = 0;
let budgetHit = false;
// Best solution found so far in this solve, and its length.
let best = null;
let bestLen = 0;
// Set once a solution is found: the search stops at the first one.
let found = false;
const path = new Int8Array(64);

// Phase-2 depth-first search, depth at most `target`. Returns the depth at
// which the cube is solved (<= target), or -1.
function phase2(depth, target, cp, ep, mp, last) {
  if (++nodes > nodeLimit) { budgetHit = true; return -1; }
  if (cp === 0 && ep === 0 && mp === 0) return depth;
  if (depth === target) return -1;
  if (dist2(cp, ep, mp) > target - depth) return -1;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const j = next[k];
    path[depth] = G1_MOVES[j];
    const r = phase2(depth + 1, target, CP_MOVE[cp * 10 + j], EP_MOVE[ep * 10 + j], MP_MOVE[mp * 10 + j], (G1_MOVES[j] / 3) | 0);
    if (r >= 0) return r;
    if (budgetHit) return -1;
  }
  return -1;
}

// Try phase 2 from a phase-1 state reached in d1 moves. `initCube` is the
// scrambled cube; the phase-1 moves are path[0..d1). Searches phase-2
// depths from their lower bound upward while the total stays under bestLen.
function startPhase2(d1, initCube) {
  const cube = cloneCube(initCube);
  for (let i = 0; i < d1; i++) applyMove(cube, path[i]);
  const cp = cornerPermOf(cube);
  const ep = edgePermUDOf(cube);
  const mp = middlePermOf(cube);
  const d2min = dist2(cp, ep, mp);
  const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    const solvedDepth = phase2(d1, d1 + d2, cp, ep, mp, last);
    if (solvedDepth >= 0) {
      best = Array.from(path.subarray(0, solvedDepth));
      bestLen = solvedDepth;
      found = true;
      return;
    }
    if (budgetHit) return;
  }
}

// Phase-1 depth-first search to at most `togo` more moves. At every node
// already in the G1 subgroup (dist1 == 0) phase 2 is tried immediately,
// so a solution whose phase-1 part is shorter than the current depth is
// caught without waiting for the exact depth.
function phase1(depth, togo, flip, twist, slice, last, initCube) {
  if (++nodes > nodeLimit) { budgetHit = true; return; }
  if (found) return;
  const d1 = dist1(flip, twist, slice);
  if (d1 === 0) { startPhase2(depth, initCube); return; }
  if (togo === 0) return;
  if (d1 > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    path[depth] = m;
    phase1(depth + 1, togo - 1,
      FLIP_MOVE[flip * 18 + m], TWIST_MOVE[twist * 18 + m], SLICE_MOVE[slice * 18 + m],
      (m / 3) | 0, initCube);
    if (budgetHit || found) return;
  }
}

// One bounded search for a solution of at most maxLen moves: phase-1 depths
// from 0 upward, phase 2 after each. Returns the first solution found, or
// null when the tree is exhausted or the node budget runs out.
function searchMaxLen(initCube, maxLen, budget) {
  nodes = 0;
  nodeLimit = budget;
  budgetHit = false;
  best = null;
  bestLen = maxLen + 1;
  found = false;
  const flip = flipOf(initCube);
  const twist = twistOf(initCube);
  const slice = sliceOf(initCube);
  if (flip === 0 && twist === 0 && slice === SLICE_SOLVED && isSolved(initCube)) return [];
  for (let d1 = 0; d1 < bestLen && !budgetHit && !found; d1++) {
    phase1(0, d1, flip, twist, slice, 6, initCube);
  }
  return best;
}

// Solve one cube. First a quick solve at 22 moves (the baseline's bound,
// so a solution is always found fast), then try to shorten it one move at
// a time, each attempt capped by a node budget.
function solveCube(initCube, quickBudget, improveBudget) {
  let b = searchMaxLen(initCube, 22, quickBudget);
  if (!b) return null;
  for (let target = b.length - 1; target >= 16; target--) {
    const sol = searchMaxLen(initCube, target, improveBudget);
    if (sol) b = sol;
    else break;
  }
  return b;
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Node budgets (deterministic). The quick solve mirrors the baseline's
// bound; each shortening attempt gets its own budget. Tuned so ten cubes
// fit the 60-second wall with room to spare.
const QUICK_BUDGET = 2000000;
const IMPROVE_BUDGET = 50000000;

function main() {
  initTables();
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube, QUICK_BUDGET, IMPROVE_BUDGET);
    if (moves === null) throw new Error(`${id}: no solution found`);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
export { solvedCube, cloneCube, applyMove, isSolved, toFacelets, fromFacelets,
  twistOf, flipOf, sliceOf, cornerPermOf, edgePermUDOf, middlePermOf,
  initTables, solveCube, searchMaxLen, MOVES, MOVE_NAMES, dist1, dist2 };
