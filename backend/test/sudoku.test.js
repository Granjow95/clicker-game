const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { io: connect } = require("socket.io-client");
const { setSupabase } = require("../lib/supabase");
const { createFakeSupabase } = require("./sudoku-helpers");
const { server, io } = require("../server");

let port;
let fake;
let U = {}; // identifiants neufs à chaque test : les limiteurs sont par compte
const clients = [];
test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});
test.after(() => { clients.forEach((c) => c.close()); io.close(); setSupabase(undefined); });
test.beforeEach(() => {
  U = { a: randomUUID(), b: randomUUID() };
  fake = createFakeSupabase({ users: U, names: { [U.a]: "alice", [U.b]: "bob" } });
  setSupabase(fake);
});

function client(token) {
  const c = connect(`http://localhost:${port}`, { transports: ["websocket"], forceNew: true, auth: token ? { token } : {}, extraHeaders: { "x-forwarded-for": `10.0.${clients.length}.${Math.floor(Math.random() * 255)}` } });
  clients.push(c);
  c.ask = (ev, data = {}) => new Promise((res, rej) => c.timeout(3000).emit(`sdk:${ev}`, data, (err, r) => (err ? rej(err) : res(r))));
  return new Promise((r) => c.on("connect", () => r(c)));
}
const move = (p, extra = {}) => ({ gameId: p.gameId, rev: p.rev, op: randomUUID(), prevOps: [], cells: p.cells, notes: p.notes, actif: true, ...extra });
const row = (p) => fake.tables.sudoku_games.find((g) => g.id === p.gameId);
const put = (cells, i, v) => cells.slice(0, i) + v + cells.slice(i + 1);
const hole = (p, n = 0) => [...p.puzzle].map((c, i) => (c === "0" ? i : -1)).filter((i) => i >= 0)[n];
const wrongValue = (p, i) => String((Number(row(p).solution[i]) % 9) + 1);
async function start(c, difficulte = "facile") {
  const r = await c.ask("nouvelle", { difficulte });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.partie;
}

test("invité : grille avec solution, aucune écriture, actions de compte refusées", async () => {
  const c = await client();
  const r = await c.ask("invite", { difficulte: "moyen" });
  assert.equal(r.ok, true);
  assert.match(r.solution, /^[1-9]{81}$/);
  assert.deepEqual(await c.ask("etat"), { ok: true, connecte: false, parties: [] });
  for (const ev of ["nouvelle", "sauver", "verifier", "indice", "abandon"]) assert.equal((await c.ask(ev, { difficulte: "facile" })).code, "connexion", ev);
  assert.equal(fake.tables.sudoku_games.length, 0);
});

test("compte : progression gardée entre deux connexions, solution jamais envoyée", async () => {
  const c = await client("a");
  const p = await start(c);
  assert.deepEqual(Object.keys(p).sort(), ["cells", "difficulte", "elapsed", "gameId", "hinted", "indicesMax", "mistakes", "notes", "puzzle", "rev"]);
  const i = hole(p);
  const notes = p.notes.slice(); notes[hole(p, 1)] = 5;
  const r = await c.ask("sauver", move(p, { cells: put(p.cells, i, wrongValue(p, i)), notes }));
  assert.equal(r.ok, true);
  c.close();
  const etat = await (await client("a")).ask("etat");
  assert.equal(etat.connecte, true);
  assert.equal(etat.parties.length, 1);
  assert.equal(etat.parties[0].cells[i], wrongValue(p, i));
  assert.equal(etat.parties[0].notes[hole(p, 1)], 5);
  assert.ok(!JSON.stringify([p, r, etat]).includes(row(p).solution));
});

test("une grille en cours par difficulté ; remplacer abandonne l'ancienne ; abandon", async () => {
  const c = await client("a");
  const p = await start(c);
  const again = await c.ask("nouvelle", { difficulte: "facile" });
  assert.equal(again.code, "existe");
  assert.equal(again.partie.gameId, p.gameId);
  await start(c, "difficile");
  const neuf = await c.ask("nouvelle", { difficulte: "facile", remplacer: p.gameId });
  assert.equal(neuf.ok, true);
  assert.equal(row(p).status, "abandoned");
  assert.equal((await c.ask("abandon", { gameId: neuf.partie.gameId, rev: 0 })).ok, true);
  assert.equal((await c.ask("sauver", move(neuf.partie))).code, "introuvable");
  for (const difficulte of ["__proto__", "x", 1, undefined]) assert.equal((await c.ask("nouvelle", { difficulte })).code, "invalide");
});

test("le compte B ne peut rien faire sur la grille de A", async () => {
  const p = await start(await client("a"));
  const b = await client("b");
  assert.equal((await b.ask("sauver", move(p))).code, "introuvable");
  assert.equal((await b.ask("indice", move(p, { cell: hole(p) }))).code, "introuvable");
  assert.equal((await b.ask("abandon", { gameId: p.gameId, rev: 0 })).code, "introuvable");
});

test("chiffres donnés et formats protégés", async () => {
  const c = await client("a");
  const p = await start(c);
  const donne = [...p.puzzle].findIndex((x) => x !== "0");
  assert.equal((await c.ask("sauver", move(p, { cells: put(p.cells, donne, "0") }))).code, "invalide");
  assert.equal((await c.ask("sauver", move(p, { cells: p.cells + "0" }))).code, "invalide");
  assert.equal((await c.ask("indice", move(p, { cell: 81 }))).code, "invalide");
  assert.equal((await c.ask("sauver", null)).code, "invalide");
  assert.equal(row(p).rev, 0);
});

test("deux appareils : le second prend la main, le premier reçoit un conflit même sans changement", async () => {
  const c1 = await client("a");
  const c2 = await client("a");
  const p = await start(c1);
  assert.equal((await c2.ask("sauver", move(p))).ok, true);
  const r = await c1.ask("sauver", move(p));
  assert.equal(r.code, "conflit");
  assert.equal(r.partie.rev, 1);
});

test("accusé perdu : prevOps permet de continuer, sans conflit", async () => {
  const c = await client("a");
  const p = await start(c);
  const perdu = move(p);
  fake.state.dropReply = 1; // écrit en base, réponse perdue
  assert.equal((await c.ask("sauver", perdu)).code, "indisponible");
  assert.equal(row(p).rev, 1);
  const r = await c.ask("sauver", move(p, { prevOps: [perdu.op] }));
  assert.equal(r.ok, true);
  assert.equal(r.rev, 2);
});

test("vérifier : erreurs comptées une fois, écrites avant d'être révélées", async () => {
  const c = await client("a");
  const p = await start(c);
  const i = hole(p);
  const cells = put(p.cells, i, wrongValue(p, i));
  const r = await c.ask("verifier", move(p, { cells }));
  assert.deepEqual(r.faux, [i]);
  assert.equal(r.mistakes, 1);
  const r2 = await c.ask("verifier", move(p, { cells, rev: 1 }));
  assert.equal(r2.mistakes, 1);
  assert.equal(row(p).mistakes, 1);
  fake.state.fail = true;
  const r3 = await c.ask("verifier", move(p, { cells: put(p.cells, hole(p, 1), "1"), rev: 2 }));
  assert.deepEqual(r3, { ok: false, code: "indisponible" });
  fake.state.fail = false;
});

test("vérifications parallèles : une seule aboutit", async () => {
  const cs = [await client("a"), await client("a"), await client("a")];
  const p = await start(cs[0]);
  const i = hole(p);
  fake.state.delay = 30;
  const rs = await Promise.all(cs.map((c, k) => c.ask("verifier", move(p, { cells: put(p.cells, i, String(k + 1)) }))));
  fake.state.delay = 0;
  assert.equal(rs.filter((r) => r.ok).length, 1);
  for (const r of rs.filter((x) => !x.ok)) { assert.equal(r.code, "conflit"); assert.equal(r.faux, undefined); }
});

test("même socket : deux écritures simultanées, la seconde est refusée", async () => {
  const c = await client("a");
  const p = await start(c);
  fake.state.delay = 30;
  const rs = await Promise.all([c.ask("sauver", move(p)), c.ask("sauver", move(p))]);
  assert.deepEqual(rs.map((r) => r.code || "ok").sort(), ["occupe", "ok"]);
});

test("indices : 3 au plus, case verrouillée, même case gratuite", async () => {
  const c = await client("a");
  let p = await start(c, "difficile");
  for (let k = 0; k < 3; k++) {
    const cell = hole(p, k);
    const r = await c.ask("indice", move(p, { cell }));
    assert.equal(r.ok, true);
    assert.equal(r.partie.cells[cell], row(p).solution[cell]);
    p = r.partie;
  }
  assert.equal((await c.ask("indice", move(p, { cell: hole(p, 3) }))).code, "indices");
  const deja = await c.ask("indice", move(p, { cell: hole(p, 0) }));
  assert.equal(deja.ok, true);
  assert.equal(row(p).hinted.length, 3);
  assert.equal((await c.ask("sauver", move(deja.partie, { cells: put(p.cells, hole(p, 0), "0") }))).code, "conflit");
});

test("fin : score serveur, un seul enregistrement, réponse identique si l'accusé se perd, classement", async () => {
  const c = await client("a");
  const p = await start(c);
  const r = row(p);
  r.elapsed_s = 100; r.running = false; r.tick_at = new Date().toISOString();
  const m = move(p, { cells: r.solution });
  const fin = await c.ask("sauver", m);
  assert.equal(fin.ok, true);
  assert.equal(fin.fin.record, true);
  assert.ok(fin.fin.score > 180 && fin.fin.score <= 200, String(fin.fin.score));
  const bis = await c.ask("sauver", m);
  assert.deepEqual(bis.fin, fin.fin);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(fake.tables.game_results.length, 1);
  assert.deepEqual(fake.tables.game_results[0].meta, { difficulte: "facile", erreurs: 0, indices: 0 });
  assert.equal(fake.tables.game_results[0].score, fin.fin.score);

  const b = await client("b");
  const pb = await start(b, "moyen");
  const vide = await b.ask("classement", { filtre: "global", page: 0 });
  assert.equal(vide.moi, null, "grille ouverte sans rien poser : pas classé");
  assert.equal(vide.total, 1);
  assert.deepEqual(Object.keys(vide.lignes[0]).sort(), ["finies", "points", "pos", "pseudo", "rang", "temps"]);
  assert.ok(!JSON.stringify(vide).includes(U.a));
  row(pb).cells = put(pb.cells, hole(pb), "1");
  const moyen = await (await client()).ask("classement", { filtre: "moyen", page: 0 });
  assert.equal(moyen.lignes[0].pseudo, "bob");
  assert.equal(moyen.lignes[0].points, 0, "commencé sans finir : classé à 0 point");
  assert.equal(moyen.moi, null);
  for (const bad of [{ filtre: "x", page: 0 }, { filtre: "global", page: -1 }, { filtre: "global", page: 200 }, { filtre: "global", page: "0" }]) {
    assert.equal((await b.ask("classement", bad)).code, "invalide");
  }
});

test("fin trop rapide : pas de bonus ni de record ; grille pleine mais fausse : pas de fin", async () => {
  const c = await client("a");
  const p = await start(c);
  const i = hole(p);
  const faux = await c.ask("sauver", move(p, { cells: put(row(p).solution, i, wrongValue(p, i)) }));
  assert.equal(faux.ok, true);
  assert.equal(faux.fin, undefined);
  const r = await c.ask("sauver", move(p, { rev: 1, cells: row(p).solution }));
  assert.equal(r.fin.score, 100);
  assert.equal(r.fin.record, false);
});

test("solo_result sudoku refusé ; Supabase absent = indisponible mais l'invité joue", async () => {
  const c = await client("a");
  c.emit("solo_result", { game: "sudoku", score: 1000, won: true });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fake.tables.game_results.length, 0);
  setSupabase(null);
  assert.equal((await c.ask("etat")).code, "indisponible");
  assert.equal((await c.ask("invite", { difficulte: "facile" })).ok, true);
});

test("sans accusé : ignoré ; rafale : limitée", async () => {
  const c = await client("a");
  c.emit("sdk:nouvelle", { difficulte: "facile" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fake.tables.sudoku_games.length, 0);
  const rs = await Promise.all(Array.from({ length: 15 }, () => c.ask("etat")));
  assert.ok(rs.some((r) => r.code === "limite"));
});

test("limites par compte et par page : lectures sur plusieurs sockets, page au-delà de la fin sans requête", async () => {
  const cs = [];
  for (let i = 0; i < 8; i++) cs.push(await client("a"));
  const rs = (await Promise.all(cs.map((c) => Promise.all(Array.from({ length: 10 }, () => c.ask("etat")))))).flat();
  assert.ok(rs.filter((r) => r.ok).length <= 60, "60 lectures par compte et par minute");
  const g = await client();
  await g.ask("classement", { filtre: "difficile", page: 0 });
  const avant = fake.state.rpc.length;
  const r = await g.ask("classement", { filtre: "difficile", page: 150 });
  assert.deepEqual([r.ok, r.lignes], [true, []]);
  assert.equal(fake.state.rpc.length, avant);
});

test("indice accordé, accusé perdu, jeu continué : l'indice est remis et rendu, sans conflit", async () => {
  const c = await client("a");
  const p = await start(c);
  const cell = hole(p);
  const perdu = move(p, { cell });
  fake.state.dropReply = 1;
  assert.equal((await c.ask("indice", perdu)).code, "indisponible");
  const autre = hole(p, 1);
  const r = await c.ask("sauver", move(p, { prevOps: [perdu.op], cells: put(p.cells, autre, wrongValue(p, autre)) }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.partie.hinted, [cell]);
  assert.equal(r.partie.cells[cell], row(p).solution[cell]);
  assert.equal(r.partie.cells[autre], wrongValue(p, autre));
});

test("nouvelle : insertion en échec, la grille remplacée est rendue", async () => {
  const c = await client("a");
  const p = await start(c);
  fake.state.failInsert = true;
  assert.equal((await c.ask("nouvelle", { difficulte: "facile", remplacer: p.gameId })).code, "indisponible");
  fake.state.failInsert = false;
  assert.equal(row(p).status, "in_progress");
});

test("indice accordé, accusé perdu, bon chiffre posé à la main : le client apprend que la case est un indice", async () => {
  const c = await client("a");
  const p = await start(c);
  const cell = hole(p);
  const perdu = move(p, { cell });
  fake.state.dropReply = 1;
  await c.ask("indice", perdu);
  const r = await c.ask("sauver", move(p, { prevOps: [perdu.op], cells: put(p.cells, cell, row(p).solution[cell]) }));
  assert.deepEqual(r.partie.hinted, [cell]);
});
