// Rubik's Cube solver: my own Kociemba-style two-phase search, written from scratch.
//
// Design (mine, not a port of any solver):
//   Phase 1 reaches the subgroup H (all corners/edges oriented, UD-slice edges in
//   the slice) over coordinates (twist 2187, flip 2048, slice 495) with two BFS
//   pruning tables built at runtime. Phase 2 solves inside H over (corner perm
//   40320, U/D-edge perm 40320, slice perm 24) with two more BFS pruning tables.
//   Both phases are IDA* searches that count nodes, never the clock, so two runs
//   write byte-identical outputs. The node budget is fixed per cube.
//
// Cube model: cubie form, corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11), faces U R F D L B. A facelet
// string is Kociemba order (U R F D L B, nine facelets each). This matches the
// kit's subject specification; the move tables below are the cube's own geometry.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The six quarter turns, as "source" permutations plus orientation deltas:
// applying a turn sends the cubie at position SRC[f][i] to position i, twisting
// it by CO[f][i] (corners, mod 3) / EO[f][i] (edges, mod 2). Written from the
// cube's geometry: a clockwise turn as seen looking straight at the face.
const CP_SRC = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO_DELTA = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP_SRC = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO_DELTA = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cubie cube: cp/co (8 corners), ep/eo (12 edges). Identity when called bare.
function makeCube(cp, co, ep, eo) {
  return {
    cp: cp ? cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7],
    co: co ? co.slice() : [0, 0, 0, 0, 0, 0, 0, 0],
    ep: ep ? ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: eo ? eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyQuarter(c, f) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const s = CP_SRC[f], d = CO_DELTA[f];
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[s[i]]; co[i] = (c.co[s[i]] + d[i]) % 3; }
  const t = EP_SRC[f], e = EO_DELTA[f];
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[t[i]]; eo[i] = (c.eo[t[i]] + e[i]) % 2; }
  return makeCube(cp, co, ep, eo);
}

// The 18 moves (face*3+power) as composed cubie transforms.
const CUBIE_MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = makeCube();
  for (let p = 0; p < 3; p++) { cur = applyQuarter(cur, f); CUBIE_MOVES.push(cur); }
}
function applyMove(c, m) {
  const mv = CUBIE_MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[mv.cp[i]]; co[i] = (c.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[mv.ep[i]]; eo[i] = (c.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  return makeCube(cp, co, ep, eo);
}
function applyMoves(c, moves) {
  let cur = c;
  for (const m of moves) cur = applyMove(cur, m);
  return cur;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---- Facelet parsing (Kociemba order; centres pin the faces) ----
// Facelet index of facelet n (1..9) of a face: U 0..8, R 9..17, F 18..26,
// D 27..35, L 36..44, B 45..53. The corner/edge facelet triples below are the
// cube's net: each corner's three facelets, each edge's two.
const FIDX = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FIDX('U', 9), FIDX('R', 1), FIDX('F', 3)],
  [FIDX('U', 7), FIDX('F', 1), FIDX('L', 3)],
  [FIDX('U', 1), FIDX('L', 1), FIDX('B', 3)],
  [FIDX('U', 3), FIDX('B', 1), FIDX('R', 3)],
  [FIDX('D', 3), FIDX('F', 9), FIDX('R', 7)],
  [FIDX('D', 1), FIDX('L', 9), FIDX('F', 7)],
  [FIDX('D', 7), FIDX('B', 9), FIDX('L', 7)],
  [FIDX('D', 9), FIDX('R', 9), FIDX('B', 7)],
];
const EDGE_FACELET = [
  [FIDX('U', 6), FIDX('R', 2)],
  [FIDX('U', 8), FIDX('F', 2)],
  [FIDX('U', 4), FIDX('L', 2)],
  [FIDX('U', 2), FIDX('B', 2)],
  [FIDX('D', 6), FIDX('R', 8)],
  [FIDX('D', 2), FIDX('F', 8)],
  [FIDX('D', 4), FIDX('L', 8)],
  [FIDX('D', 8), FIDX('B', 8)],
  [FIDX('F', 6), FIDX('R', 4)],
  [FIDX('F', 4), FIDX('L', 6)],
  [FIDX('B', 6), FIDX('L', 4)],
  [FIDX('B', 4), FIDX('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cubie cube a 54-letter facelet string names, or null when it names none. */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = makeCube();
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

/** The facelet string of a cubie cube. */
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---- Small combinatorics: binomials and factorials ----
const Cnk = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push([]);
  for (let k = 0; k <= 12; k++) Cnk[n][k] = k > n ? 0 : k === 0 || k === n ? 1 : Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// ---- Coordinate encodings ----
// twist: co[0..6] as a base-3 number (co[7] is forced by the mod-3 sum).
function twistOf(c) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
function twistToCo(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// flip: eo[0..10] as bits (eo[11] is forced by the even parity).
function flipOf(c) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// slice: which 4 of the 12 edge slots hold a UD-slice edge (ep 8..11),
// ranked by the combinadic sum of C(position, rank+1).
function sliceOf(c) {
  let rank = 0, chosen = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) { rank += Cnk[i][chosen + 1]; chosen++; }
  }
  return rank;
}
function sliceToEp(s) {
  const ep = new Array(12);
  let rank = s;
  const chosen = new Set();
  for (let j = 3; j >= 0; j--) {
    let pos = j;
    while (Cnk[pos + 1][j + 1] <= rank) pos++;
    rank -= Cnk[pos][j + 1];
    chosen.add(pos);
  }
  let sliceEdge = 8, other = 0;
  for (let i = 0; i < 12; i++) ep[i] = chosen.has(i) ? sliceEdge++ : other++;
  return ep;
}
// Corner permutation as a Lehmer-code rank over 8 (0..40319).
function permRank8(p) {
  let rank = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACT[7 - i];
  }
  return rank;
}
function permUnrank8(rank) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  const p = new Array(8);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const idx = (rank / f) | 0;
    rank %= f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}
// Edge permutation of the 8 non-slice edges (positions 0..7 in H) and of the
// 4 slice edges (positions 8..11 in H), each as a Lehmer-code rank.
function ep8Of(c) { return permRank8(c.ep.slice(0, 8)); }
function spOf(c) { return permRank4(c.ep.slice(8, 12).map((v) => v - 8)); }
function permRank4(p) {
  let rank = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACT[3 - i];
  }
  return rank;
}
function permUnrank4(rank) {
  const avail = [0, 1, 2, 3];
  const p = new Array(4);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const idx = (rank / f) | 0;
    rank %= f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}

// ---- Move tables over coordinates (built once, by decode -> apply -> encode) ----
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const OPPOSITE_FACE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP8_MOVE, SP_MOVE;
let PRUN_FS, PRUN_TS, DPRUN_CP, DPRUN_E;

function buildMoveTables() {
  TWIST_MOVE = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const c = makeCube(null, twistToCo(t), null, null);
    for (let m = 0; m < 18; m++) TWIST_MOVE[t * 18 + m] = twistOf(applyMove(c, m));
  }
  FLIP_MOVE = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const c = makeCube(null, null, null, flipToEo(f));
    for (let m = 0; m < 18; m++) FLIP_MOVE[f * 18 + m] = flipOf(applyMove(c, m));
  }
  SLICE_MOVE = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const c = makeCube(null, null, sliceToEp(s), null);
    for (let m = 0; m < 18; m++) SLICE_MOVE[s * 18 + m] = sliceOf(applyMove(c, m));
  }
  CP_MOVE = new Uint16Array(40320 * 10);
  EP8_MOVE = new Uint16Array(40320 * 10);
  SP_MOVE = new Uint8Array(24 * 10);
  for (let cp = 0; cp < 40320; cp++) {
    const c = makeCube(permUnrank8(cp), null, null, null);
    for (let k = 0; k < 10; k++) CP_MOVE[cp * 10 + k] = permRank8(applyMove(c, PHASE2_MOVES[k]).cp);
  }
  for (let e = 0; e < 40320; e++) {
    const perm = permUnrank8(e);
    const c = makeCube(null, null, perm.concat([8, 9, 10, 11]), null);
    for (let k = 0; k < 10; k++) EP8_MOVE[e * 10 + k] = ep8Of(applyMove(c, PHASE2_MOVES[k]));
  }
  for (let s = 0; s < 24; s++) {
    const perm = permUnrank4(s).map((v) => v + 8);
    const c = makeCube(null, null, [0, 1, 2, 3, 4, 5, 6, 7].concat(perm), null);
    for (let k = 0; k < 10; k++) SP_MOVE[s * 10 + k] = spOf(applyMove(c, PHASE2_MOVES[k]));
  }
}

// Breadth-first distances from `start` over a pair of coordinates, indexed
// [a * sizeB + b]. Any state the BFS never reaches keeps 255; the search
// treats 255 as 0 so the heuristic can only underestimate, never lie.
function buildPrune(sizeA, sizeB, moveA, moveB, nMoves, start) {
  const table = new Uint8Array(sizeA * sizeB).fill(255);
  table[start] = 0;
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0, b = s % sizeB;
    const d = table[s];
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (table[ns] === 255) { table[ns] = d + 1; queue[tail++] = ns; }
    }
  }
  return table;
}

function buildPruningTables() {
  // The solved slice value is 494 (slice edges in slots 8..11), not 0: the
  // combinadic ranks the combination {8,9,10,11} as 494.
  const solvedSlice = sliceOf(makeCube());
  PRUN_FS = buildPrune(2048, 495, FLIP_MOVE, SLICE_MOVE, 18, solvedSlice);
  PRUN_TS = buildPrune(2187, 495, TWIST_MOVE, SLICE_MOVE, 18, solvedSlice);
  DPRUN_CP = buildPrune(40320, 1, CP_MOVE, new Uint8Array(10).fill(0), 10, 0);
  DPRUN_E = buildPrune(40320, 24, EP8_MOVE, SP_MOVE, 10, 0);
}

// ---- Two-phase IDA* search (node-budgeted, never clock-budgeted) ----
let nodes = 0;
let nodeCap = 0;
let foundPath = null;
let p1Path = [];
let p2Path = [];

// Phase 2: solve inside H from (cp, e8, sp). Returns 1 found, 0 exhausted, -1 aborted.
function dfs2(cp, e8, sp, depth, maxDepth, prevFace) {
  if (++nodes > nodeCap) return -1;
  const h = Math.max(DPRUN_CP[cp], DPRUN_E[e8 * 24 + sp]);
  if (depth + h > maxDepth) return 0;
  if (h === 0) { foundPath = p1Path.concat(p2Path); return 1; }
  if (depth === maxDepth) return 0;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPPOSITE_FACE[prevFace] && f < prevFace) continue;
    p2Path.push(m);
    const r = dfs2(CP_MOVE[cp * 10 + k], EP8_MOVE[e8 * 10 + k], SP_MOVE[sp * 10 + k], depth + 1, maxDepth, f);
    p2Path.pop();
    if (r !== 0) return r;
  }
  return 0;
}

// Phase 1: reach H from (tw, fl, sl); at every H-state try phase 2.
function dfs1(tw, fl, sl, depth, maxD1, target, prevFace, startCube) {
  if (++nodes > nodeCap) return -1;
  const h = Math.max(PRUN_FS[fl * 495 + sl], PRUN_TS[tw * 495 + sl]);
  if (depth + h > maxD1) return 0;
  if (h === 0 && depth === maxD1) {
    // Only at exactly this iteration's phase-1 depth: H-states at a smaller
    // depth were already tried by an earlier iteration with the same phase-2
    // limit (target - depth), so retrying them here would be pure repeat work.
    const mid = applyMoves(startCube, p1Path);
    const lastFace = p1Path.length > 0 ? (p1Path[p1Path.length - 1] / 3) | 0 : -1;
    const r = dfs2(permRank8(mid.cp), ep8Of(mid), spOf(mid), 0, target - depth, lastFace);
    if (r !== 0) return r;
  }
  if (depth === maxD1) return 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPPOSITE_FACE[prevFace] && f < prevFace) continue;
    p1Path.push(m);
    const r = dfs1(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, maxD1, target, f, startCube);
    p1Path.pop();
    if (r !== 0) return r;
  }
  return 0;
}

// One bounded attempt at a solution of at most `target` moves. Phase-1 depth
// is deepened one step at a time (shallow phase-1 first: short phase-1 plus
// long phase-2 beats long phase-1 plus short phase-2 for the same total, and
// deep-first search wastes the budget on long phase-1 branches whose phase-2
// limit is too small). The node budget is shared across the deepenings.
function searchTarget(startCube, target, budget) {
  nodes = 0;
  nodeCap = budget;
  foundPath = null;
  const tw0 = twistOf(startCube), fl0 = flipOf(startCube), sl0 = sliceOf(startCube);
  const h1min = Math.max(PRUN_FS[fl0 * 495 + sl0], PRUN_TS[tw0 * 495 + sl0]);
  const maxD1 = Math.min(12, target);
  for (let d1 = h1min; d1 <= maxD1; d1++) {
    p1Path = [];
    p2Path = [];
    const r = dfs1(tw0, fl0, sl0, 0, d1, target, -1, startCube);
    if (r !== 0) return r === 1 ? foundPath : null;
  }
  return null;
}

const QUICK_NODES = 3000000;
// Improvement attempts, cheapest first: a 21-move answer is usually a few
// hundred thousand nodes away, 20 costs up to ~25M, 19 is cheap when it exists
// (<=2M on the practice set) and is capped low because a failed 19 attempt
// otherwise burns tens of millions of nodes. 18 is not attempted: the gain
// over 19 is small and the search is far more expensive than 19.
const IMPROVE_STEPS = [[21, 10000000], [20, 25000000], [19, 6000000]];

// Solve one cube: first secure a <=22-move answer, then spend the remaining
// budget trying shorter targets, longest first.
function solveCube(startCube) {
  let best = searchTarget(startCube, 22, QUICK_NODES);
  if (!best) best = searchTarget(startCube, 22, 12000000);
  let bestLen = best ? best.length : Infinity;
  for (const [T, cap] of IMPROVE_STEPS) {
    if (T >= bestLen) continue;
    const r = searchTarget(startCube, T, cap);
    if (r && r.length < bestLen) { best = r; bestLen = r.length; }
  }
  return best || [];
}

// ---- Driver ----
function main() {
  buildMoveTables();
  buildPruningTables();
  // Any coordinate pair the BFS never reached keeps 255; 0 keeps the
  // heuristic admissible (it can only underestimate from there).
  for (const t of [PRUN_FS, PRUN_TS, DPRUN_CP, DPRUN_E])
    for (let i = 0; i < t.length; i++) if (t[i] === 255) t[i] = 0;
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(id + '/cube.txt names no cube');
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}
main();
