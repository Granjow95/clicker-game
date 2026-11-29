// Sudoku : logique pure (aucun réseau, aucun état). Grille = chaîne de 81 chiffres, « 0 » = case vide.
// Génération à solution unique ; la difficulté est mesurée par les techniques logiques nécessaires, pas seulement
// par le nombre de cases données. Les grilles livrées se résolvent sans deviner.

const ALL = 0x1ff; // bits 0 à 8 = chiffres 1 à 9
const rowOf = (i) => Math.floor(i / 9);
const colOf = (i) => i % 9;
const boxOf = (i) => Math.floor(rowOf(i) / 3) * 3 + Math.floor(colOf(i) / 3);

const UNITS = []; // 27 unités : 9 lignes, 9 colonnes, 9 blocs
for (const f of [rowOf, colOf, boxOf]) {
  for (let u = 0; u < 9; u++) UNITS.push([...Array(81).keys()].filter((i) => f(i) === u));
}
const PEERS = [...Array(81).keys()].map((i) =>
  [...Array(81).keys()].filter((j) => j !== i && (rowOf(i) === rowOf(j) || colOf(i) === colOf(j) || boxOf(i) === boxOf(j))));

const popcount = (m) => { let n = 0; for (; m; m &= m - 1) n++; return n; };
const digitOf = (bit) => 32 - Math.clz32(bit); // bit isolé -> chiffre 1 à 9

// min / max : cases données ; level : technique la plus difficile exigée (1 = cases ou chiffres seuls, 2 = paires, alignements).
// base / floor / target : points de base, temps plancher et temps cible (secondes) du score.
const DIFFICULTIES = {
  facile: { min: 38, max: 42, levels: [1], base: 100, floor: 60, target: 600 },
  moyen: { min: 30, max: 34, levels: [1, 2], base: 250, floor: 120, target: 1200 },
  difficile: { min: 24, max: 28, levels: [2], base: 500, floor: 240, target: 2400 },
};

function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Nombre de solutions (arrêt à `limit`) par retour sur trace ; `out.solution` reçoit la première trouvée.
// rng : ordre aléatoire des chiffres (génération d'une grille pleine).
function solve(cells, limit = 2, { out = null, rng = null } = {}) {
  const grid = cells.slice();
  const rows = new Array(9).fill(0);
  const cols = new Array(9).fill(0);
  const boxes = new Array(9).fill(0);
  const empty = [];
  for (let i = 0; i < 81; i++) {
    if (!grid[i]) { empty.push(i); continue; }
    const bit = 1 << (grid[i] - 1);
    if ((rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]) & bit) return 0; // doublon
    rows[rowOf(i)] |= bit; cols[colOf(i)] |= bit; boxes[boxOf(i)] |= bit;
  }
  let count = 0;
  (function step(k) {
    if (k === empty.length) {
      count++;
      if (out && !out.solution) out.solution = grid.slice();
      return;
    }
    // Case la plus contrainte d'abord.
    let best = -1; let bestMask = 0; let bestCount = 10;
    for (let e = k; e < empty.length; e++) {
      const i = empty[e];
      const mask = ALL & ~(rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]);
      const n = popcount(mask);
      if (n < bestCount) { best = e; bestMask = mask; bestCount = n; if (n <= 1) break; }
    }
    if (!bestCount) return;
    [empty[k], empty[best]] = [empty[best], empty[k]];
    const i = empty[k];
    const bits = [];
    for (let m = bestMask; m; m &= m - 1) bits.push(m & -m);
    if (rng) shuffle(bits, rng);
    for (const bit of bits) {
      rows[rowOf(i)] |= bit; cols[colOf(i)] |= bit; boxes[boxOf(i)] |= bit; grid[i] = digitOf(bit);
      step(k + 1);
      rows[rowOf(i)] &= ~bit; cols[colOf(i)] &= ~bit; boxes[boxOf(i)] &= ~bit; grid[i] = 0;
      if (count >= limit) break;
    }
    [empty[k], empty[best]] = [empty[best], empty[k]];
  })(0);
  return count;
}

// Niveau logique : 1 = cases ou chiffres seuls ; 2 = + candidats alignés et paires ; 3 = au-delà (ou à deviner).
function rate(cells) {
  const grid = cells.slice();
  const cand = new Array(81).fill(0);
  let left = 0;
  for (let i = 0; i < 81; i++) {
    if (grid[i]) continue;
    left++;
    let used = 0;
    for (const p of PEERS[i]) if (grid[p]) used |= 1 << (grid[p] - 1);
    cand[i] = ALL & ~used;
  }
  const place = (i, bit) => {
    grid[i] = digitOf(bit);
    cand[i] = 0;
    left--;
    for (const p of PEERS[i]) cand[p] &= ~bit;
  };
  function singles() {
    let moved = false;
    for (let i = 0; i < 81; i++) if (cand[i] && popcount(cand[i]) === 1) { place(i, cand[i]); moved = true; }
    for (const u of UNITS) {
      for (let bit = 1; bit <= ALL; bit <<= 1) {
        let at = -1; let n = 0;
        for (const i of u) if (cand[i] & bit) { at = i; n++; }
        if (n === 1) { place(at, bit); moved = true; }
      }
    }
    return moved;
  }
  function eliminate() {
    let moved = false;
    const drop = (i, mask) => { if (cand[i] & mask) { cand[i] &= ~mask; moved = true; } };
    // Candidats alignés : dans une unité, un chiffre limité à l'intersection avec une autre unité.
    for (const a of UNITS) {
      for (let bit = 1; bit <= ALL; bit <<= 1) {
        const spots = a.filter((i) => cand[i] & bit);
        if (spots.length < 2 || spots.length > 3) continue;
        for (const b of UNITS) {
          if (b === a || !spots.every((i) => b.includes(i))) continue;
          for (const i of b) if (!spots.includes(i)) drop(i, bit);
        }
      }
    }
    for (const u of UNITS) {
      // Paires nues
      for (const i of u) {
        if (popcount(cand[i]) !== 2) continue;
        const j = u.find((x) => x > i && cand[x] === cand[i]);
        if (j === undefined) continue;
        for (const k of u) if (k !== i && k !== j) drop(k, cand[i]);
      }
      // Paires cachées
      for (let b1 = 1; b1 <= ALL; b1 <<= 1) {
        const s1 = u.filter((i) => cand[i] & b1);
        if (s1.length !== 2) continue;
        for (let b2 = b1 << 1; b2 <= ALL; b2 <<= 1) {
          const s2 = u.filter((i) => cand[i] & b2);
          if (s2.length === 2 && s2[0] === s1[0] && s2[1] === s1[1]) for (const i of s1) drop(i, ALL & ~(b1 | b2));
        }
      }
    }
    return moved;
  }
  let level = 1;
  while (left) {
    if (singles()) continue;
    if (!eliminate()) return 3;
    level = 2;
  }
  return level;
}

const toCells = (text) => Array.from(text, Number);
const toText = (cells) => cells.join("");
const GRID_RE = /^[0-9]{81}$/;

// Un essai de grille ; null si le minimum d'indices n'a pas pu être atteint.
function tryPuzzle(spec, rng) {
  const out = {};
  solve(new Array(81).fill(0), 1, { out, rng });
  const solution = out.solution;
  const cells = solution.slice();
  const target = spec.min + Math.floor(rng() * (spec.max - spec.min + 1));
  let givens = 81;
  // Retraits par paires symétriques (180°), en gardant toujours une solution unique.
  for (const i of shuffle([...Array(41).keys()], rng)) {
    const cost = i === 40 ? 1 : 2;
    if (givens - cost < spec.min) continue;
    if (givens <= target) break;
    const j = 80 - i;
    const keep = [cells[i], cells[j]];
    cells[i] = 0; cells[j] = 0;
    if (solve(cells, 2) !== 1) { cells[i] = keep[0]; cells[j] = keep[1]; } else givens -= cost;
  }
  if (givens > spec.max) return null;
  return { puzzle: toText(cells), solution: toText(solution), level: rate(cells) };
}

// -> Promise<{ puzzle, solution }>. Rend la main à la boucle d'événements entre les essais : le même processus
// sert les salles multi, et l'hébergement a peu de CPU. rng injectable pour les tests.
async function generate(difficulty, rng = Math.random) {
  const spec = Object.hasOwn(DIFFICULTIES, difficulty) ? DIFFICULTIES[difficulty] : null;
  if (!spec) throw new Error("difficulté inconnue");
  let fallback = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (attempt && attempt % 4 === 0) await new Promise((r) => setImmediate(r));
    const made = tryPuzzle(spec, rng);
    if (!made) continue;
    if (spec.levels.includes(made.level)) return { puzzle: made.puzzle, solution: made.solution };
    if (!fallback || made.level < fallback.level) fallback = made;
    if (attempt >= 150 && fallback.level < 3) break;
  }
  if (!fallback) throw new Error("génération impossible");
  return { puzzle: fallback.puzzle, solution: fallback.solution };
}

/* ---------- Score (serveur, plafond 1000) ---------- */
// Bonus de temps nul sous le plancher (temps invraisemblable) et au-delà de la cible.
function score(difficulty, { elapsed, mistakes, hints }) {
  const { base, floor, target } = DIFFICULTIES[difficulty];
  const bonus = elapsed < floor ? 0 : base * Math.min(1, Math.max(0, (target - elapsed) / (target - floor)));
  return Math.round(Math.max(0.1 * base, base + bonus - 0.05 * base * mistakes - 0.1 * base * hints));
}

// Temps admis aux records : plausible, sans indice, 3 erreurs au plus.
function timed(difficulty, { elapsed, mistakes, hints }) {
  return elapsed >= DIFFICULTIES[difficulty].floor && hints === 0 && mistakes <= 3;
}

module.exports = { DIFFICULTIES, GRID_RE, MAX_HINTS: 3, PEERS, generate, solve, rate, score, timed, toCells };
