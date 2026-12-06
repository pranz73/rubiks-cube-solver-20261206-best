// Deterministic Rubik's Cube solver.
// Geometry-first cubie model: move tables are derived from 3D rotations,
// then a two-phase search (phase-1 enumeration by increasing depth with
// combined pruning tables, optimal phase-2 with a transposition cache)
// runs across three cube axes and the inverse cube. Work is budgeted in
// search nodes, never by the clock, so repeated runs agree byte for byte.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- 3D cubie geometry ----------
// Axes: x = R/L, y = U/D, z = F/B. Corner order follows Kociemba:
// URF UFL ULB UBR DFR DLF DBL DRB. Edges: UR UF UL UB DR DF DL DB FR FL BL BR.
const CPOS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EPOS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];
const FACE_DIR = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_LETTER = 'URFDLB';

function vecEq(a, b) { return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]; }
function colorOfDir(d) {
  if (d[1] === 1) return 0; if (d[0] === 1) return 1; if (d[2] === 1) return 2;
  if (d[1] === -1) return 3; if (d[0] === -1) return 4; return 5;
}
function faceletIndex(pos, dir) {
  let base, row, col;
  if (dir[1] === 1) { base = 0; row = pos[2] + 1; col = pos[0] + 1; }
  else if (dir[1] === -1) { base = 27; row = 1 - pos[2]; col = pos[0] + 1; }
  else if (dir[0] === 1) { base = 9; row = 1 - pos[1]; col = 1 - pos[2]; }
  else if (dir[0] === -1) { base = 36; row = 1 - pos[1]; col = pos[2] + 1; }
  else if (dir[2] === 1) { base = 18; row = 1 - pos[1]; col = pos[0] + 1; }
  else { base = 45; row = 1 - pos[1]; col = 1 - pos[0]; }
  return base + row * 3 + col;
}
// Ordered sticker directions of a corner position: UD direction first,
// then the other two in cyclic order around the corner diagonal.
function cornerDirs(p) {
  const [sx, sy, sz] = CPOS[p];
  const y = [0, sy, 0], x = [sx, 0, 0], z = [0, 0, sz];
  return sx * sy * sz > 0 ? [y, x, z] : [y, z, x];
}
function edgeRefDir(p) {
  const pos = EPOS[p];
  return pos[1] !== 0 ? [0, pos[1], 0] : [0, 0, pos[2]];
}
function edgeOtherDir(p) {
  const pos = EPOS[p];
  if (pos[1] !== 0) return pos[0] !== 0 ? [pos[0], 0, 0] : [0, 0, pos[2]];
  return [pos[0], 0, 0];
}
const CORNER_FACELETS = CPOS.map((pos, p) => cornerDirs(p).map((d) => faceletIndex(pos, d)));
const EDGE_FACELETS = EPOS.map((pos, p) => [faceletIndex(pos, edgeRefDir(p)), faceletIndex(pos, edgeOtherDir(p))]);
const CORNER_HOME_COLORS = CPOS.map((pos, p) => cornerDirs(p).map(colorOfDir));
const EDGE_HOME_COLORS = EPOS.map((pos, p) => [colorOfDir(edgeRefDir(p)), colorOfDir(edgeOtherDir(p))]);

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function parseFacelets(text: string): Cubie {
  const f = text.replace(/\s+/g, '');
  const col = (ch: string) => FACE_LETTER.indexOf(ch);
  const c = solvedCubie();
  for (let p = 0; p < 8; p++) {
    const cols = CORNER_FACELETS[p].map((fi) => col(f[fi]));
    for (let j = 0; j < 8; j++) {
      const home = CORNER_HOME_COLORS[j];
      if (cols.includes(home[0]) && cols.includes(home[1]) && cols.includes(home[2])) {
        c.cp[p] = j;
        c.co[p] = cols.findIndex((x) => x === 0 || x === 3);
        break;
      }
    }
  }
  for (let p = 0; p < 12; p++) {
    const cols = EDGE_FACELETS[p].map((fi) => col(f[fi]));
    for (let j = 0; j < 12; j++) {
      const home = EDGE_HOME_COLORS[j];
      if (cols.includes(home[0]) && cols.includes(home[1])) {
        c.ep[p] = j;
        c.eo[p] = cols[0] === home[0] ? 0 : 1;
        break;
      }
    }
  }
  return c;
}
function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCubie(c: Cubie): Cubie {
  const r = solvedCubie();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}

// ---------- moves derived from layer rotations ----------
// Clockwise quarter turn of each face, as a rotation of 3D vectors.
function turnVec(face: number, v: number[]): number[] {
  switch (face) {
    case 0: return [-v[2], v[1], v[0]];
    case 1: return [v[0], v[2], -v[1]];
    case 2: return [v[1], -v[0], v[2]];
    case 3: return [v[2], v[1], -v[0]];
    case 4: return [v[0], -v[2], v[1]];
    default: return [-v[1], v[0], v[2]];
  }
}
function inLayer(face: number, pos: number[]): boolean {
  if (face === 0) return pos[1] === 1;
  if (face === 1) return pos[0] === 1;
  if (face === 2) return pos[2] === 1;
  if (face === 3) return pos[1] === -1;
  if (face === 4) return pos[0] === -1;
  return pos[2] === -1;
}
const CPOS_INDEX = new Map(CPOS.map((p, i) => [p.join(','), i]));
const EPOS_INDEX = new Map(EPOS.map((p, i) => [p.join(','), i]));

type MoveDef = { srcC: number[]; dC: number[]; srcE: number[]; dE: number[] };
function quarterMove(face: number): MoveDef {
  const srcC = new Array(8), dC = new Array(8), srcE = new Array(12), dE = new Array(12);
  for (let p = 0; p < 8; p++) {
    let np = p, ud = cornerDirs(p)[0];
    if (inLayer(face, CPOS[p])) { np = CPOS_INDEX.get(turnVec(face, CPOS[p]).join(','))!; ud = turnVec(face, ud); }
    srcC[np] = p;
    dC[np] = cornerDirs(np).findIndex((d) => vecEq(d, ud));
  }
  for (let p = 0; p < 12; p++) {
    let np = p, ref = edgeRefDir(p);
    if (inLayer(face, EPOS[p])) { np = EPOS_INDEX.get(turnVec(face, EPOS[p]).join(','))!; ref = turnVec(face, ref); }
    srcE[np] = p;
    dE[np] = vecEq(ref, edgeRefDir(np)) ? 0 : 1;
  }
  return { srcC, dC, srcE, dE };
}
function composeMove(a: MoveDef, b: MoveDef): MoveDef {
  const srcC = new Array(8), dC = new Array(8), srcE = new Array(12), dE = new Array(12);
  for (let i = 0; i < 8; i++) { srcC[i] = a.srcC[b.srcC[i]]; dC[i] = (a.dC[b.srcC[i]] + b.dC[i]) % 3; }
  for (let i = 0; i < 12; i++) { srcE[i] = a.srcE[b.srcE[i]]; dE[i] = a.dE[b.srcE[i]] ^ b.dE[i]; }
  return { srcC, dC, srcE, dE };
}
// Move index: face * 3 + power, power 0 = clockwise, 1 = half, 2 = counter-clockwise.
const MOVES: MoveDef[] = [];
for (let face = 0; face < 6; face++) {
  const q = quarterMove(face);
  const half = composeMove(q, q);
  MOVES.push(q, half, composeMove(half, q));
}
function applyMove(c: Cubie, m: number): Cubie {
  const mv = MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[mv.srcC[i]]; co[i] = (c.co[mv.srcC[i]] + mv.dC[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[mv.srcE[i]]; eo[i] = c.eo[mv.srcE[i]] ^ mv.dE[i]; }
  return { cp, co, ep, eo };
}
function applyMoves(c: Cubie, moves: number[]): Cubie {
  let r = c;
  for (const m of moves) r = applyMove(r, m);
  return r;
}
function moveFace(m: number) { return (m / 3) | 0; }
function moveAxis(m: number) { const f = moveFace(m); return f === 0 || f === 3 ? 0 : f === 1 || f === 4 ? 1 : 2; }
const FACE_OF = new Int32Array(18), AXIS_OF = new Int32Array(18);
for (let m = 0; m < 18; m++) { FACE_OF[m] = moveFace(m); AXIS_OF[m] = moveAxis(m); }
function simplifyMoves(moves: number[]): number[] {
  const stack: number[] = [];
  for (const m of moves) {
    const face = moveFace(m), q = (m % 3) + 1;
    if (stack.length && moveFace(stack[stack.length - 1]) === face) {
      const top = stack.pop()!;
      const sum = ((top % 3) + 1 + q) % 4;
      if (sum !== 0) stack.push(face * 3 + (sum - 1));
    } else stack.push(m);
  }
  return stack;
}
function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], q = (m % 3) + 1;
    out.push(moveFace(m) * 3 + ((4 - q) - 1));
  }
  return out;
}

// ---------- coordinates ----------
const COMB: number[][] = Array.from({ length: 13 }, () => new Array(13).fill(0));
for (let n = 0; n < 13; n++) {
  COMB[n][0] = 1; COMB[n][n] = 1;
  for (let k = 1; k < n; k++) COMB[n][k] = COMB[n - 1][k - 1] + COMB[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function rankPerm(perm: number[]): number {
  let rank = 0;
  for (let i = 0; i < perm.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < perm.length; j++) if (perm[j] < perm[i]) smaller++;
    rank += smaller * FACT[perm.length - 1 - i];
  }
  return rank;
}
function unrankPerm(rank: number, n: number): number[] {
  const avail = Array.from({ length: n }, (_, i) => i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(rank / f);
    rank -= idx * f;
    perm[i] = avail.splice(idx, 1)[0];
  }
  return perm;
}
function twistCoord(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
}
function flipCoord(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}
function sliceCoord(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return COMB[pos[0]][1] + COMB[pos[1]][2] + COMB[pos[2]][3] + COMB[pos[3]][4];
}
const SLICE_SOLVED = 494;
function unrankSlice(rank: number): number[] {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (COMB[p + 1][k] <= r) p++;
    pos[k - 1] = p;
    r -= COMB[p][k];
  }
  return pos;
}

// Move tables over coordinates, flat [coord * 18 + move]. Uint16 keeps
// the hot tables small enough to stay cache-resident during search.
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cornerMove = new Uint16Array(40320 * 18);
const udEdgeMove = new Uint16Array(40320 * 18);
const slicePermMove = new Uint16Array(24 * 18);
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildMoveTables() {
  for (let t = 0; t < 2187; t++) {
    const d = new Array(8).fill(0);
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { d[i] = x % 3; sum += d[i]; x = Math.floor(x / 3); }
    d[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let v = 0;
      for (let i = 0; i < 7; i++) v = v * 3 + ((d[mv.srcC[i]] + mv.dC[i]) % 3);
      twistMove[t * 18 + m] = v;
    }
  }
  for (let f = 0; f < 2048; f++) {
    const b = new Array(12).fill(0);
    let parity = 0;
    for (let i = 0; i < 11; i++) { b[i] = (f >> (10 - i)) & 1; parity ^= b[i]; }
    b[11] = parity;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let v = 0;
      for (let i = 0; i < 11; i++) v = v * 2 + (b[mv.srcE[i]] ^ mv.dE[i]);
      flipMove[f * 18 + m] = v;
    }
  }
  for (let s = 0; s < 495; s++) {
    const inSlice = new Array(12).fill(false);
    for (const p of unrankSlice(s)) inSlice[p] = true;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const pos: number[] = [];
      for (let i = 0; i < 12; i++) if (inSlice[mv.srcE[i]]) pos.push(i);
      sliceMove[s * 18 + m] = COMB[pos[0]][1] + COMB[pos[1]][2] + COMB[pos[2]][3] + COMB[pos[3]][4];
    }
  }
  for (let c = 0; c < 40320; c++) {
    const perm = unrankPerm(c, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = perm[mv.srcC[i]];
      cornerMove[c * 18 + m] = rankPerm(np);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const perm = unrankPerm(e, 8);
    for (const m of P2_MOVES) {
      const mv = MOVES[m];
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = perm[mv.srcE[i]];
      udEdgeMove[e * 18 + m] = rankPerm(np);
    }
  }
  for (let s = 0; s < 24; s++) {
    const perm = unrankPerm(s, 4);
    for (const m of P2_MOVES) {
      const mv = MOVES[m];
      const np = new Array(4);
      for (let i = 0; i < 4; i++) np[i] = perm[mv.srcE[i + 8] - 8];
      slicePermMove[s * 18 + m] = rankPerm(np);
    }
  }
}

// ---------- pruning tables (breadth-first distances in projected spaces) ----------
// Specialised BFS loops: queue entries carry both coordinates, so the inner
// loop is table lookups only, with no division or callback overhead.
function bfsPair(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array, targetA: number, targetB: number, moves: number[]): Uint8Array {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const qa = new Int32Array(size), qb = new Int32Array(size);
  // Pre-scaled A transitions turn the neighbour index into an addition.
  const moveAScaled = new Int32Array(sizeA * 18);
  for (let i = 0; i < moveAScaled.length; i++) moveAScaled[i] = moveA[i] * sizeB;
  let head = 0, tail = 0;
  dist[targetA * sizeB + targetB] = 0;
  qa[tail] = targetA; qb[tail] = targetB; tail++;
  if (moves === ALL_MOVES) {
    // Unrolled all-moves expansion: the corner-slice table alone has
    // twenty million states, so this loop is the startup hot path.
    while (head < tail) {
      const a = qa[head], b = qb[head]; head++;
      const d = dist[a * sizeB + b] + 1;
      const a18 = a * 18, b18 = b * 18;
      for (let m = 0; m < 18; m++) {
        const idx = moveAScaled[a18 + m] + moveB[b18 + m];
        if (dist[idx] === 255) { dist[idx] = d; qa[tail] = moveA[a18 + m]; qb[tail] = moveB[b18 + m]; tail++; }
      }
    }
    return dist;
  }
  while (head < tail) {
    const a = qa[head], b = qb[head]; head++;
    const d = dist[a * sizeB + b] + 1;
    const a18 = a * 18, b18 = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const idx = moveAScaled[a18 + m] + moveB[b18 + m];
      if (dist[idx] === 255) { dist[idx] = d; qa[tail] = moveA[a18 + m]; qb[tail] = moveB[b18 + m]; tail++; }
    }
  }
  return dist;
}
function bfsSingle(size: number, move: Uint16Array, moves: number[]): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx] + 1;
    const base = idx * 18;
    for (let i = 0; i < moves.length; i++) {
      const n = move[base + moves[i]];
      if (dist[n] === 255) { dist[n] = d; queue[tail++] = n; }
    }
  }
  return dist;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
let pruneTS: Uint8Array, pruneFS: Uint8Array, pruneTF: Uint8Array;
let pruneCS: Uint8Array, pruneES: Uint8Array;
let pruneCornerSlice18: Uint8Array, cornerPhase2Dist: Uint8Array;
function buildPruneTables() {
  pruneTS = bfsPair(2187, 495, twistMove, sliceMove, 0, SLICE_SOLVED, ALL_MOVES);
  pruneFS = bfsPair(2048, 495, flipMove, sliceMove, 0, SLICE_SOLVED, ALL_MOVES);
  pruneTF = bfsPair(2187, 2048, twistMove, flipMove, 0, 0, ALL_MOVES);
  pruneCS = bfsPair(40320, 24, cornerMove, slicePermMove, 0, 0, P2_MOVES);
  pruneES = bfsPair(40320, 24, udEdgeMove, slicePermMove, 0, 0, P2_MOVES);
  // Corner permutation together with slice positions, all 18 moves: a
  // stronger total lower bound than the corner permutation alone.
  pruneCornerSlice18 = bfsPair(40320, 495, cornerMove, sliceMove, 0, SLICE_SOLVED, ALL_MOVES);
  // Corner permutation distance under phase-2 moves only; used to rank
  // beam-search nodes by how much phase-2 work their corners still need.
  cornerPhase2Dist = bfsSingle(40320, cornerMove, P2_MOVES);
}
function phase1Bound(tw: number, fl: number, sl: number): number {
  const a = pruneTS[tw * 495 + sl];
  const b = pruneFS[fl * 495 + sl];
  const c = pruneTF[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function phase2Bound(corner: number, edge: number, slice: number): number {
  const a = pruneCS[corner * 24 + slice];
  const b = pruneES[edge * 24 + slice];
  return a > b ? a : b;
}
// Corner pattern database, built to depth 7: the exact corner distance
// (permutation + orientation) for states within 7 moves of solved, and
// the admissible bound 8 beyond that. The corner distance is a total
// lower bound that the phase-1 tables alone do not capture.
let cornerPDB: Uint8Array;
function buildCornerPDB() {
  cornerPDB = new Uint8Array(40320 * 2187).fill(255);
  cornerPDB[0] = 0;
  let frontier: number[] = [0];
  for (let d = 0; d < 7; d++) {
    const next: number[] = [];
    for (const idx of frontier) {
      const cp = (idx / 2187) | 0, tw = idx - cp * 2187;
      const cp18 = cp * 18, tw18 = tw * 18;
      for (let m = 0; m < 18; m++) {
        const nidx = cornerMove[cp18 + m] * 2187 + twistMove[tw18 + m];
        if (cornerPDB[nidx] === 255) { cornerPDB[nidx] = d + 1; next.push(nidx); }
      }
    }
    frontier = next;
  }
  for (let i = 0; i < cornerPDB.length; i++) if (cornerPDB[i] === 255) cornerPDB[i] = 8;
}
// Packed phase-1 transitions: one lookup yields the next coordinates
// and the projected distance for the (twist, slice) and (flip, slice)
// pairs, so pruned children never cost a recursive call.
let tsPack: Int32Array, fsPack: Int32Array;
function buildPackedTables() {
  tsPack = new Int32Array(2187 * 495 * 18);
  for (let tw = 0; tw < 2187; tw++) {
    for (let sl = 0; sl < 495; sl++) {
      const base = (tw * 495 + sl) * 18;
      for (let m = 0; m < 18; m++) {
        const ntw = twistMove[tw * 18 + m], nsl = sliceMove[sl * 18 + m];
        tsPack[base + m] = (pruneTS[ntw * 495 + nsl] << 21) | (ntw << 9) | nsl;
      }
    }
  }
  fsPack = new Int32Array(2048 * 495 * 18);
  for (let fl = 0; fl < 2048; fl++) {
    for (let sl = 0; sl < 495; sl++) {
      const base = (fl * 495 + sl) * 18;
      for (let m = 0; m < 18; m++) {
        const nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m];
        fsPack[base + m] = (pruneFS[nfl * 495 + nsl] << 21) | (nfl << 9) | nsl;
      }
    }
  }
}
const ALLOWED_MOVES: number[][] = [];
for (let pf = -1; pf < 6; pf++) {
  const list: number[] = [];
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF[m], axis = AXIS_OF[m];
    if (pf >= 0 && face === pf) continue;
    if (pf >= 0 && axis === AXIS_OF[pf * 3] && face < pf) continue;
    list.push(m);
  }
  ALLOWED_MOVES.push(list);
}

// ---------- search ----------
type Work = { left: number };
const p2Exact = new Map<number, number[]>();
const p2LowerBound = new Map<number, number>();
const p2TT = new Map<number, number>();
// Meet-in-the-middle table for phase 2: every state within 7 phase-2
// moves of solved, in a typed-array hash table. A phase-2 search then
// only has to reach this frontier instead of the solved state itself.
const MEET_SIZE = 1 << 22;
const meetKey = new Float64Array(MEET_SIZE);
const meetVal = new Int32Array(MEET_SIZE);
const meetUsed = new Uint8Array(MEET_SIZE);
function meetHash(c: number, e: number, s: number): number {
  let h = Math.imul(c, 97003) ^ Math.imul(e, 389) ^ Math.imul(s, 31);
  h = Math.imul(h ^ (h >>> 13), 2654435761);
  return (h >>> 0) & (MEET_SIZE - 1);
}
function meetLookup(c: number, e: number, s: number): number {
  const k = (c * 40320 + e) * 24 + s;
  let idx = meetHash(c, e, s);
  while (meetUsed[idx]) {
    if (meetKey[idx] === k) return meetVal[idx];
    idx = (idx + 1) & (MEET_SIZE - 1);
  }
  return -1;
}
function buildPhase2Meet() {
  const cap = 4000000;
  const qc = new Int32Array(cap), qe = new Int32Array(cap), qs = new Int32Array(cap);
  const qv = new Int32Array(cap), qd = new Uint8Array(cap), qpf = new Int8Array(cap);
  let head = 0, tail = 0;
  const insert = (c: number, e: number, s: number, val: number): boolean => {
    const k = (c * 40320 + e) * 24 + s;
    let idx = meetHash(c, e, s);
    while (meetUsed[idx]) {
      if (meetKey[idx] === k) return false;
      idx = (idx + 1) & (MEET_SIZE - 1);
    }
    meetUsed[idx] = 1; meetKey[idx] = k; meetVal[idx] = val;
    return true;
  };
  insert(0, 0, 0, 0);
  qc[tail] = 0; qe[tail] = 0; qs[tail] = 0; qv[tail] = 0; qd[tail] = 0; qpf[tail] = -1; tail++;
  while (head < tail) {
    const c = qc[head], e = qe[head], s = qs[head], v = qv[head], d = qd[head], pf = qpf[head]; head++;
    if (d >= 7) continue;
    for (let i = 0; i < P2_MOVES.length; i++) {
      const m = P2_MOVES[i];
      const face = FACE_OF[m], axis = AXIS_OF[m];
      if (face === pf) continue;
      if (pf >= 0 && axis === AXIS_OF[pf * 3] && face < pf) continue;
      const nc = cornerMove[c * 18 + m], ne = udEdgeMove[e * 18 + m], ns = slicePermMove[s * 18 + m];
      const nv = ((d + 1) << 28) | ((v & 0xfffffff) | (i << (d * 4)));
      if (insert(nc, ne, ns, nv) && tail < cap) {
        qc[tail] = nc; qe[tail] = ne; qs[tail] = ns; qv[tail] = nv; qd[tail] = d + 1; qpf[tail] = face; tail++;
      }
    }
  }
}

// Find an optimal phase-2 solution of length at most `limit` by
// iterative deepening from the pruning bound: the first solution
// found at the smallest bound is optimal for the state, which keeps
// combined totals as short as the leaf allows. Exact solutions and
// proven lower bounds are cached across calls.
function phase2Find(corner: number, edge: number, slice: number, limit: number, spend: (n: number) => boolean): number[] | null {
  if (limit > 24) limit = 24;
  const key = (corner * 40320 + edge) * 24 + slice;
  const cached = p2Exact.get(key);
  if (cached && cached.length <= limit) return cached.slice();
  let lb = phase2Bound(corner, edge, slice);
  const known = p2LowerBound.get(key);
  if (known !== undefined && known > lb) lb = known;
  if (lb > limit) { p2LowerBound.set(key, lb); return null; }
  const path: number[] = [];
  let aborted = false;
  const tt = p2TT;
  tt.clear();
  const candM = new Int32Array(24 * 10), candC = new Int32Array(24 * 10);
  const candE = new Int32Array(24 * 10), candS = new Int32Array(24 * 10), candH = new Int32Array(24 * 10);
  const dfs2 = (c: number, e: number, s: number, rem: number, prevFace: number, prevAxis: number, depth: number): boolean => {
    const meet = meetLookup(c, e, s);
    if (meet >= 0 && (meet >>> 28) <= rem) {
      const len = meet >>> 28;
      for (let i = len - 1; i >= 0; i--) {
        const m = P2_MOVES[(meet >> (i * 4)) & 15];
        path.push(FACE_OF[m] * 3 + ((4 - ((m % 3) + 1)) - 1));
      }
      return true;
    }
    if (rem === 0) return false;
    const cs = pruneCS[c * 24 + s], es = pruneES[e * 24 + s];
    if ((cs > es ? cs : es) > rem) return false;
    if (!spend(1)) { aborted = true; return false; }
    const k = (c * 40320 + e) * 24 + s;
    const seen = tt.get(k);
    if (seen !== undefined && seen >= rem) return false;
    tt.set(k, rem);
    const row = depth * 10;
    let n = 0;
    for (let i = 0; i < P2_MOVES.length; i++) {
      const m = P2_MOVES[i];
      const face = moveFace(m), axis = moveAxis(m);
      if (face === prevFace) continue;
      if (axis === prevAxis && face < prevFace) continue;
      const nc = cornerMove[c * 18 + m], ne = udEdgeMove[e * 18 + m], ns = slicePermMove[s * 18 + m];
      const a = pruneCS[nc * 24 + ns], b = pruneES[ne * 24 + ns];
      const h = a > b ? a : b;
      if (h > rem - 1) continue;
      let j = n++;
      while (j > 0 && candH[row + j - 1] > h) {
        candH[row + j] = candH[row + j - 1]; candM[row + j] = candM[row + j - 1];
        candC[row + j] = candC[row + j - 1]; candE[row + j] = candE[row + j - 1]; candS[row + j] = candS[row + j - 1];
        j--;
      }
      candH[row + j] = h; candM[row + j] = m; candC[row + j] = nc; candE[row + j] = ne; candS[row + j] = ns;
    }
    for (let i = 0; i < n; i++) {
      const m = candM[row + i];
      path.push(m);
      if (dfs2(candC[row + i], candE[row + i], candS[row + i], rem - 1, moveFace(m), moveAxis(m), depth + 1)) return true;
      path.pop();
      if (aborted) return false;
    }
    return false;
  };
  for (let bound = lb; bound <= limit; bound++) {
    tt.clear();
    path.length = 0;
    if (dfs2(corner, edge, slice, bound, -1, -1, 0)) {
      const sol = path.slice();
      const prev = p2Exact.get(key);
      if (!prev || sol.length < prev.length) p2Exact.set(key, sol);
      return sol.slice();
    }
    if (aborted) return null;
    p2LowerBound.set(key, bound + 1);
  }
  return null;
}

type FrameResult = { len: number; moves: number[] | null };
// Phase-1 enumeration by increasing depth: every G1 leaf at the current
// depth is collected, ordered by its phase-2 lower bound, and finished
// with an optimal phase-2 search. Pruning combines the phase-1 tables
// with the corner-permutation distance; leaves are deduplicated by their
// full phase-2 state plus the phase-1 last move (which decides how much
// the phase junction can merge).
function solveFrame(cubie: Cubie, work: Work, allowance: number, initBest: number, d1Cap = 100): FrameResult {
  let used = 0;
  const spend = (n: number) => { used += n; work.left -= n; return used <= allowance && work.left >= 0; };
  let best = initBest;
  let bestMoves: number[] | null = null;
  if (isSolved(cubie)) return { len: 0, moves: [] };
  const tw0 = twistCoord(cubie.co), fl0 = flipCoord(cubie.eo), sl0 = sliceCoord(cubie.ep);
  const cp0 = rankPerm(cubie.cp);
  const lb1 = phase1Bound(tw0, fl0, sl0);
  const lbTotal = Math.max(lb1, pruneCornerSlice18[cp0 * 495 + sl0], cornerPDB[cp0 * 2187 + tw0]);
  if (best <= lbTotal) return { len: best, moves: null };
  const path: number[] = [];
  // Scratch cubie replayed from the path at a G1 leaf to read off the
  // phase-2 coordinates; leaves are rare next to search nodes, so the
  // replay cost stays negligible and the hot loop stays lean.
  const rcp = new Array(8), rco = new Array(8), rep = new Array(12), reo = new Array(12);
  const tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  const reconstruct = () => {
    for (let i = 0; i < 8; i++) { rcp[i] = cubie.cp[i]; rco[i] = cubie.co[i]; }
    for (let i = 0; i < 12; i++) { rep[i] = cubie.ep[i]; reo[i] = cubie.eo[i]; }
    for (const m of path) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) { tcp[i] = rcp[mv.srcC[i]]; tco[i] = (rco[mv.srcC[i]] + mv.dC[i]) % 3; }
      for (let i = 0; i < 12; i++) { tep[i] = rep[mv.srcE[i]]; teo[i] = reo[mv.srcE[i]] ^ mv.dE[i]; }
      for (let i = 0; i < 8; i++) { rcp[i] = tcp[i]; rco[i] = tco[i]; }
      for (let i = 0; i < 12; i++) { rep[i] = tep[i]; reo[i] = teo[i]; }
    }
  };
  type Leaf = { corner: number; edge: number; slice: number; lb2: number; depth: number; path: number[] };
  let leaves: Leaf[] = [];
  const leafSeen = new Map<number, number>();
  let curD1 = 0;
  const rankRange = (arr: number[], start: number, len: number, offset: number): number => {
    let rank = 0;
    for (let i = 0; i < len; i++) {
      let smaller = 0;
      const v = arr[start + i] - offset;
      for (let j = i + 1; j < len; j++) if (arr[start + j] - offset < v) smaller++;
      rank += smaller * FACT[len - 1 - i];
    }
    return rank;
  };
  const tryLeaf = (leaf: Leaf, cap: number, useSpins = false): void => {
    if (leaf.depth + leaf.lb2 - 1 >= best) return;
    let capLeft = cap;
    const cappedSpend = (n: number) => {
      if (capLeft < n) return false;
      capLeft -= n;
      return spend(n);
    };
    const sol2 = phase2Find(leaf.corner, leaf.edge, leaf.slice, best - leaf.depth, cappedSpend);
    let landedOnBest = false;
    if (sol2) {
      const combined = simplifyMoves(leaf.path.concat(sol2));
      if (combined.length < best && isSolved(applyMoves(cubie, combined))) {
        best = combined.length;
        bestMoves = combined;
        return;
      }
      landedOnBest = combined.length === best;
    }
    // Junction-merge spins: when the plain finish lands exactly on
    // the incumbent, a UD-axis spin of the leaf can change the phase-2
    // first move so the junction merges and saves the extra move.
    // Spins run only in the deep pass, with small caps.
    if (!useSpins || !landedOnBest) return;
    const leafCubie = applyMoves(cubie, leaf.path);
    for (let spin = 1; spin < 4; spin++) {
      if (leaf.depth + leaf.lb2 - 1 >= best) return;
      let spinCapLeft = 20000;
      const spinSpend = (n: number) => {
        if (spinCapLeft < n) return false;
        spinCapLeft -= n;
        return spend(n);
      };
      const sc = spinCubieY(leafCubie, spin);
      const corner = rankPerm(sc.cp);
      const edge = rankRange(sc.ep, 0, 8, 0);
      const slice = rankRange(sc.ep, 8, 4, 8);
      const spun = phase2Find(corner, edge, slice, best - leaf.depth, spinSpend);
      if (!spun) continue;
      const combined = simplifyMoves(leaf.path.concat(spun.map((m) => mapMoveBackY(m, spin))));
      if (combined.length < best && isSolved(applyMoves(cubie, combined))) {
        best = combined.length;
        bestMoves = combined;
        return;
      }
    }
  };
  const evaluateLeaves = () => {
    leaves.sort((a, b) => (a.depth + a.lb2) - (b.depth + b.lb2));
    for (const leaf of leaves) {
      if (used > allowance || work.left < 0) break;
      tryLeaf(leaf, 400000, true);
    }
    leaves = [];
  };
  const TS = pruneTS, FS = pruneFS, TF = pruneTF, PCS = pruneCornerSlice18, CPDB = cornerPDB;
  const candM = new Int32Array(28 * 18), candTw = new Int32Array(28 * 18);
  const candFl = new Int32Array(28 * 18), candSl = new Int32Array(28 * 18);
  const candCp = new Int32Array(28 * 18), candH = new Int32Array(28 * 18), candH1 = new Int32Array(28 * 18);
  const dfs1 = (tw: number, fl: number, sl: number, cp: number, h1: number, depth: number, prevFace: number): void => {
    const rem = curD1 - depth;
    if (h1 > rem) return;
    used++; work.left--;
    if (used > allowance || work.left < 0) return;
    const hc = PCS[cp * 495 + sl];
    const hp = CPDB[cp * 2187 + tw];
    const bound = h1 > hc ? (h1 > hp ? h1 : hp) : (hc > hp ? hc : hp);
    if (depth + bound >= best) return;
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      reconstruct();
      const corner = cp;
      const edge = rankRange(rep, 0, 8, 0);
      const slice = rankRange(rep, 8, 4, 8);
      const key = ((corner * 40320 + edge) * 24 + slice) * 19 + (path.length ? path[path.length - 1] + 1 : 0);
      const seenDepth = leafSeen.get(key);
      if (seenDepth === undefined || seenDepth > depth) {
        leafSeen.set(key, depth);
        const lb2 = phase2Bound(corner, edge, slice);
        if (depth + lb2 - 1 < best) {
          const leaf: Leaf = { corner, edge, slice, lb2, depth, path: path.slice() };
          leaves.push(leaf);
          // Streaming evaluation: a promising leaf gets an immediate
          // bounded phase-2 attempt, so a shorter incumbent prunes the
          // rest of this enumeration instead of arriving after it.
          const slack = best - depth - lb2;
          tryLeaf(leaf, slack >= 3 ? 60000 : 15000);
          if (leaves.length >= 80000) evaluateLeaves();
        }
      }
      // Near the depth limit, also expand G1 nodes: near-optimal
      // solutions sometimes leave G1 for a move or two and come back,
      // which a strict first-entry split would miss.
      if (depth < curD1 - 2) return;
    }
    if (rem === 0) return;
    const tsBase = (tw * 495 + sl) * 18, fsBase = (fl * 495 + sl) * 18, cp18 = cp * 18;
    const allowed = ALLOWED_MOVES[prevFace + 1];
    // Candidates are ordered by their combined bound, so the
    // enumeration dives toward leaves that can beat the incumbent
    // before spending its allowance on weaker branches.
    const row = depth * 18;
    let n = 0;
    for (let i = 0; i < allowed.length; i++) {
      const m = allowed[i];
      const p1 = tsPack[tsBase + m];
      const a = p1 >> 21;
      if (a > rem - 1) continue;
      const p2 = fsPack[fsBase + m];
      const b = p2 >> 21;
      if (b > rem - 1) continue;
      const m1 = a > b ? a : b;
      if (depth + 1 + m1 >= best) continue;
      const ntw = (p1 >> 9) & 4095, nfl = (p2 >> 9) & 2047, nsl = p1 & 511;
      const c = TF[ntw * 2048 + nfl];
      const nh1 = m1 > c ? m1 : c;
      if (nh1 > rem - 1) continue;
      if (depth + 1 + nh1 >= best) continue;
      const ncp = cornerMove[cp18 + m];
      const nhc = PCS[ncp * 495 + nsl];
      const nh = nh1 > nhc ? nh1 : nhc;
      if (depth + 1 + nh >= best) continue;
      let j = n++;
      while (j > 0 && candH[row + j - 1] > nh) {
        candH[row + j] = candH[row + j - 1]; candM[row + j] = candM[row + j - 1];
        candTw[row + j] = candTw[row + j - 1]; candFl[row + j] = candFl[row + j - 1];
        candSl[row + j] = candSl[row + j - 1]; candCp[row + j] = candCp[row + j - 1]; candH1[row + j] = candH1[row + j - 1];
        j--;
      }
      candH[row + j] = nh; candM[row + j] = m; candTw[row + j] = ntw;
      candFl[row + j] = nfl; candSl[row + j] = nsl; candCp[row + j] = ncp; candH1[row + j] = nh1;
    }
    for (let i = 0; i < n; i++) {
      const m = candM[row + i];
      path.push(m);
      dfs1(candTw[row + i], candFl[row + i], candSl[row + i], candCp[row + i], candH1[row + i], depth + 1, FACE_OF[m]);
      path.pop();
      if (used > allowance || work.left < 0) return;
    }
  };
  // Beam search over phase-1 prefixes. Nodes carry their edge
  // permutation and are ranked by an estimate of the finished total:
  // depth plus the larger of the admissible bound and the phase-2
  // estimate of the permutation state. The beam finds strong G1
  // leaves far earlier than exhaustive enumeration order does; the
  // enumeration below then works against the shorter incumbent.
  if (d1Cap > 10 && best !== Infinity && allowance >= 1000000) {
    type BNode = { tw: number; fl: number; sl: number; cp: number; ep: number[]; prevFace: number; parent: BNode | null; move: number; pri: number };
    const beamWork = Math.floor(allowance * 0.2);
    let beamUsed = 0;
    let level: BNode[] = [{ tw: tw0, fl: fl0, sl: sl0, cp: cp0, ep: cubie.ep.slice(), prevFace: -1, parent: null, move: -1, pri: 0 }];
    const beamPath = (node: BNode): number[] => {
      const rev: number[] = [];
      for (let n: BNode | null = node; n && n.move >= 0; n = n.parent) rev.push(n.move);
      return rev.reverse();
    };
    const seqRank = (seq: number[]): number => {
      let rank = 0;
      for (let i = 0; i < seq.length; i++) {
        let smaller = 0;
        for (let j = i + 1; j < seq.length; j++) if (seq[j] < seq[i]) smaller++;
        rank += smaller * FACT[seq.length - 1 - i];
      }
      return rank;
    };
    for (let depth = 0; depth <= 16 && level.length > 0; depth++) {
      const candidates: BNode[] = [];
      const seenBeam = new Map<number, number[]>();
      for (const node of level) {
        if (node.tw === 0 && node.fl === 0 && node.sl === SLICE_SOLVED && depth > 0) {
          const corner = node.cp;
          const edge = rankRange(node.ep, 0, 8, 0);
          const slice = rankRange(node.ep, 8, 4, 8);
          const lb2 = phase2Bound(corner, edge, slice);
          if (depth + lb2 - 1 < best) {
            const leaf: Leaf = { corner, edge, slice, lb2, depth, path: beamPath(node) };
            leaves.push(leaf);
            const slack = best - depth - lb2;
            tryLeaf(leaf, slack >= 3 ? 60000 : 15000);
          }
        }
        if (depth === 16) continue;
        const tw18 = node.tw * 18, fl18 = node.fl * 18, sl18 = node.sl * 18, cp18 = node.cp * 18;
        const allowed = ALLOWED_MOVES[node.prevFace + 1];
        for (let i = 0; i < allowed.length; i++) {
          const m = allowed[i];
          const ntw = twistMove[tw18 + m], nsl = sliceMove[sl18 + m];
          const a = TS[ntw * 495 + nsl];
          const nfl = flipMove[fl18 + m];
          const b = FS[nfl * 495 + nsl];
          const c = TF[ntw * 2048 + nfl];
          const nh1 = a > b ? (a > c ? a : c) : (b > c ? b : c);
          if (depth + 1 + nh1 > 16) continue;
          const ncp = cornerMove[cp18 + m];
          const nhc = PCS[ncp * 495 + nsl];
          const nhp = CPDB[ncp * 2187 + ntw];
          const bound = nh1 > nhc ? (nh1 > nhp ? nh1 : nhp) : (nhc > nhp ? nhc : nhp);
          if (depth + 1 + bound >= best) continue;
          if (!spend(1)) break;
          beamUsed++;
          const src = MOVES[m].srcE;
          const nep = new Array(12);
          for (let k = 0; k < 12; k++) nep[k] = node.ep[src[k]];
          const udSeq: number[] = [], slSeq: number[] = [];
          for (let k = 0; k < 12; k++) (nep[k] < 8 ? udSeq : slSeq).push(nep[k]);
          const sp2 = seqRank(slSeq);
          const est = Math.max(pruneCS[ncp * 24 + sp2], pruneES[seqRank(udSeq) * 24 + sp2]);
          const pri = depth + 1 + Math.max(bound, est - 1);
          const key = ((ntw * 2048 + nfl) * 495 + nsl) * 40320 + ncp;
          let epPacked = 0;
          for (let k = 11; k >= 0; k--) epPacked = epPacked * 12 + nep[k];
          const kept = seenBeam.get(key);
          if (kept) {
            if (kept.includes(epPacked) || kept.length >= 4) continue;
            kept.push(epPacked);
          } else seenBeam.set(key, [epPacked]);
          candidates.push({ tw: ntw, fl: nfl, sl: nsl, cp: ncp, ep: nep, prevFace: FACE_OF[m], parent: node, move: m, pri });
        }
        if (beamUsed > beamWork || used > allowance || work.left < 0) break;
      }
      if (beamUsed > beamWork || used > allowance || work.left < 0) break;
      candidates.sort((x, y) => x.pri - y.pri);
      level = candidates.slice(0, 4000);
    }
    evaluateLeaves();
  }
  for (let d1 = lb1; d1 <= best && d1 <= lb1 + d1Cap && used <= allowance && work.left > 0; d1++) {
    curD1 = d1;
    leaves = [];
    dfs1(tw0, fl0, sl0, cp0, lb1, 0, -1);
    evaluateLeaves();
    if (best <= lbTotal) break;
  }
  return { len: best, moves: bestMoves };
}

// ---------- whole-cube rotations (axis variants) ----------
function rotVec(kind: number, v: number[]): number[] {
  if (kind === 1) return [v[0], -v[2], v[1]];
  if (kind === 2) return [v[1], -v[0], v[2]];
  return [v[0], v[1], v[2]];
}
function rotVecInv(kind: number, v: number[]): number[] {
  if (kind === 1) return [v[0], v[2], -v[1]];
  if (kind === 2) return [-v[1], v[0], v[2]];
  return [v[0], v[1], v[2]];
}
function transformCubie(c: Cubie, kind: number): Cubie {
  if (kind === 0) return c;
  const r = solvedCubie();
  for (let p = 0; p < 8; p++) {
    const np = CPOS_INDEX.get(rotVec(kind, CPOS[p]).join(','))!;
    r.cp[np] = c.cp[p];
    const ud = rotVec(kind, cornerDirs(p)[c.co[p]]);
    r.co[np] = cornerDirs(np).findIndex((d) => vecEq(d, ud));
  }
  for (let p = 0; p < 12; p++) {
    const np = EPOS_INDEX.get(rotVec(kind, EPOS[p]).join(','))!;
    r.ep[np] = c.ep[p];
    const ref = rotVec(kind, c.eo[p] === 0 ? edgeRefDir(p) : edgeOtherDir(p));
    r.eo[np] = vecEq(ref, edgeRefDir(np)) ? 0 : 1;
  }
  return r;
}
function mapMoveBack(m: number, kind: number): number {
  if (kind === 0) return m;
  const dir = rotVecInv(kind, FACE_DIR[moveFace(m)]);
  const face = FACE_DIR.findIndex((d) => vecEq(d, dir));
  return face * 3 + (m % 3);
}
// UD-axis spins: quarter turns about the y axis, used to reframe G1
// leaves before their phase-2 search.
function rotY(v: number[]): number[] { return [v[2], v[1], -v[0]]; }
function spinCubieY(c: Cubie, spin: number): Cubie {
  let r = c;
  for (let s = 0; s < spin; s++) {
    const nr = solvedCubie();
    for (let p = 0; p < 8; p++) {
      const np = CPOS_INDEX.get(rotY(CPOS[p]).join(','))!;
      nr.cp[np] = r.cp[p];
      const ud = rotY(cornerDirs(p)[r.co[p]]);
      nr.co[np] = cornerDirs(np).findIndex((d) => vecEq(d, ud));
    }
    for (let p = 0; p < 12; p++) {
      const np = EPOS_INDEX.get(rotY(EPOS[p]).join(','))!;
      nr.ep[np] = r.ep[p];
      const ref = rotY(r.eo[p] === 0 ? edgeRefDir(p) : edgeOtherDir(p));
      nr.eo[np] = vecEq(ref, edgeRefDir(np)) ? 0 : 1;
    }
    r = nr;
  }
  return r;
}
function mapMoveBackY(m: number, spin: number): number {
  let dir = FACE_DIR[moveFace(m)];
  for (let s = 0; s < spin; s++) dir = rotY(rotY(rotY(dir)));
  const face = FACE_DIR.findIndex((d) => vecEq(d, dir));
  return face * 3 + (m % 3);
}

// ---------- per-cube solving ----------
type Variant = { kind: number; inv: boolean; cubie: Cubie; firstLen: number; spent: number };
type CubeState = {
  cubie: Cubie; lb: number; best: number; moves: number[] | null; variants: Variant[];
};
function convertMoves(frameMoves: number[], v: Variant): number[] {
  let moves = v.inv ? invertMoves(frameMoves) : frameMoves.slice();
  moves = moves.map((m) => mapMoveBack(m, v.kind));
  return simplifyMoves(moves);
}
function initialSolve(cubie: Cubie, work: Work, allowance: number): CubeState {
  const tw0 = twistCoord(cubie.co), fl0 = flipCoord(cubie.eo), sl0 = sliceCoord(cubie.ep);
  const lb = Math.max(phase1Bound(tw0, fl0, sl0), pruneCornerSlice18[rankPerm(cubie.cp) * 495 + sl0]);
  const variants: Variant[] = [];
  for (let kind = 0; kind < 3; kind++) {
    const tc = transformCubie(cubie, kind);
    variants.push({ kind, inv: false, cubie: tc, firstLen: Infinity, spent: 0 });
    variants.push({ kind, inv: true, cubie: invertCubie(tc), firstLen: Infinity, spent: 0 });
  }
  const state: CubeState = { cubie, lb, best: Infinity, moves: null, variants };
  if (isSolved(cubie)) { state.best = 0; state.moves = []; return state; }
  const perVariant = Math.max(400000, Math.floor(allowance / 6));
  for (const v of variants) {
    if (work.left <= 0 || state.best <= 21) break;
    const res = solveFrame(v.cubie, work, perVariant, state.best, 3);
    if (res.moves) {
      const moves = convertMoves(res.moves, v);
      if (moves.length < state.best && isSolved(applyMoves(cubie, moves))) {
        state.best = moves.length;
        state.moves = moves;
      }
      v.firstLen = moves.length;
    }
  }
  return state;
}
// IDA* search for a sequence of at most `maxLen` moves solving `x`,
// used to re-optimise windows of an incumbent solution. The heuristic
// combines the phase-1 tables, the corner-slice table and the corner
// pattern database; a transposition table keeps repeated states from
// being re-expanded within one bound iteration.
function windowSolve(x: Cubie, maxLen: number, work: Work, allowance: number): number[] | null {
  let used = 0;
  const spend = (n: number) => { used += n; work.left -= n; return used <= allowance && work.left >= 0; };
  const tw0 = twistCoord(x.co), fl0 = flipCoord(x.eo), sl0 = sliceCoord(x.ep), cp0 = rankPerm(x.cp);
  const ep = x.ep.slice();
  const tep = new Array(12);
  const applyEp = (m: number) => {
    const src = MOVES[m].srcE;
    for (let i = 0; i < 12; i++) tep[i] = ep[src[i]];
    for (let i = 0; i < 12; i++) ep[i] = tep[i];
  };
  const undoEp = (m: number) => applyEp(moveFace(m) * 3 + ((4 - ((m % 3) + 1)) - 1));
  const heuristic = (tw: number, fl: number, sl: number, cp: number): number => {
    let h = phase1Bound(tw, fl, sl);
    const a = pruneCornerSlice18[cp * 495 + sl];
    if (a > h) h = a;
    const b = cornerPDB[cp * 2187 + tw];
    if (b > h) h = b;
    return h;
  };
  const path: number[] = [];
  let found: number[] | null = null;
  // Fixed-size typed-array transposition table: a Map here grows
  // without bound on deep searches and exhausts the heap.
  let ttGen = 0;
  const candM = new Int32Array(28 * 18), candTw = new Int32Array(28 * 18);
  const candFl = new Int32Array(28 * 18), candSl = new Int32Array(28 * 18);
  const candCp = new Int32Array(28 * 18), candH = new Int32Array(28 * 18);
  const dfs = (tw: number, fl: number, sl: number, cp: number, g: number, bound: number, prevFace: number): boolean => {
    if (!spend(1)) return false;
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED && cp === 0) {
      let ok = true;
      for (let i = 0; i < 12; i++) if (ep[i] !== i) { ok = false; break; }
      if (ok) { found = path.slice(); return true; }
    }
    if (g + heuristic(tw, fl, sl, cp) > bound) return false;
    let epPacked = 0;
    for (let i = 11; i >= 0; i--) epPacked = epPacked * 12 + ep[i];
    const key1 = ((tw * 2048 + fl) * 495 + sl) * 40320 + cp;
    const epKey = epPacked * 7 + (prevFace + 1);
    let slot = (Math.imul(tw, 1000003) ^ Math.imul(fl, 1000033) ^ Math.imul(sl, 1000037) ^ Math.imul(cp, 1000039) ^ Math.imul(epPacked | 0, 1000081) ^ Math.imul((epPacked / 4294967296) | 0, 1000099) ^ (prevFace + 1)) >>> 0 & (WTT_SIZE - 1);
    for (let probe = 0; probe < 16; probe++) {
      if (wttGen[slot] !== ttGen) {
        wttGen[slot] = ttGen; wttKey1[slot] = key1; wttEp[slot] = epKey; wttG[slot] = g;
        break;
      }
      if (wttKey1[slot] === key1 && wttEp[slot] === epKey) {
        if (wttG[slot] <= g) return false;
        wttG[slot] = g;
        break;
      }
      slot = (slot + 1) & (WTT_SIZE - 1);
    }
    const row = g * 18;
    let n = 0;
    const tw18 = tw * 18, fl18 = fl * 18, sl18 = sl * 18, cp18 = cp * 18;
    const allowed = ALLOWED_MOVES[prevFace + 1];
    for (let i = 0; i < allowed.length; i++) {
      const m = allowed[i];
      const ntw = twistMove[tw18 + m], nfl = flipMove[fl18 + m];
      const nsl = sliceMove[sl18 + m], ncp = cornerMove[cp18 + m];
      const nh = heuristic(ntw, nfl, nsl, ncp);
      if (g + 1 + nh > bound) continue;
      const key = nh + cornerPhase2Dist[ncp];
      let j = n++;
      while (j > 0 && candH[row + j - 1] > key) {
        candH[row + j] = candH[row + j - 1]; candM[row + j] = candM[row + j - 1];
        candTw[row + j] = candTw[row + j - 1]; candFl[row + j] = candFl[row + j - 1];
        candSl[row + j] = candSl[row + j - 1]; candCp[row + j] = candCp[row + j - 1];
        j--;
      }
      candH[row + j] = key; candM[row + j] = m; candTw[row + j] = ntw;
      candFl[row + j] = nfl; candSl[row + j] = nsl; candCp[row + j] = ncp;
    }
    for (let i = 0; i < n; i++) {
      const m = candM[row + i];
      path.push(m);
      applyEp(m);
      const ok = dfs(candTw[row + i], candFl[row + i], candSl[row + i], candCp[row + i], g + 1, bound, FACE_OF[m]);
      undoEp(m);
      path.pop();
      if (ok) return true;
      if (used > allowance || work.left < 0) return false;
    }
    return false;
  };
  // Single bounded search at maxLen: under a node budget, iterative
  // deepening spends most of its allowance proving smaller bounds
  // impossible, while one search at the target bound spends it all
  // looking for a solution that fits.
  ttGen = ++wttGenCur;
  if (wttGenCur > 2000000000) { wttGen.fill(0); wttGenCur = 1; ttGen = 1; }
  if (dfs(tw0, fl0, sl0, cp0, 0, maxLen, -1)) return found;
  return null;
}
const WTT_SIZE = 1 << 21;
const wttKey1 = new Float64Array(WTT_SIZE);
const wttEp = new Float64Array(WTT_SIZE);
const wttG = new Int8Array(WTT_SIZE);
const wttGen = new Int32Array(WTT_SIZE);
let wttGenCur = 0;

function improveSolve(state: CubeState, work: Work, allowance: number): void {
  if (!state.moves || state.best <= state.lb) return;
  const startLeft = work.left;
  // Reserve part of the allowance for the total-length IDA* search
  // and window re-optimisation; the variant searches alone would
  // otherwise consume all of it.
  const variantAllowance = Math.floor(allowance * 0.85);
  const ordered = state.variants.slice().sort((a, b) => a.firstLen - b.firstLen).slice(0, 3);
  for (let i = 0; i < ordered.length; i++) {
    const spent = startLeft - work.left;
    const remaining = variantAllowance - spent;
    if (remaining <= 0 || work.left <= 0 || state.best <= state.lb) break;
    const share = Math.floor(remaining * (i === 0 ? 0.5 : i === 1 ? 0.55 : 1));
    const v = ordered[i];
    // Resume depth: a later round re-runs the frame with an allowance
    // beyond what earlier rounds already spent on it, so enumeration
    // continues past the previous frontier instead of stopping there.
    const beforeLeft = work.left;
    const res = solveFrame(v.cubie, work, v.spent + Math.max(share, 100000), state.best);
    v.spent += beforeLeft - work.left;
    if (res.moves) {
      const moves = convertMoves(res.moves, v);
      if (moves.length < state.best && isSolved(applyMoves(state.cubie, moves))) {
        state.best = moves.length;
        state.moves = moves;
      }
    }
  }
  // Total-length IDA*: search directly for a solution shorter than
  // the incumbent, guided by the combined heuristic.
  if (state.best > state.lb && work.left > 0) {
    const spent = startLeft - work.left;
    const idaAllowance = Math.min(Math.floor(allowance * 0.05), allowance - spent);
    if (idaAllowance > 0) {
      const sol = windowSolve(state.cubie, state.best - 1, work, idaAllowance);
      if (sol && sol.length < state.best && isSolved(applyMoves(state.cubie, sol))) {
        state.best = sol.length;
        state.moves = sol;
      }
    }
  }
  // Window optimisation: replace a window by a shorter sequence with the
  // same effect on the cube, when one exists within the remaining work.
  let moves = state.moves;
  let improved = true;
  while (improved && moves && state.best > state.lb) {
    improved = false;
    const spent = startLeft - work.left;
    if (allowance - spent <= 0 || work.left <= 0) break;
    for (let w = 13; w >= 7 && !improved; w--) {
      for (let pos = 0; pos + w <= moves.length; pos++) {
        const windowMoves = moves.slice(pos, pos + w);
        const target = applyMoves(solvedCubie(), windowMoves);
        let replacement: number[] | null = null;
        if (isSolved(target)) replacement = [];
        else {
          const left = allowance - (startLeft - work.left);
          if (left <= 0 || work.left <= 0) break;
          // A replacement must have the same effect as the window, so
          // solve the inverse of the window's effect: the solving moves
          // then reproduce the window's transformation exactly.
          replacement = windowSolve(invertCubie(target), w - 1, work, Math.min(600000, left));
        }
        if (replacement) {
          const candidate = simplifyMoves(moves.slice(0, pos).concat(replacement, moves.slice(pos + w)));
          if (candidate.length < moves.length && isSolved(applyMoves(state.cubie, candidate))) {
            moves = candidate;
            state.best = candidate.length;
            state.moves = candidate;
            improved = true;
            break;
          }
        }
      }
    }
  }
}

// ---------- main ----------
const TOTAL_WORK = 38000000;
buildMoveTables();
buildPruneTables();
buildCornerPDB();
buildPackedTables();
buildPhase2Meet();
const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(inputDir).sort();
const work: Work = { left: TOTAL_WORK };
const states: CubeState[] = [];
const pass1Allowance = Math.floor(TOTAL_WORK * 0.12);
for (const id of ids) {
  const cubie = parseFacelets(readFileSync(join(inputDir, id, 'cube.txt'), 'utf8'));
  states.push(initialSolve(cubie, work, pass1Allowance));
}
// Distribute the remaining work by each cube's gap above its lower
// bound, in two rounds: the second round resumes each frame's
// enumeration beyond the frontier the first round reached.
const improveRound = (pool: number) => {
  const order = states.map((s, i) => i).sort((a, b) => (states[b].best - states[b].lb) - (states[a].best - states[a].lb));
  let gapTotal = order.reduce((sum, i) => sum + Math.max(0, states[i].best - states[i].lb), 0);
  let poolLeft = pool;
  for (const i of order) {
    const s = states[i];
    const gap = Math.max(0, s.best - s.lb);
    if (gap === 0 || work.left <= 0 || poolLeft <= 0) continue;
    const share = gapTotal > 0 ? Math.floor(poolLeft * (gap / gapTotal)) : poolLeft;
    const beforeLeft = work.left;
    improveSolve(s, work, Math.max(share, 200000));
    poolLeft -= beforeLeft - work.left;
    gapTotal -= gap;
  }
};
improveRound(Math.floor(work.left * 0.4));
improveRound(work.left);
for (let i = 0; i < ids.length; i++) {
  const s = states[i];
  let moves = s.moves;
  if (!moves || !isSolved(applyMoves(s.cubie, moves))) {
    const res = solveFrame(s.cubie, work, Math.max(work.left, 1000000), 100);
    moves = res.moves ?? [];
  }
  const text = moves.map((m) => FACE_LETTER[moveFace(m)] + ((m % 3) === 1 ? '2' : (m % 3) === 2 ? "'" : '')).join(' ');
  mkdirSync(join(outputDir, ids[i]), { recursive: true });
  writeFileSync(join(outputDir, ids[i], 'solution.txt'), text + '\n');
}
