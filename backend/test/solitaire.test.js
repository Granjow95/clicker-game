const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("../../javascript/solitaire-logique.js");

// Générateur déterministe (mulberry32) : parties reproductibles.
function graine(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const P = (r) => r; // pique
const C = (r) => 13 + r; // cœur
const K = (r) => 26 + r; // carreau
const T = (r) => 39 + r; // trèfle
const vide = (plus = {}) => ({
  tirage: 1, talon: [], defausse: [], eventail: 0, fondations: [[], [], [], []],
  colonnes: Array.from({ length: 7 }, () => ({ cachees: [], visibles: [] })), score: 0, coups: 0, recyclages: 0, ...plus,
});
const colonnes = (...cs) => Array.from({ length: 7 }, (_, i) => ({ cachees: [], visibles: [], ...(cs[i] || {}) }));
const col = (i, j = 0) => ({ zone: "colonne", i, j });
const DEF = { zone: "defausse" };
const FOND = { zone: "fondation" };
const toutes = (e) => [...e.talon, ...e.defausse, ...e.fondations.flat(), ...e.colonnes.flatMap((c) => [...c.cachees, ...c.visibles])].sort((a, b) => a - b);
const PAQUET = Array.from({ length: 52 }, (_, i) => i);

test("donne : 52 cartes, colonnes de 1 à 7 avec une seule visible, 24 au talon", () => {
  const e = g.nouvelle({ rnd: graine(1) });
  assert.deepEqual(e.colonnes.map((c) => c.cachees.length), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(e.colonnes.every((c) => c.visibles.length === 1));
  assert.equal(e.talon.length, 24);
  assert.deepEqual(toutes(e), PAQUET);
  assert.notDeepEqual(toutes(g.nouvelle({ rnd: graine(1) })), g.nouvelle({ rnd: graine(1) }).talon);
  assert.notDeepEqual(g.nouvelle({ rnd: graine(1) }).talon, g.nouvelle({ rnd: graine(2) }).talon);
});

test("tableau : rang décroissant et couleurs alternées seulement", () => {
  const e = vide({ colonnes: colonnes({ visibles: [P(7)] }, { visibles: [C(6)] }, { visibles: [T(6)] }, { visibles: [K(5)] }, { visibles: [K(6)] }) });
  assert.ok(g.permis(e, col(1), col(0)), "7 de cœur sur 8 de pique");
  assert.ok(g.permis(e, col(4), col(0)), "7 de carreau sur 8 de pique");
  assert.ok(!g.permis(e, col(2), col(0)), "même teinte");
  assert.ok(!g.permis(e, col(3), col(0)), "deux rangs d'écart");
  assert.ok(!g.permis(e, col(0), col(1)), "ordre croissant");
  assert.ok(!g.permis(e, col(0), col(0)), "sur elle-même");
  assert.equal(g.deplacer(e, col(2), col(0)), null);
});

test("colonne vide : un Roi seulement, seul ou avec sa suite", () => {
  const e = vide({ colonnes: colonnes({ cachees: [P(0)], visibles: [P(12), C(11)] }, { visibles: [C(10)] }) });
  assert.ok(g.permis(e, col(0), col(3)));
  assert.ok(!g.permis(e, col(0, 1), col(3)), "une Dame ne va pas dans une colonne vide");
  assert.ok(!g.permis(e, col(1), col(3)));
  const n = g.deplacer(e, col(0), col(3));
  assert.deepEqual(n.colonnes[3].visibles, [P(12), C(11)]);
  assert.deepEqual(n.colonnes[0], { cachees: [], visibles: [P(0)] }, "la carte cachée est retournée");
  assert.equal(n.score, 5);
});

test("suite : toute carte visible entraîne celles qui la couvrent, jamais une carte cachée", () => {
  const e = vide({ colonnes: colonnes({ cachees: [T(9)], visibles: [P(8), C(7), T(6)] }, { visibles: [K(8)] }, { visibles: [T(8)] }) });
  assert.deepEqual(g.prise(e, col(0, 1)), [C(7), T(6)]);
  assert.equal(g.prise(e, col(0, 3)), null);
  assert.equal(g.prise(e, col(0, -1)), null);
  const n = g.deplacer(e, col(0, 1), col(2));
  assert.deepEqual(n.colonnes[2].visibles, [T(8), C(7), T(6)]);
  assert.deepEqual(n.colonnes[0].visibles, [P(8)]);
});

test("fondations : As d'abord, même couleur, dans l'ordre, une carte à la fois", () => {
  const e = vide({ fondations: [[P(0)], [], [], []], colonnes: colonnes({ visibles: [P(1)] }, { visibles: [C(1)] }, { visibles: [C(0)] }, { visibles: [P(2)] }, { visibles: [K(2), P(1)] }) });
  assert.ok(g.permis(e, col(0), FOND));
  assert.ok(g.permis(e, col(2), FOND), "As de cœur");
  assert.ok(!g.permis(e, col(1), FOND), "2 de cœur sans As");
  assert.ok(!g.permis(e, col(3), FOND), "3 de pique sans le 2");
  assert.ok(!g.permis(e, col(4, 0), FOND), "jamais deux cartes d'un coup");
  const n = g.deplacer(e, col(0), FOND);
  assert.deepEqual(n.fondations[0], [P(0), P(1)]);
  assert.equal(n.score, 10);
});

test("retour d'une fondation vers le tableau : permis, -15, plancher à 0", () => {
  const e = vide({ score: 40, fondations: [[P(0), P(1)], [], [], []], colonnes: colonnes({ visibles: [C(2)] }) });
  const n = g.deplacer(e, { zone: "fondation", i: 0 }, col(0));
  assert.deepEqual(n.colonnes[0].visibles, [C(2), P(1)]);
  assert.equal(n.score, 25);
  assert.equal(g.deplacer({ ...e, score: 5 }, { zone: "fondation", i: 0 }, col(0)).score, 0);
  assert.equal(g.deplacer(e, { zone: "fondation", i: 0 }, FOND), null);
});

test("talon, tirage 1 : une carte, recyclage dans le même ordre, illimité, -100", () => {
  let e = g.nouvelle({ tirage: 1, rnd: graine(3) });
  const ordre = [];
  for (let i = 0; i < 24; i += 1) { e = g.piocher(e); ordre.push(e.defausse.at(-1)); }
  assert.equal(e.talon.length, 0);
  e = g.piocher({ ...e, score: 150 });
  assert.equal(e.talon.length, 24);
  assert.equal(e.defausse.length, 0);
  assert.equal(e.score, 50);
  const second = [];
  for (let i = 0; i < 24; i += 1) { e = g.piocher(e); second.push(e.defausse.at(-1)); }
  assert.deepEqual(second, ordre, "la défausse est retournée, pas mélangée");
  for (let i = 0; i < 200; i += 1) e = g.piocher(e);
  assert.ok(e);
});

test("talon, tirage 3 : trois cartes, seule la dernière est jouable, le reste quand il en manque", () => {
  let e = g.nouvelle({ tirage: 3, rnd: graine(4) });
  const haut = e.talon.slice(-3).reverse();
  e = g.piocher(e);
  assert.deepEqual(e.defausse, haut);
  assert.equal(e.eventail, 3);
  assert.deepEqual(g.prise(e, DEF), [haut[2]]);
  const court = g.piocher(vide({ tirage: 3, talon: [P(0), C(0)] }));
  assert.deepEqual(court.defausse, [C(0), P(0)]);
  assert.equal(court.eventail, 2);
  const joue = g.deplacer(court, DEF, FOND);
  assert.equal(joue.eventail, 1);
  assert.equal(g.deplacer(joue, DEF, FOND).eventail, 0);
});

test("recyclage, tirage 3 : gratuit trois fois puis -20", () => {
  let e = vide({ tirage: 3, talon: [P(5)], score: 100 });
  const scores = [];
  for (let i = 0; i < 5; i += 1) { e = g.piocher(g.piocher(e)); scores.push(e.score); }
  assert.deepEqual(scores, [100, 100, 100, 80, 60]);
});

test("talon et défausse vides : rien à tirer", () => {
  assert.equal(g.piocher(vide()), null);
  assert.equal(g.prise(vide(), DEF), null);
  assert.equal(g.deplacer(vide(), DEF, col(0)), null);
});

test("défausse vers tableau : +5", () => {
  const e = vide({ defausse: [C(4)], eventail: 1, colonnes: colonnes({ visibles: [P(5)] }) });
  const n = g.deplacer(e, DEF, col(0));
  assert.equal(n.score, 5);
  assert.deepEqual(n.defausse, []);
});

test("sources et destinations invalides : refusées", () => {
  const e = g.nouvelle({ rnd: graine(5) });
  for (const s of [null, {}, { zone: "talon" }, { zone: "colonne", i: 9, j: 0 }, { zone: "colonne", i: 0, j: 0.5 }, { zone: "fondation", i: 7 }]) {
    assert.equal(g.prise(e, s), null);
    assert.equal(g.deplacer(e, s, col(0)), null);
  }
  for (const d of [null, {}, { zone: "defausse" }, { zone: "talon" }, { zone: "colonne", i: 7 }]) assert.equal(g.permis(e, col(0), d), false);
});

test("fin automatique : seulement quand tout est visible et le talon épuisé, jusqu'à la victoire", () => {
  const roi = (c) => Array.from({ length: 13 }, (_, r) => c * 13 + 12 - r);
  // Quatre suites alternées complètes : pique/cœur et trèfle/carreau croisés.
  const alt = (a, b) => roi(a).map((x, k) => (k % 2 ? roi(b)[k] : x));
  let e = vide({ colonnes: colonnes({ visibles: alt(0, 1) }, { visibles: alt(1, 0) }, { visibles: alt(3, 2) }, { visibles: alt(2, 3) }) });
  assert.ok(g.restaurer(e));
  assert.ok(g.finissable(e));
  assert.equal(g.finissable({ ...e, talon: [0] }), false);
  let n = 0;
  while (g.finissable(e)) { e = g.etapeFin(e); n += 1; }
  assert.equal(n, 52);
  assert.ok(g.gagne(e));
  assert.equal(g.gagne(vide()), false);
});

test("indice : un Roi déjà en place n'est jamais promené, et un blocage rend null", () => {
  assert.equal(g.indice(vide({ colonnes: colonnes({ visibles: [P(12)] }) })), null);
  const utile = g.indice(vide({ colonnes: colonnes({ cachees: [P(3)], visibles: [P(12)] }) }));
  assert.equal(utile.source.i, 0);
  assert.deepEqual(g.indice(vide({ talon: [P(5), C(0)] })), { piocher: true });
  assert.equal(g.indice(vide({ talon: [P(5), C(4)] })), null);
});

test("parties complètes : aucune carte perdue, état toujours valide, et des parties gagnables", () => {
  let gagnees = 0;
  for (let k = 0; k < 120; k += 1) {
    const rnd = graine(1000 + k);
    let e = g.nouvelle({ tirage: k % 2 ? 3 : 1, rnd });
    for (let i = 0; i < 1500 && !g.gagne(e); i += 1) {
      const x = g.indice(e);
      if (!x) break;
      const avant = JSON.stringify(e);
      const n = x.piocher ? g.piocher(e) : g.deplacer(e, x.source, x.dest);
      assert.ok(n, "un indice est toujours un coup permis");
      assert.equal(JSON.stringify(e), avant, "l'état précédent n'est pas modifié (annuler)");
      assert.ok(n.score >= 0 && n.score <= 1000);
      e = n;
    }
    assert.deepEqual(toutes(e), PAQUET);
    assert.ok(g.restaurer(JSON.parse(JSON.stringify(e))), "toute position atteinte est une sauvegarde valide");
    if (g.gagne(e)) gagnees += 1;
  }
  assert.ok(gagnees >= 10, `parties gagnées : ${gagnees}`);
});

test("restaurer : refuse les sauvegardes abîmées", () => {
  const e = g.nouvelle({ rnd: graine(7) });
  const variante = (f) => { const o = JSON.parse(JSON.stringify(e)); f(o); return g.restaurer(o); };
  assert.deepEqual(g.restaurer(JSON.parse(JSON.stringify(e))), e);
  assert.equal(g.restaurer(null), null);
  assert.equal(g.restaurer("x"), null);
  assert.equal(variante((o) => o.talon.pop()), null, "carte manquante");
  assert.equal(variante((o) => { o.talon[0] = o.talon[1]; }), null, "carte en double");
  assert.equal(variante((o) => { o.talon[0] = 52; }), null);
  assert.equal(variante((o) => { o.tirage = 2; }), null);
  assert.equal(variante((o) => { o.score = -1; }), null);
  assert.equal(variante((o) => { o.eventail = 2; }), null);
  assert.equal(variante((o) => { o.colonnes[6].visibles.push(...o.talon.splice(0, 2)); o.colonnes[6].visibles.sort(); }), null);
  assert.equal(variante((o) => { o.fondations[0].push(o.talon.pop()); o.fondations[0].push(o.talon.pop()); }), null);
  assert.equal(variante((o) => { o.colonnes[6].cachees.push(o.colonnes[6].visibles.pop()); }), null, "cachées sans carte visible");
  assert.equal(variante((o) => { o.colonnes[0].cachees.push(o.talon.pop()); }), null, "trop de cartes cachées");
  assert.equal(variante((o) => { delete o.colonnes; }), null);
});
