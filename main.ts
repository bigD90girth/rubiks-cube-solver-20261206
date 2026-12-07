// Veyl Reach is a game; this is a Rubik's Cube solver for make.fun's
// rubiks-cube-solver-01 run 20261206 ("Build the best Rubik's Cube solver, 6 December 2026").
//
// Own implementation of Herbert Kociemba's two-phase algorithm. Phase 1 drives a
// cube into the subgroup G1 = <U, D, R2, L2, F2, B2> (no quarter turn of a side
// face); phase 2 solves inside G1. The solver tries all six orientations of the
// cube (each of the three axes as U/D, both ways up) and keeps the shortest total,
// because the best axis varies per cube. All coordinates, move tables and pruning
// tables are generated at runtime from the cube's own move definitions, so the
// repository ships no lookup data. The search is budgeted by a fixed node count
// per cube, never by the wall clock, so the same input always yields the same
// output.
//
// The cube model is the standard cubie model (corners cp/co, edges ep/eo) with
// the facelet string in Kociemba order U, R, F, D, L, B; a move is a face letter,
// optionally with 2 or ', and the half-turn metric counts each as one move.
//
// Usage: node main.ts (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories, as the kit's
//   starter does, for local runs.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_OF = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// ---------------------------------------------------------------- the cube
//
// A corner slot is named by the faces meeting there, in the order the facelet
// string lists them; same for edges. Corner 0 is URF, 1 UFL, 2 ULB, 3 UBR,
// 4 DFR, 5 DLF, 6 DBL, 7 DRB. Edge 0 is UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF,
// 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR.
//
// A quarter turn is stored as four arrays: for each destination slot, which
// cubie moves there, and how much its orientation shifts. The six turns below
// are the cube's own geometry: U spins the top layer, R the right layer, and
// so on, each clockwise as seen looking at that face.

const QUARTER = [
  // U: top corners URF->UFL->ULB->UBR cycle, top edges UR->UF->UL->UB cycle.
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R: right column cycles URF->DFR->DRB->UBR, edges UR->FR->DR->BR.
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F: front face cycles URF->UFL->DLF->DFR, edges UF->FL->DF->FR.
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D: bottom corners DFR->DLF->DBL->DRB cycle, bottom edges DR->DF->DL->DB cycle.
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L: left column cycles UFL->ULB->DBL->DLF, edges UL->BL->DL->FL.
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B: back face cycles ULB->UBR->DRB->DBL, edges UB->BR->DB->BL.
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose turn a followed by turn b into one transform.
function composeTurn(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// All 18 moves: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const TURNS = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  const h = composeTurn(q, q);
  TURNS.push(q, h, composeTurn(h, q));
}
// Split into per-array tables for the coordinate code below.
const TCP = TURNS.map((t) => t.cp);
const TCO = TURNS.map((t) => t.co);
const TEP = TURNS.map((t) => t.ep);
const TEO = TURNS.map((t) => t.eo);

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet positions of each cubie slot, from the net in the format's definition:
// fl(face, n) = 9 * face index + n - 1, n = 1..9 row-major as the face is seen
// from outside.
const fl = (face, n) => 9 * FACE_OF[face] + n - 1;
const CORNER_AT = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_AT = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  turn(m) {
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[TCP[m][i]]; co[i] = (this.co[TCP[m][i]] + TCO[m][i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[TEP[m][i]]; eo[i] = (this.eo[TEP[m][i]] + TEO[m][i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_AT[i][(n + this.co[i]) % 3]] = CORNER_NAMES[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_AT[i][(n + this.eo[i]) % 2]] = EDGE_NAMES[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_AT[i][(ori + 1) % 3]];
      const col2 = s[CORNER_AT[i][(ori + 2) % 3]];
      const j = CORNER_NAMES.findIndex((cc) => cc[0] === s[CORNER_AT[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_AT[i][0]];
      const b = s[EDGE_AT[i][1]];
      let j = EDGE_NAMES.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_NAMES.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------- coordinates
//
// Phase 1 tracks three numbers: the corner twist (3^7 = 2187), the edge flip
// (2^11 = 2048), and the slice (which 4 of the 12 edge slots hold the slice
// edges FR, FL, BL, BR: C(12,4) = 495). A cube is in G1 exactly when all three
// are at their solved values.
//
// Phase 2 tracks three more: the permutation of the six U/D corners
// (URF..DLF: C(8,6) * 6! = 20160), the permutation of the six U/D edges
// (UR..DF: C(12,6) * 6! is not the count — see subsetCoord below, it is
// C(8,6) * 6! = 20160 because inside G1 the six U/D edges live in the eight
// U/D slots), and the permutation of the four slice edges (4! = 24), plus the
// corner parity (2). The pruning tables below are built over pairs of these.
//
// subsetCoord encodes a subset of pieces: which slots hold them (a combinadic
// rank, counted from the far end so the solved position ranks 0 for the slice)
// times the factorial of the subset size, plus the Lehmer rank of the pieces in
// slot order. Its inverse unpicks both parts.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Rank of the combination "the slots holding the pieces of subset" among all
// C(n, k) choices, counted from the far end: positions p (increasing) become
// q = n - 1 - p (decreasing), and the rank is sum_j C(q_j, j + 1).
function combRank(positions, n, k) {
  let rank = 0;
  for (let j = 0; j < k; j++) rank += CNK[n - 1 - positions[k - 1 - j]][j + 1];
  return rank;
}
// Inverse: the positions (increasing) of the combination with the given rank.
function combUnrank(rank, n, k) {
  const qs = new Array(k);
  let rem = rank;
  for (let j = k - 1; j >= 0; j--) {
    let q = j;
    while (CNK[q + 1][j + 1] <= rem) q++;
    qs[j] = q;
    rem -= CNK[q][j + 1];
  }
  const positions = new Array(k);
  for (let j = 0; j < k; j++) positions[j] = n - 1 - qs[k - 1 - j];
  return positions;
}
// Lehmer rank of the pieces (in slot order) among all k! orders.
function permRank(pieces) {
  const k = pieces.length;
  let rank = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (pieces[j] < pieces[i]) smaller++;
    rank = rank * (k - i) + smaller;
  }
  return rank;
}
function permUnrank(rank, k, base) {
  const avail = [];
  for (let i = 0; i < k; i++) avail.push(base + i);
  const pieces = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const c = (rank / f) | 0;
    pieces[i] = avail.splice(c, 1)[0];
    rank -= c * f;
  }
  return pieces;
}

// Encode/decode a subset of pieces (given by their ids) as one coordinate.
// n = number of slots the pieces can sit in, k = subset size.
function subsetCoord(pieces, perm, n) {
  const k = pieces.length;
  const slots = [];
  for (let s = 0; s < n; s++) if (pieces.includes(perm[s])) slots.push(s);
  const inOrder = slots.map((s) => perm[s]);
  return combRank(slots, n, k) * FACT[k] + permRank(inOrder);
}
function subsetUncoord(value, pieces, n) {
  const k = pieces.length;
  const slots = combUnrank((value / FACT[k]) | 0, n, k);
  const inOrder = permUnrank(value % FACT[k], k, 0).map((i) => pieces[i]);
  const perm = new Array(n).fill(-1);
  for (let j = 0; j < k; j++) perm[slots[j]] = inOrder[j];
  return perm;
}

// Complete a partial permutation (subset pieces placed, -1 elsewhere) into a
// full one by filling the empty slots with the remaining pieces in order.
function completePerm(sub, subset, n) {
  const rest = [];
  for (let p = 0; p < n; p++) if (!subset.includes(p)) rest.push(p);
  const out = new Array(n);
  let r = 0;
  for (let i = 0; i < n; i++) out[i] = sub[i] === -1 ? rest[r++] : sub[i];
  return out;
}

const twistOf = (co) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
};
function twistTo(v, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
const flipOf = (eo) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
};
function flipTo(v, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; s += eo[i]; v = (v / 2) | 0; }
  eo[11] = s % 2;
};
// The slice coordinate: the combination (0..494) of the four slots holding the
// slice edges FR, FL, BL, BR. (The full FR coordinate is this times 24 plus the
// slice permutation; the slice alone is what phase 1 tracks.)
const sliceOf = (ep) => {
  const slots = [];
  for (let s = 0; s < 12; s++) if (ep[s] >= 8) slots.push(s);
  return combRank(slots, 12, 4);
};
const slicePermOf = (ep) => {
  // The order of the slice edges among the four slice slots, as a 0..23 rank.
  const at = [];
  for (let s = 8; s < 12; s++) at.push(ep[s]);
  return permRank(at.map((p) => p - 8));
};
// The six U/D corners (0..5) among the 8 corner slots; the six U/D edges
// (0..5) among the 8 U/D edge slots (slots 0..7); both rank 0..20159.
const corner6Of = (cp) => subsetCoord([0, 1, 2, 3, 4, 5], cp, 8);
const edge6Of = (ep) => {
  const slots = [];
  for (let s = 0; s < 8; s++) if (ep[s] < 6) slots.push(s);
  // Undefined when a side-face quarter turn has carried a U/D edge into the
  // slice slots; the table that reads this is only ever used for G1 moves,
  // which keep all six U/D edges in the U/D slots, so 0 is a safe placeholder.
  if (slots.length < 6) return 0;
  return combRank(slots, 8, 6) * 720 + permRank(slots.map((s) => ep[s]));
};
function edge6To(v, ep) {
  const slots = combUnrank((v / 720) | 0, 8, 6);
  const inOrder = permUnrank(v % 720, 6, 0);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let j = 0; j < 6; j++) ep[slots[j]] = inOrder[j];
  let next = 6;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = next++;
}
const cornerParityOf = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE2 = 24;
const N_C6 = 20160, N_E6 = 20160;

// The solved value of each coordinate, read off the solved cube (not assumed).
const SOLVED = (() => {
  const c = new Cube();
  return {
    twist: twistOf(c.co), flip: flipOf(c.eo), slice: sliceOf(c.ep),
    slicePerm: slicePermOf(c.ep), corner6: corner6Of(c.cp), edge6: edge6Of(c.ep),
    parity: cornerParityOf(c.cp),
  };
})();

// ---------------------------------------------------------------- tables
//
// Move tables: for each coordinate, the value it moves to under each of the 18
// moves. Built by decoding a value into cubie arrays, applying the move, and
// encoding again. Pruning tables: breadth-first distances from the solved value
// over pairs of coordinates, which lower-bound the moves still needed.

const T = {};

function buildMoveTables() {
  T.twist = new Int32Array(N_TWIST * 18);
  T.flip = new Int32Array(N_FLIP * 18);
  T.slice = new Int32Array(N_SLICE * 18);
  T.fr = new Int32Array(11880 * 18); // slice edges FR..BR: 495 * 24
  T.corner6 = new Int32Array(N_C6 * 18);
  T.edge6 = new Int32Array(N_E6 * 18);
  const co = new Array(8), nco = new Array(8);
  for (let v = 0; v < N_TWIST; v++) {
    twistTo(v, co);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) nco[i] = (co[TCP[m][i]] + TCO[m][i]) % 3;
      T.twist[v * 18 + m] = twistOf(nco);
    }
  }
  const eo = new Array(12), neo = new Array(12);
  for (let v = 0; v < N_FLIP; v++) {
    flipTo(v, eo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) neo[i] = (eo[TEP[m][i]] + TEO[m][i]) % 2;
      T.flip[v * 18 + m] = flipOf(neo);
    }
  }
  const ep = new Array(12), nep = new Array(12);
  for (let v = 0; v < N_SLICE; v++) {
    const full = completePerm(subsetUncoord(v * 24, [8, 9, 10, 11], 12), [8, 9, 10, 11], 12);
    for (let i = 0; i < 12; i++) ep[i] = full[i];
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) nep[i] = ep[TEP[m][i]];
      T.slice[v * 18 + m] = sliceOf(nep);
    }
  }
  // The FR coordinate (slice combination x 24 + slice permutation) needs the
  // permutation part too; build it directly from full edge arrays.
  for (let v = 0; v < 11880; v++) {
    const full = completePerm(subsetUncoord(v, [8, 9, 10, 11], 12), [8, 9, 10, 11], 12);
    for (let i = 0; i < 12; i++) ep[i] = full[i];
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) nep[i] = ep[TEP[m][i]];
      T.fr[v * 18 + m] = subsetCoord([8, 9, 10, 11], nep, 12);
    }
  }
  const cp = new Array(8), ncp = new Array(8);
  for (let v = 0; v < N_C6; v++) {
    const full = completePerm(subsetUncoord(v, [0, 1, 2, 3, 4, 5], 8), [0, 1, 2, 3, 4, 5], 8);
    for (let i = 0; i < 8; i++) cp[i] = full[i];
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) ncp[i] = cp[TCP[m][i]];
      T.corner6[v * 18 + m] = corner6Of(ncp);
    }
  }
  for (let v = 0; v < N_E6; v++) {
    edge6To(v, ep);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) nep[i] = ep[TEP[m][i]];
      T.edge6[v * 18 + m] = edge6Of(nep);
    }
  }
}

// Breadth-first distances from `start` over pairs (a, b) moved together by
// `moves`. The table is indexed a * nB + b.
function bfsPairs(nA, nB, moveA, moveB, moves, startA, startB) {
  const N = nA * nB;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  const s = startA * nB + startB;
  dist[s] = 0;
  q[tail++] = s;
  while (head < tail) {
    const x = q[head++];
    const d = dist[x] + 1;
    const a = (x / nB) | 0, b = x % nB;
    const baseA = a * 18, baseB = b * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nx = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[nx] < 0) { dist[nx] = d; q[tail++] = nx; }
    }
  }
  return dist;
}

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2 (quarter turns of a
// side face would leave G1).
const G1_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const G1_FACE = [0, 0, 0, 1, 2, 3, 3, 3, 4, 5];
const IN_G1 = new Uint8Array(18);
for (const m of G1_MOVES) IN_G1[m] = 1;

function buildPruningTables() {
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1: (slice, flip) and (slice, twist).
  T.pSliceFlip = bfsPairs(N_SLICE, N_FLIP, T.slice, T.flip, all18, SOLVED.slice, SOLVED.flip);
  T.pSliceTwist = bfsPairs(N_SLICE, N_TWIST, T.slice, T.twist, all18, SOLVED.slice, SOLVED.twist);
  // Phase 2: pairs of (edge6, slicePerm) and (corner6, slicePerm), each with a
  // parity bit. Index: ((coord * 24 + slicePerm) * 2 + parity). The slicePerm
  // moves by the FR table restricted to values under 24 (inside G1 the slice
  // edges never leave the slice slots, so the FR coordinate stays a permutation).
  buildPhase2Pruning();
}

// Parity flips on a quarter turn of any face (a 4-cycle of corners is an odd
// permutation); half turns keep it.
const PARITY_FLIP = new Uint8Array(18);
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) {
  PARITY_FLIP[f * 3 + p] = p !== 1 ? 1 : 0;
}

function buildPhase2Pruning() {
  // One routine, run for the edge coordinate and for the corner coordinate.
  const build = (coordMove, solvedCoord) => {
    const N = N_C6 * N_SLICE2 * 2;
    const dist = new Int8Array(N).fill(-1);
    const q = new Int32Array(N);
    let head = 0, tail = 0;
    const s = ((solvedCoord * N_SLICE2 + SOLVED.slicePerm) * 2 + SOLVED.parity);
    dist[s] = 0;
    q[tail++] = s;
    while (head < tail) {
      const x = q[head++];
      const d = dist[x] + 1;
      const parity = x % 2;
      const rest = (x / 2) | 0;
      const slicePerm = rest % N_SLICE2;
      const coord = (rest / N_SLICE2) | 0;
      for (let k = 0; k < G1_MOVES.length; k++) {
        const m = G1_MOVES[k];
        const nc = coordMove[coord * 18 + m];
        const ns = T.fr[slicePerm * 18 + m];
        const np = parity ^ PARITY_FLIP[m];
        const nx = ((nc * N_SLICE2 + ns) * 2 + np);
        if (dist[nx] < 0) { dist[nx] = d; q[tail++] = nx; }
      }
    }
    return dist;
  };
  T.pEdge = build(T.edge6, SOLVED.edge6);
  T.pCorner = build(T.corner6, SOLVED.corner6);
}

function initTables() {
  if (T.ready) return;
  buildMoveTables();
  buildPruningTables();
  T.ready = true;
}

// ---------------------------------------------------------------- search
//
// A trial is one two-phase search of one cube with a node budget. Phase 1
// walks depths from its lower bound upward; at every node inside G1 it runs an
// exact phase 2 (depths from its lower bound upward) and records the best total
// found. The trial stops when its node budget is spent or the tree is walked.

// Moves allowed after a move of face `last` (6 = none yet): no face twice in a
// row, and opposite faces only in the order U-then-D, R-then-L, F-then-B, so no
// sequence is tried twice with the same effect.
const NEXT = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let f = 0; f < 6; f++) {
    if (last !== 6 && (f === last || f === last - 3)) continue;
    for (let p = 0; p < 3; p++) out.push(f * 3 + p);
  }
  return out;
});
const NEXT_G1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let k = 0; k < G1_MOVES.length; k++) {
    const m = G1_MOVES[k];
    const f = (m / 3) | 0;
    if (last !== 6 && (f === last || f === last - 3)) continue;
    out.push(m);
  }
  return out;
});

// Search state, reset per cube.
let S = null;

function h1(twist, flip, slice) {
  const a = T.pSliceFlip[slice * N_FLIP + flip];
  const b = T.pSliceTwist[slice * N_TWIST + twist];
  return a > b ? a : b;
}
function h2(edge6, corner6, slicePerm, parity) {
  const a = T.pEdge[((edge6 * N_SLICE2 + slicePerm) * 2 + parity)];
  const b = T.pCorner[((corner6 * N_SLICE2 + slicePerm) * 2 + parity)];
  return a > b ? a : b;
}

// Exact phase 2 by increasing depth; on success S.p2len is the length and
// S.path2 holds its moves.
function dfs2(edge6, corner6, slicePerm, parity, depth, maxDepth, lastFace) {
  if (++S.nodes > S.limit) { S.out = true; return false; }
  if (edge6 === SOLVED.edge6 && corner6 === SOLVED.corner6 && slicePerm === SOLVED.slicePerm && parity === SOLVED.parity) {
    S.p2len = depth;
    return true;
  }
  if (depth === maxDepth) return false;
  if (depth + h2(edge6, corner6, slicePerm, parity) > maxDepth) return false;
  const next = NEXT_G1[lastFace];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path2[depth] = m;
    if (dfs2(T.edge6[edge6 * 18 + m], T.corner6[corner6 * 18 + m], T.fr[slicePerm * 18 + m], parity ^ PARITY_FLIP[m], depth + 1, maxDepth, (m / 3) | 0)) return true;
    if (S.out) return false;
  }
  return false;
}

function tryPhase2(root, d1, maxTotal, lastFace) {
  // Rebuild the G1 cube by replaying the phase-1 path, then read its
  // phase-2 coordinates straight off the cubies.
  const c = root.clone();
  for (let i = 0; i < d1; i++) c.turn(S.path1[i]);
  const e6 = edge6Of(c.ep);
  const c6 = corner6Of(c.cp);
  const sp = slicePermOf(c.ep);
  const par = cornerParityOf(c.cp);
  // Memo: the shortest phase-2 length for a G1 state is fixed, so a state
  // seen before needs no new search — reuse its moves, or skip it when even
  // its best total cannot beat the incumbent. Only successes are stored: a
  // failed search may have been cut short by the remaining-length bound.
  const key = ((e6 * N_SLICE2 + sp) * 2 + par) * N_C6 + c6;
  const hit = S.memo.get(key);
  if (hit) {
    if (d1 + hit.len < S.bestLen) {
      S.p2len = hit.len;
      for (let i = 0; i < hit.len; i++) S.path2[i] = hit.moves[i];
      return true;
    }
    return false;
  }
  const h = h2(e6, c6, sp, par);
  const maxD2 = maxTotal - d1;
  for (let d2 = h; d2 <= maxD2; d2++) {
    if (dfs2(e6, c6, sp, par, 0, d2, lastFace)) {
      S.memo.set(key, { len: S.p2len, moves: Array.from(S.path2.subarray(0, S.p2len)) });
      return true;
    }
    if (S.out) return false;
  }
  return false;
}

function dfs1(twist, flip, slice, depth, limit1, lastFace, root, maxTotal) {
  if (++S.nodes > S.limit) { S.out = true; return; }
  if (twist === SOLVED.twist && flip === SOLVED.flip && slice === SOLVED.slice) {
    // A phase-1 path ending in a G1 move could be shortened by moving that
    // move into phase 2; skip those duplicates.
    if (depth === 0 || !IN_G1[S.path1[depth - 1]]) {
      if (tryPhase2(root, depth, maxTotal, lastFace)) {
        const total = depth + S.p2len;
        if (total < S.bestLen) {
          S.bestLen = total;
          S.best = Array.from(S.path1.subarray(0, depth));
          for (let i = 0; i < S.p2len; i++) S.best.push(S.path2[i]);
        }
      }
    }
    if (S.out) return;
  }
  if (depth === limit1) return;
  if (depth + h1(twist, flip, slice) > limit1) return;
  const next = NEXT[lastFace];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path1[depth] = m;
    dfs1(T.twist[twist * 18 + m], T.flip[flip * 18 + m], T.slice[slice * 18 + m], depth + 1, limit1, (m / 3) | 0, root, maxTotal);
    if (S.out) return;
  }
}

// One two-phase trial: the best solution of `cube` shorter than maxTotal that
// `nodeBudget` nodes can find, or null. The phase-1 depth cap is 12, the
// subgroup's diameter.
function trial(cube, nodeBudget, maxTotal) {
  S = {
    nodes: 0, limit: nodeBudget, out: false,
    best: null, bestLen: maxTotal,
    path1: new Int8Array(20), path2: new Int8Array(19), p2len: 0,
    memo: new Map(),
  };
  const twist = twistOf(cube.co), flip = flipOf(cube.eo), slice = sliceOf(cube.ep);
  const h = h1(twist, flip, slice);
  for (let limit1 = h; limit1 <= 12 && limit1 < S.bestLen && !S.out; limit1++) {
    dfs1(twist, flip, slice, 0, limit1, 6, cube, S.bestLen);
  }
  return S.best;
}

// ---------------------------------------------------------------- six views
//
// A whole-cube rotation relabels the faces: the facelet string is rebuilt
// through the rotation's facelet permutation and colour map, the relabelled
// cube is solved, and each move of the answer is mapped back through the
// rotation's inverse face map. The six tables below were derived from the
// cube's 3D geometry (facelet positions in space) and verified against the
// kit's own solver on 360 random scrambles: relabel, solve, map back, solved.

const VIEWS = [
  { name: 'U', rot: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53], col: [0, 1, 2, 3, 4, 5], face: [0, 1, 2, 3, 4, 5] },
  { name: 'D', rot: [27, 28, 29, 30, 31, 32, 33, 34, 35, 17, 16, 15, 14, 13, 12, 11, 10, 9, 53, 52, 51, 50, 49, 48, 47, 46, 45, 0, 1, 2, 3, 4, 5, 6, 7, 8, 44, 43, 42, 41, 40, 39, 38, 37, 36, 26, 25, 24, 23, 22, 21, 20, 19, 18], col: [3, 1, 5, 0, 4, 2], face: [3, 1, 5, 0, 4, 2] },
  { name: 'F', rot: [18, 19, 20, 21, 22, 23, 24, 25, 26, 15, 12, 9, 16, 13, 10, 17, 14, 11, 27, 28, 29, 30, 31, 32, 33, 34, 35, 53, 52, 51, 50, 49, 48, 47, 46, 45, 38, 41, 44, 37, 40, 43, 36, 39, 42, 8, 7, 6, 5, 4, 3, 2, 1, 0], col: [5, 1, 0, 2, 4, 3], face: [2, 1, 3, 5, 4, 0] },
  { name: 'B', rot: [53, 52, 51, 50, 49, 48, 47, 46, 45, 11, 14, 17, 10, 13, 16, 9, 12, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 18, 19, 20, 21, 22, 23, 24, 25, 26, 42, 39, 36, 43, 40, 37, 44, 41, 38, 35, 34, 33, 32, 31, 30, 29, 28, 27], col: [2, 1, 3, 5, 4, 0], face: [5, 1, 0, 2, 4, 3] },
  { name: 'R', rot: [11, 14, 17, 10, 13, 16, 9, 12, 15, 29, 32, 35, 28, 31, 34, 27, 30, 33, 20, 23, 26, 19, 22, 25, 18, 21, 24, 38, 41, 44, 37, 40, 43, 36, 39, 42, 2, 5, 8, 1, 4, 7, 0, 3, 6, 51, 48, 45, 52, 49, 46, 53, 50, 47], col: [4, 0, 2, 1, 3, 5], face: [1, 3, 2, 4, 0, 5] },
  { name: 'L', rot: [42, 39, 36, 43, 40, 37, 44, 41, 38, 6, 3, 0, 7, 4, 1, 8, 5, 2, 24, 21, 18, 25, 22, 19, 26, 23, 20, 15, 12, 9, 16, 13, 10, 17, 14, 11, 33, 30, 27, 34, 31, 28, 35, 32, 29, 47, 50, 53, 46, 49, 52, 45, 48, 51], col: [1, 3, 2, 4, 0, 5], face: [4, 0, 2, 1, 3, 5] },
];

function relabelledCube(cube, view) {
  const s = cube.toFacelets();
  let out = '';
  for (let i = 0; i < 54; i++) out += FACES[view.col[FACE_OF[s[view.rot[i]]]]];
  return Cube.fromFacelets(out);
}

// ---------------------------------------------------------------- driver
//
// Node budget per cube, split across the six views. Views are tried in order
// of their phase-1 lower bound (cheapest first), each with the same cap; a
// view whose lower bound cannot beat the best so far is skipped outright.

const NODES_PER_VIEW = 8000000;
// Inverse-cube leg (attempt B1): solving the inverse cube with the same
// six-view search and inverting the answer gives a second, independent draw
// from the solution-length distribution; keep the shorter of the two. The
// inverse leg runs at a quarter of the forward budget and only looks for
// something strictly shorter than the forward answer, so it costs little wall.
const INVERSE_BUDGET = 0.25;

function inverseCube(c) {
  // Inverse of a cube in cubie coordinates: slot cp[i] holds cubie i with
  // twist (-co[i]) mod 3; slot ep[i] holds edge i with the same flip bit.
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
const invMove = (m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 1 ? 1 : 2 - p); };
const invSeq = (moves) => moves.map(invMove).reverse();

// Six-view two-phase solve with a scaled node budget; returns the shortest
// solution shorter than maxTotal, or null. Views are tried in order of their
// phase-1 lower bound (cheapest first); a view whose lower bound cannot beat
// the best so far is skipped outright.
function solveCubeBudget(cube, factor, maxTotal) {
  let best = null;
  let bestLen = maxTotal;
  const scored = VIEWS.map((view, i) => {
    const c = i === 0 ? cube : relabelledCube(cube, view);
    return { view, cube: c, h: h1(twistOf(c.co), flipOf(c.eo), sliceOf(c.ep)) };
  });
  scored.sort((a, b) => a.h - b.h);
  for (const { view, cube: c, h } of scored) {
    if (h >= bestLen) continue;
    const sol = trial(c, Math.floor(NODES_PER_VIEW * factor), bestLen);
    if (sol) {
      const back = sol.map((m) => view.face[(m / 3) | 0] * 3 + (m % 3));
      if (back.length < bestLen) { best = back; bestLen = back.length; }
    }
  }
  return best;
}

// Inverse leg, factored out: solve the inverse cube at a quarter budget and
// return the inverted answer when it beats the forward one, else null.
function solveInverseLeg(cube, forwardBest) {
  const inv = solveCubeBudget(inverseCube(cube), INVERSE_BUDGET, forwardBest.length);
  if (!inv) return null;
  const back = invSeq(inv);
  return back.length < forwardBest.length ? back : null;
}

function solveCube(cube) {
  initTables();
  let best = solveCubeBudget(cube, 1, 23); // first target: beat the house baseline's 22
  if (!best) {
    // Fallback: one long trial of the identity view; a cube must be answered.
    const sol = trial(cube, NODES_PER_VIEW * 4, 31);
    if (!sol) throw new Error('no solution found within the node budget');
    best = sol;
  }
  const invBest = solveInverseLeg(cube, best);
  if (invBest) best = invBest;
  return best;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(id + '/cube.txt names no cube');
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
