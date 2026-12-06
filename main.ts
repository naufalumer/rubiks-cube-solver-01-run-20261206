// rubiks-cube-solver: an original two-phase 3x3x3 solver, written for make.fun's
// "Build the best Rubik's Cube solver, 6 December 2026" bounty.
//
// One program answers 10 scrambled cubes (cube.txt facelet strings, Kociemba order)
// with move strings as short as possible in the half-turn metric, inside one 60 s run.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented from scratch here:
//   phase 1 drives the cube into the subgroup H (all corners/edges oriented, the four
//   middle-slice edges in the slice) with the 18 face turns; phase 2 solves inside H
//   with the 10 moves {U, U2, U', D, D2, D', R2, L2, F2, B2}. Both phases are depth-first
//   searches guided by pruning tables that this program builds itself at startup by
//   breadth-first search over small coordinate systems -- no table is shipped, no code
//   is read from anywhere but this file, and nothing is looked up on the network.
//   The search minimises the total length: every phase-1 solution found is finished by
//   an optimal phase-2 search bounded by the best total so far, and the best total only
//   ever shrinks. All budgets are node counts, never the wall clock, so two runs on the
//   same set write the same bytes.
//
// Determinism: fixed move order, no randomness, no clock reads, no environment reads
// except MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR. Node 22, no dependencies.
//
// Faces: U=0 R=1 F=2 D=3 L=4 B=5. Move m = face*3 + power, power 0 = quarter turn
// clockwise as seen looking at the face, 1 = half turn, 2 = counter-clockwise quarter.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube geometry
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). A quarter turn is a cubie permutation plus orientation deltas.
// These six turns are the cube's geometry (the same facts any cube model uses).

const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// The facelet positions of each cubie in Kociemba's 54-letter string (faces U R F D
// L B, nine facelets each). Corner i's three facelets, edge i's two, in home order:
// corner URF sits on U9 R1 F3, edge UR on U6 R2, and so on. They are checked against
// the kit's cube model by the test driver, which replays every solution with the kit.
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const FACE_OF = 'URFDLB';

function faceletIndex(face, n) {
  return 9 * FACE_OF.indexOf(face) + n - 1;
}

function buildFaceletTables() {
  // Corners: [U9,R1,F3] [U7,F1,L3] [U1,L1,B3] [U3,B1,R3] [D3,F9,R7] [D1,L9,F7] [D7,B9,L7] [D9,R9,B7]
  const c = [
    ['U', 9, 'R', 1, 'F', 3], ['U', 7, 'F', 1, 'L', 3], ['U', 1, 'L', 1, 'B', 3], ['U', 3, 'B', 1, 'R', 3],
    ['D', 3, 'F', 9, 'R', 7], ['D', 1, 'L', 9, 'F', 7], ['D', 7, 'B', 9, 'L', 7], ['D', 9, 'R', 9, 'B', 7],
  ];
  const e = [
    ['U', 6, 'R', 2], ['U', 8, 'F', 2], ['U', 4, 'L', 2], ['U', 2, 'B', 2],
    ['D', 6, 'R', 8], ['D', 2, 'F', 8], ['D', 4, 'L', 8], ['D', 8, 'B', 8],
    ['F', 6, 'R', 4], ['F', 4, 'L', 6], ['B', 6, 'L', 4], ['B', 4, 'R', 6],
  ];
  const cf = c.map((t) => [faceletIndex(t[0], t[1]), faceletIndex(t[2], t[3]), faceletIndex(t[4], t[5])]);
  const ef = e.map((t) => [faceletIndex(t[0], t[1]), faceletIndex(t[2], t[3])]);
  return { cf, ef };
}
const { cf: CF, ef: EF } = buildFaceletTables();

// ---------------------------------------------------------------- cubie state
// cp/co: corner permutation/orientation; ep/eo: edge permutation/orientation.
// applyMove(state, m) applies one of the 18 moves in place.

function applyBasic(s, face) {
  const cp = BASIC_CP[face], co = BASIC_CO[face], ep = BASIC_EP[face], eo = BASIC_EO[face];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = s.cp[cp[i]]; nco[i] = (s.co[cp[i]] + co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = s.ep[ep[i]]; neo[i] = s.eo[ep[i]] ^ eo[i]; }
  s.cp = ncp; s.co = nco; s.ep = nep; s.eo = neo;
}

function applyMove(s, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1; // power 0 = once, 1 = twice, 2 = three times
  for (let k = 0; k < times; k++) applyBasic(s, face);
}

function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

function isSolvedState(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// Facelet string of a cubie state (Kociemba order), for cross-checking with the kit.
function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE_OF[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}

// Parse a 54-letter facelet string into a cubie state, or null when it names no cube.
function fromFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACE_OF[i]) return null;
  const c = solvedState();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CF[i][ori]] !== 'U' && str[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CF[i][(ori + 1) % 3]];
    const col2 = str[CF[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === str[CF[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = str[EF[i][0]], b = str[EF[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== str) return null;
  return c;
}

const MOVE_NAME = (m) => FACE_OF[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
// Phase 1 tracks twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048) and slice (which 4 of the 12 edge slots hold a middle-slice edge,
// C(12,4) = 495). Phase 2 tracks corner permutation (8! = 40320), the permutation of
// the 8 non-slice edges (8! = 40320) and the permutation of the 4 slice edges (4! = 24).

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];

// Combination table C[n][k] for n <= 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Slice-position masks: index -> bitmask of the 4 slots holding slice edges, and
// the reverse map mask -> index (0..4095, -1 when the mask does not hold exactly 4
// bits). Enumerated in decreasing-mask order so that index 0 is the solved state:
// the slice edges home in slots FR FL BL BR (mask 0b111100000000).
const SLICE_MASK = new Int16Array(495);
const SLICE_INDEX = new Int16Array(4096).fill(-1);
{
  let idx = 0;
  for (let mask = 4095; mask >= 0; mask--) {
    let bits = 0;
    for (let b = 0; b < 12; b++) if (mask & (1 << b)) bits++;
    if (bits === 4) { SLICE_MASK[idx] = mask; SLICE_INDEX[mask] = idx; idx++; }
  }
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * POW2[i];
  return f;
}
// Slice coordinate: the 4 slots holding a slice edge (home edges FR FL BL BR = 8..11).
function sliceOf(ep) {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return SLICE_INDEX[mask];
}
// Lehmer code of an 8-permutation.
function perm8Of(p) {
  let code = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[7 - i];
  }
  return code;
}
// Permutation of the 8 non-slice edges, read in slot order, as a Lehmer code.
function edgePermOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) p.push(ep[i]);
  return perm8Of(p);
}
// Permutation of the 4 slice edges within the 4 slice slots, as a Lehmer code.
function slicePermOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(ep[i] - 8);
  let code = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[3 - i];
  }
  return code;
}

// ---------------------------------------------------------------- move tables
// Each table is a flat array: table[coord * 18 + m] = coord after move m.
// Built once at startup from the cubie moves, by decoding a coordinate, applying
// the move at cubie level, and encoding the result.

function buildTwistMove() {
  const t = new Uint16Array(2187 * 18);
  const co = new Array(8);
  for (let v = 0; v < 2187; v++) {
    let x = v, sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(s, m);
      t[v * 18 + m] = twistOf(s.co);
    }
  }
  return t;
}
function buildFlipMove() {
  const t = new Uint16Array(2048 * 18);
  const eo = new Array(12);
  for (let v = 0; v < 2048; v++) {
    let x = v, sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo.slice() };
      applyMove(s, m);
      t[v * 18 + m] = flipOf(s.eo);
    }
  }
  return t;
}
function buildSliceMove() {
  const t = new Uint16Array(495 * 18);
  for (let v = 0; v < 495; v++) {
    const mask = SLICE_MASK[v];
    const ep = new Array(12);
    // Place slice edges (8..11) on the mask's slots, other edges (0..7) elsewhere.
    let si = 8, oi = 0;
    for (let i = 0; i < 12; i++) { if (mask & (1 << i)) ep[i] = si++; else ep[i] = oi++; }
    for (let m = 0; m < 18; m++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(s, m);
      t[v * 18 + m] = sliceOf(s.ep);
    }
  }
  return t;
}
// Phase-2 move tables over the 10 subgroup moves H = [U U2 U' D D2 D' R2 L2 F2 B2]
// (move numbers 0,1,2, 9,10,11, 13, 16, 7, 4 -- i.e. faces U,D with all powers and
// R,L,F,B at power 1 only).
const H_MOVES = [0, 1, 2, 9, 10, 11, 13, 16, 7, 4];

function buildCornerPermMoveH() {
  const t = new Uint16Array(40320 * 10);
  const cp = new Array(8);
  for (let v = 0; v < 40320; v++) {
    // Decode Lehmer code into a permutation.
    let x = v;
    const avail = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = 0; i < 8; i++) { const f = FACT[7 - i]; const d = (x / f) | 0; x -= d * f; cp[i] = avail.splice(d, 1)[0]; }
    for (let h = 0; h < 10; h++) {
      const s = { cp: cp.slice(), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(s, H_MOVES[h]);
      t[v * 10 + h] = perm8Of(s.cp);
    }
  }
  return t;
}
function buildEdgePermMoveH() {
  const t = new Uint16Array(40320 * 10);
  const ep = new Array(12);
  for (let v = 0; v < 40320; v++) {
    let x = v;
    const avail = [0, 1, 2, 3, 4, 5, 6, 7];
    const p = new Array(8);
    for (let i = 0; i < 8; i++) { const f = FACT[7 - i]; const d = (x / f) | 0; x -= d * f; p[i] = avail.splice(d, 1)[0]; }
    for (let i = 0; i < 8; i++) ep[i] = p[i];
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    for (let h = 0; h < 10; h++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(s, H_MOVES[h]);
      t[v * 10 + h] = edgePermOf(s.ep);
    }
  }
  return t;
}
function buildSlicePermMoveH() {
  const t = new Uint8Array(24 * 10);
  for (let v = 0; v < 24; v++) {
    let x = v;
    const avail = [0, 1, 2, 3];
    const p = new Array(4);
    for (let i = 0; i < 4; i++) { const f = FACT[3 - i]; const d = (x / f) | 0; x -= d * f; p[i] = avail.splice(d, 1)[0]; }
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + p[0], 8 + p[1], 8 + p[2], 8 + p[3]];
    for (let h = 0; h < 10; h++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(s, H_MOVES[h]);
      t[v * 10 + h] = slicePermOf(s.ep);
    }
  }
  return t;
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first search from the solved coordinate over a move table: table[state]
// is the fewest moves to solved for that coordinate alone, hence an admissible
// heuristic (never overestimates). Combined tables (twist x flip, twist x slice,
// flip x slice, corner-perm x slice-perm, edge-perm x slice-perm) are far stronger
// than single coordinates, at the cost of a one-off build at startup.

function buildPrune(sizeA, sizeB, moveA, moveB, moves) {
  const n = sizeA * sizeB;
  const table = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  table[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1, depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const state = queue[head++];
      const a = (state / sizeB) | 0, b = state % sizeB;
      const baseA = a * moves, baseB = b * moves;
      for (let m = 0; m < moves; m++) {
        const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
        if (table[ns] === 255) { table[ns] = depth; queue[tail++] = ns; }
      }
    }
  }
  return table;
}

// ---------------------------------------------------------------- the solver
// Tables, built once at startup (a few seconds of breadth-first search; the entry
// ships no table at all). The two-phase search then runs per cube on node budgets.

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE;
let CP_MOVE_H, EP_MOVE_H, SP_MOVE_H;
let PRUNE_TF, PRUNE_TS, PRUNE_FS, PRUNE_CS, PRUNE_ES;

function initTables() {
  TWIST_MOVE = buildTwistMove();
  FLIP_MOVE = buildFlipMove();
  SLICE_MOVE = buildSliceMove();
  CP_MOVE_H = buildCornerPermMoveH();
  EP_MOVE_H = buildEdgePermMoveH();
  SP_MOVE_H = buildSlicePermMoveH();
  PRUNE_TF = buildPrune(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18);
  PRUNE_TS = buildPrune(2187, 495, TWIST_MOVE, SLICE_MOVE, 18);
  PRUNE_FS = buildPrune(2048, 495, FLIP_MOVE, SLICE_MOVE, 18);
  PRUNE_CS = buildPrune(40320, 24, CP_MOVE_H, SP_MOVE_H, 10);
  PRUNE_ES = buildPrune(40320, 24, EP_MOVE_H, SP_MOVE_H, 10);
}

// Node budget: one counter per cube, shared by both phases. Counting nodes, never
// the clock, is what keeps two runs byte-identical.
const NODES_PER_CUBE = 3000000;
const NODES_PER_PHASE2 = 100000;
const PHASE1_MAX_DEPTH = 12;

// Opposite face of f (pairs U/D, R/L, F/B).
const OPP = [3, 4, 5, 0, 1, 2];

// Phase-2 search: optimal (iterative deepening) solve of the subgroup state
// (cp, ep, sp) with the 10 H-moves. Returns the move list (move numbers) or null
// when the node cap or the depth cap is hit. `budget` is shared with phase 1.
function phase2Search(cp0, ep0, sp0, maxLen, budget) {
  const h0 = Math.max(PRUNE_CS[cp0 * 24 + sp0], PRUNE_ES[ep0 * 24 + sp0]);
  if (h0 > maxLen) return null;
  const path = new Int8Array(24);
  // Depth-first search bounded by `limit`, with the usual face pruning. `found`
  // is set to the solution path (as move numbers) when the solved state is hit.
  let found = null;
  let nodes = 0;
  let capped = false;
  const dfs = (cp, ep, sp, depth, limit, prevFace) => {
    if (found !== null) return true;
    if (budget.nodes >= budget.limit) return false;
    budget.nodes++; nodes++;
    if (nodes > NODES_PER_PHASE2) { capped = true; return false; }
    if (cp === 0 && ep === 0 && sp === 0) { found = Array.from(path.slice(0, depth)); return true; }
    const h = Math.max(PRUNE_CS[cp * 24 + sp], PRUNE_ES[ep * 24 + sp]);
    if (depth + h > limit) return false;
    for (let hh = 0; hh < 10; hh++) {
      const m = H_MOVES[hh];
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (f === OPP[prevFace] && f < prevFace) continue;
      path[depth] = m;
      if (dfs(CP_MOVE_H[cp * 10 + hh], EP_MOVE_H[ep * 10 + hh], SP_MOVE_H[sp * 10 + hh], depth + 1, limit, f)) return true;
      if (budget.nodes >= budget.limit || capped) return false;
    }
    return false;
  };
  for (let limit = h0; limit <= maxLen; limit++) {
    found = null; nodes = 0; capped = false;
    if (dfs(cp0, ep0, sp0, 0, limit, -1)) return found;
    if (budget.nodes >= budget.limit || capped) return null;
  }
  return null;
}

// Solve one cube. Returns the move list (move numbers), always a solving sequence
// when the search runs to its budget; the caller verifies it before writing.
function solveCube(start) {
  const tw0 = twistOf(start.co), fl0 = flipOf(start.eo), sl0 = sliceOf(start.ep);
  const budget = { nodes: 0, limit: NODES_PER_CUBE };
  let best = null;
  let bestLen = 23; // seed: accept a first solution of at most 22 moves, then improve
  const path = new Int8Array(12);

  // Phase-1 depth-first search. At every subgroup state found, finish with an
  // optimal phase-2 search bounded by the best total so far.
  const dfs1 = (tw, fl, sl, depth, prevFace) => {
    if (best !== null && budget.nodes >= budget.limit) return;
    budget.nodes++;
    if (tw === 0 && fl === 0 && sl === 0) {
      // Replay the phase-1 path to get the subgroup cube, then solve phase 2.
      // (At depth 0 this is the start cube itself, already in the subgroup.)
      const s = cloneState(start);
      for (let i = 0; i < depth; i++) applyMove(s, path[i]);
      const cp = perm8Of(s.cp), ep = edgePermOf(s.ep), sp = slicePermOf(s.ep);
      const h2 = Math.max(PRUNE_CS[cp * 24 + sp], PRUNE_ES[ep * 24 + sp]);
      if (depth + h2 < bestLen) {
        const p2 = phase2Search(cp, ep, sp, bestLen - depth - 1, budget);
        if (p2 !== null) {
          best = Array.from(path.slice(0, depth)).concat(p2);
          bestLen = best.length;
        }
      }
      return; // a phase-1 path stops when it first reaches the subgroup
    }
    if (depth === PHASE1_MAX_DEPTH) return;
    const h = Math.max(PRUNE_TF[tw * 2048 + fl], PRUNE_TS[tw * 495 + sl], PRUNE_FS[fl * 495 + sl]);
    if (depth + h > PHASE1_MAX_DEPTH) return;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (f === OPP[prevFace] && f < prevFace) continue;
      path[depth] = m;
      dfs1(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, f);
      if (budget.nodes >= budget.limit) return;
    }
  };
  dfs1(tw0, fl0, sl0, 0, -1);

  if (best === null) {
    // Rescue: the seed bound of 22 was never met inside the budget. Accept any
    // total, with a fresh small budget, so the cube still gets a valid answer.
    bestLen = 99;
    budget.nodes = 0;
    budget.limit = 200000;
    dfs1(tw0, fl0, sl0, 0, -1);
  }
  return best;
}

// ---------------------------------------------------------------- entry point
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let moves = null;
    if (!isSolvedState(cube)) moves = solveCube(cube);
    // Verify the answer replays to solved with this program's own cube model;
    // a failed verification writes an empty (valid, unscored) answer instead of
    // risking a bad run.
    let ok = false;
    if (moves !== null) {
      const check = cloneState(cube);
      for (const m of moves) applyMove(check, m);
      ok = isSolvedState(check);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (ok ? moves.map(MOVE_NAME).join(' ') : '') + '\n');
  }
}

main();
