const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../lib/sudoku");
const { tick, parseMove } = require("../games/sudoku");

for (const niveau of Object.keys(S.DIFFICULTIES)) {
  test(`génération ${niveau} : solution unique, cases données dans les bornes, sans deviner`, async () => {
    const spec = S.DIFFICULTIES[niveau];
    for (let k = 0; k < 30; k++) {
      const { puzzle, solution } = await S.generate(niveau);
      assert.match(puzzle, S.GRID_RE);
      assert.match(solution, /^[1-9]{81}$/);
      const cells = S.toCells(puzzle);
      const out = {};
      assert.equal(S.solve(cells, 2, { out }), 1);
      assert.equal(out.solution.join(""), solution);
      for (let i = 0; i < 81; i++) if (puzzle[i] !== "0") assert.equal(puzzle[i], solution[i]);
      const donnees = cells.filter(Boolean).length;
      assert.ok(donnees >= spec.min && donnees <= spec.max, `${donnees}`);
      assert.ok(spec.levels.includes(S.rate(cells)), "niveau logique");
    }
  });
}

test("génération : difficulté inconnue refusée", async () => {
  await assert.rejects(S.generate("__proto__"));
  await assert.rejects(S.generate("extreme"));
});

test("solveur : doublon = 0 solution, grille vide = plusieurs", () => {
  const c = new Array(81).fill(0);
  assert.equal(S.solve(c, 2), 2);
  c[0] = 5; c[1] = 5;
  assert.equal(S.solve(c, 2), 0);
});

test("score : bonus, plancher, pénalités, minimum et plafond", () => {
  const s = (d, elapsed, mistakes = 0, hints = 0) => S.score(d, { elapsed, mistakes, hints });
  assert.equal(s("facile", 60), 200);
  assert.equal(s("facile", 600), 100);
  assert.equal(s("facile", 9999), 100);
  assert.equal(s("facile", 59), 100, "temps invraisemblable : aucun bonus");
  assert.equal(s("difficile", 240), 1000);
  assert.equal(s("moyen", 1200, 2, 1), 250 - 25 - 25);
  assert.equal(s("difficile", 2400, 100, 3), 50);
  assert.equal(S.timed("facile", { elapsed: 59, mistakes: 0, hints: 0 }), false);
  assert.equal(S.timed("facile", { elapsed: 60, mistakes: 3, hints: 0 }), true);
  assert.equal(S.timed("facile", { elapsed: 60, mistakes: 4, hints: 0 }), false);
  assert.equal(S.timed("facile", { elapsed: 60, mistakes: 0, hints: 1 }), false);
});

test("temps : fractions gardées, plafond, pause, horloge qui recule", () => {
  const iso = (t) => new Date(t).toISOString();
  let row = { elapsed_s: 0, running: true, tick_at: iso(0) };
  for (let t = 900; t <= 9000; t += 900) row = tick(row, t, true, false);
  assert.equal(row.elapsed_s, 9, "dix écritures à 900 ms = 9 s");
  assert.equal(tick({ elapsed_s: 5, running: true, tick_at: iso(0) }, 3600e3, true, false).elapsed_s, 95);
  assert.equal(tick({ elapsed_s: 5, running: false, tick_at: iso(0) }, 60e3, true, false).elapsed_s, 5);
  assert.equal(tick({ elapsed_s: 5, running: false, tick_at: iso(0) }, 60e3, false, true).elapsed_s, 65, "plateau modifié en pause");
  assert.equal(tick({ elapsed_s: 5, running: true, tick_at: iso(0) }, 100, false, false).elapsed_s, 6, "pause arrondie au-dessus");
  assert.equal(tick({ elapsed_s: 5, running: true, tick_at: iso(9000) }, 0, true, false).elapsed_s, 5);
});

test("parseMove : formats stricts", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const ok = { gameId: id, op: id, rev: 0, cells: "0".repeat(81), notes: new Array(81).fill(0) };
  assert.ok(parseMove(ok));
  for (const bad of [
    { gameId: 1 }, { op: "x" }, { rev: -1 }, { rev: 1.5 }, { rev: "0" }, { cells: "0".repeat(82) }, { cells: "0".repeat(80) + "x" },
    { cells: ["0"] }, { notes: new Array(80).fill(0) }, { notes: new Array(81).fill(512) }, { notes: "x" }, { prevOps: "x" }, { prevOps: new Array(9).fill(id) }, { prevOps: [1] },
  ]) assert.equal(parseMove({ ...ok, ...bad }), null, JSON.stringify(bad).slice(0, 60));
});
