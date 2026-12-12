const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("http");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const G = require("../lib/puzzle-logique");
const { createPuzzle } = require("../games/puzzle");

const ROOT = path.join(__dirname, "..", "..");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (c, ev) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`${ev} non reçu`)), 2000);
  c.once(ev, (d) => { clearTimeout(t); resolve(d); });
});

/* ---------- Logique ---------- */
test("puzzle : la copie du serveur est identique à celle du client", () => {
  const lire = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  assert.equal(lire("backend/lib/puzzle-logique.js"), lire("javascript/puzzle-logique.js"));
});

// Taille d'un JPEG lue dans son en-tête (marqueur SOF).
function tailleJpeg(f) {
  const b = fs.readFileSync(f);
  for (let i = 2; i < b.length;) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}
test("puzzle : chaque image du catalogue existe, à la bonne taille, et le dossier ne contient que des .jpg simples", () => {
  const dossier = path.join(ROOT, "images/puzzle");
  for (const i of G.IMAGES) {
    assert.match(i.id, /^[a-z_]+$/);
    assert.deepEqual(tailleJpeg(path.join(dossier, `${i.id}.jpg`)), { w: i.w, h: i.h }, i.id);
    assert.ok(fs.existsSync(path.join(dossier, "vignettes", `${i.id}.jpg`)), i.id);
  }
  const tous = fs.readdirSync(path.join(ROOT, "images"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  assert.equal(tous.length, G.IMAGES.length * 2);
  for (const f of tous) assert.match(f, /^[a-z_]+\.jpg$/);
});

test("puzzle : grilles proches de la taille visée, pièces presque carrées, mélange déterministe hors du cadre et sur la table", () => {
  for (const i of G.IMAGES) {
    for (const t of G.TAILLES) {
      const p = G.plan(i.id, t.id);
      assert.ok(Math.abs(p.n - t.vise) <= t.vise * 0.25, `${i.id} ${t.id} ${p.n}`);
      assert.ok(p.cw / p.ch > 0.9 && p.cw / p.ch < 1.1);
      const e = G.nouvelle(i.id, t.id, 42);
      assert.deepEqual(G.exporter(e), G.exporter(G.nouvelle(i.id, t.id, 42)));
      assert.equal(e.groupes.size, p.n);
      for (const g of e.groupes.values()) {
        const h = G.place(p, g.pieces[0]);
        const x = h.x + g.dx; const y = h.y + g.dy;
        assert.ok(x >= p.table.x - 0.1 && y >= p.table.y - 0.1 && x + p.cw <= p.table.x + p.table.w + 0.1 && y + p.ch <= p.table.y + p.table.h + 0.1);
        assert.ok(x + p.cw / 2 < 0 || x + p.cw / 2 > p.W || y + p.ch / 2 < 0 || y + p.ch / 2 > p.H, "pièce cachée dans le cadre au départ");
      }
    }
  }
  assert.equal(G.plan("../x", "petit"), null);
  assert.equal(G.plan("sieste", "__proto__"), null);
  for (const g of [-1, 1.5, 2 ** 31, NaN, "1"]) assert.equal(G.nouvelle("sieste", "mini", g), null);
});

test("puzzle : Mini à Géant sont de petites tailles pour toutes les images, les autres de grandes", () => {
  for (const i of G.IMAGES) G.TAILLES.forEach((t, k) => assert.equal(G.plan(i.id, t.id).n <= G.PETIT, k < 5, `${i.id} ${t.id}`));
});

test("puzzle : grilles figées (des sauvegardes en dépendent)", () => {
  const g = (i) => G.TAILLES.map((t) => { const p = G.plan(i, t.id); return `${p.cols}x${p.rows}`; }).join(" ");
  assert.equal(g("sieste"), "7x4 9x5 14x8 16x9 23x13 30x17 43x24 59x33 73x41 95x53");
  assert.equal(g("jardin"), "7x3 12x5 16x7 19x8 26x11 35x15 49x21 68x29 85x36 108x46");
});

test("puzzle : dépôt au cadre, assemblage hors cadre, pièce tenue intouchable, fin", () => {
  const e = G.nouvelle("sieste", "mini", 1);
  const p = e.plan;
  assert.deepEqual(G.deposer(e, 0, p.tol * 0.9, 0), { id: 0, absorbes: [], dx: 0, dy: 0, fixe: true, joints: 1 });
  assert.equal(G.deposer(e, 0, 50, 50), null, "une pièce fixée ne bouge plus");
  assert.equal(G.deposer(e, 5, NaN, 0), null);
  // Loin du cadre : 9 et 10 sont voisines, 9 et 12 non.
  G.deposer(e, 10, 300, 0);
  assert.equal(G.deposer(e, 12, 300, 0).joints, 0, "pas de fusion entre pièces non voisines");
  assert.equal(G.deposer(e, 9, 302, 3, new Map([[10, {}]])).joints, 0, "la voisine est tenue par quelqu'un");
  const r = G.deposer(e, 9, 302, 3);
  assert.deepEqual([r.absorbes, r.dx, r.dy, r.joints], [[10], 300, 0, 1]);
  assert.equal(e.groupeDe[10], 9);
  assert.equal(G.deposer(e, 11, 300, 0).joints, 2, "la pièce du milieu relie les deux côtés en chaîne");
  // Hors table : ramené dedans.
  const loin = G.deposer(e, 27, 1e9, -1e9);
  assert.ok(loin.dx < 2000 && loin.dy > -2000);
  for (let i = 0; i < p.n; i += 1) G.deposer(e, e.groupeDe[i], 0, 0);
  assert.equal(e.fini, true);
  assert.equal(e.joints, p.n);
});

test("puzzle : assemblé entièrement hors du cadre, il s'y place", () => {
  const e = G.nouvelle("jardin", "mini", 3);
  for (let i = 0; i < e.plan.n; i += 1) G.deposer(e, e.groupeDe[i], 200, 100);
  assert.equal(e.fini, true);
  assert.deepEqual(G.exporter(e).groupes[0].slice(1, 4), [0, 0, 1]);
});

test("puzzle : sauvegarde relue à l'identique, sauvegardes trafiquées refusées, appliquer rejoue deposer", () => {
  const e = G.nouvelle("duel", "petit", 5);
  const miroir = G.restaurer(JSON.parse(JSON.stringify(G.exporter(e))));
  for (const [i, x] of [[0, 1], [1, 2], [20, 200], [21, 201], [12, 199], [30, 0]]) {
    const r = G.deposer(e, e.groupeDe[i], x, 0);
    assert.ok(G.appliquer(miroir, JSON.parse(JSON.stringify(r))));
  }
  const tri = (s) => ({ ...s, groupes: s.groupes.map(([id, dx, dy, f = 0, l = [id]]) => [id, dx, dy, f, l.slice().sort()]).sort((a, b) => a[0] - b[0]) });
  assert.deepEqual(tri(G.exporter(miroir)), tri(G.exporter(e)));
  const relu = G.restaurer(JSON.parse(JSON.stringify(G.exporter(e))));
  assert.deepEqual(tri(G.exporter(relu)), tri(G.exporter(e)));
  assert.equal(relu.joints, e.joints);
  assert.equal(G.appliquer(miroir, { id: 0, absorbes: [], dx: 0, dy: 0, fixe: true }), false);
  const casse = (fn) => { const o = JSON.parse(JSON.stringify(G.exporter(e))); fn(o); return G.restaurer(o); };
  assert.equal(casse((o) => o.groupes.pop()), null);
  assert.equal(casse((o) => o.groupes.push(o.groupes[0])), null);
  assert.equal(casse((o) => { o.groupes[0][1] = "x"; }), null);
  assert.equal(casse((o) => { o.groupes[0][0] = 44; }), null);
  assert.equal(casse((o) => { o.image = "constructor"; }), null);
  for (const v of [null, 1, "x", {}, { groupes: 1 }]) assert.equal(G.restaurer(v), null);
});

test("puzzle : les anciennes sauvegardes (5 champs) se relisent, une pièce seule tient en 3 champs", () => {
  const e = G.nouvelle("duel", "expert", 5);
  G.deposer(e, 0, 0, 0); G.deposer(e, 50, 200, 0); G.deposer(e, 51, 200, 0);
  const o = G.exporter(e);
  assert.deepEqual([...new Set(o.groupes.map((g) => g.length))].sort(), [3, 4, 5]);
  const ancien = { ...o, groupes: [...e.groupes].map(([id, g]) => [id, g.dx, g.dy, g.fixe ? 1 : 0, g.pieces]) };
  assert.deepEqual(G.exporter(G.restaurer(ancien)), o);
  assert.ok(G.exporter(G.nouvelle("duel", "geant", 5)).groupes.every((g) => g.length === 5), "petites tailles : lisibles par un ancien onglet");
  const court = JSON.parse(JSON.stringify(o));
  court.groupes[0].length = 2;
  assert.equal(G.restaurer(court), null);
});

test("puzzle : 5000 pièces, pire dépôt et état complet restent légers", () => {
  const e = G.nouvelle("sieste", "legende", 5);
  const p = e.plan;
  assert.ok(JSON.stringify(G.exporter(e)).length < 150 * 1024);
  // Un grand peigne posé sur plus de mille pièces isolées : autant d'assemblages en un seul dépôt.
  const peigne = []; const trous = [];
  for (let i = 0; i < p.n; i += 1) {
    const r = Math.floor(i / p.cols); const c = i % p.cols;
    if (r % 2 === 0 || c === 0) peigne.push(i); else if (c % 2 === 0) trous.push(i);
  }
  for (const i of peigne) G.deposer(e, e.groupeDe[i], 200, 100);
  const g = e.groupeDe[0];
  G.deplacer(e, g, -300, -150);
  for (const i of trous) G.deposer(e, i, 200, 100);
  const debut = performance.now();
  const r = G.deposer(e, g, 201, 101);
  assert.ok(performance.now() - debut < 200);
  assert.equal(r.joints, trous.length);
  assert.deepEqual([r.dx, r.dy], [200, 100], "aligné sur les pièces déjà posées");
  const b = G.boite(p, e.groupes.get(g));
  e.groupes.get(g).b = null;
  assert.deepEqual(G.boite(p, e.groupes.get(g)), b, "la boîte gardée est la vraie");
});

test("puzzle : ranger laisse tranquilles les pièces tenues, assemblées ou fixées", () => {
  const e = G.nouvelle("sieste", "mini", 8);
  G.deposer(e, 0, 0, 0); G.deposer(e, 9, 300, 0); G.deposer(e, 10, 300, 0); G.deposer(e, 20, 150, 90);
  G.ranger(e, 99, new Map([[20, {}]]));
  assert.deepEqual([e.groupes.get(0).dx, e.groupes.get(10).dx, e.groupes.get(20).dx, e.groupes.get(20).dy], [0, 300, 150, 90]);
});

/* ---------- Serveur ---------- */
let server, io, game, port;
const clients = [];
const recorded = [];
test.before(async () => {
  server = http.createServer();
  io = new Server(server);
  game = createPuzzle(io, { record: (row) => recorded.push(row) }, { ipLimiter: () => true, maxRoomsPerIp: 1000, holdMs: 250, graceMs: 5000, maxPieces: 6000, idleMs: 400 });
  io.on("connection", (socket) => {
    socket.data.userId = socket.handshake.auth.uid || null;
    game.register(socket);
    socket.on("disconnect", () => game.onDisconnect(socket));
  });
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});
test.after(() => { clients.forEach((c) => c.close()); game.dispose(); io.close(); });

async function client(uid) {
  const c = connect(`http://localhost:${port}`, { transports: ["websocket"], forceNew: true, reconnection: false, auth: { uid } });
  clients.push(c);
  await once(c, "connect");
  return c;
}
const ask = (c, ev, data) => c.timeout(1000).emitWithAck(ev, data);
const errorOf = async (c, ev, data) => { const p = once(c, "pz:error"); c.emit(ev, data); return (await p).code; };
const room = (code) => game.reg._rooms.get(code);

async function table({ lance = true, uids = [] } = {}) {
  const a = await client(uids[0]); const b = await client(uids[1]);
  a.emit("pz:create", { username: "Alice" });
  a.joined = await once(a, "pz:joined");
  b.emit("pz:join", { code: a.joined.code, username: "Bob" });
  b.joined = await once(b, "pz:joined");
  const { code } = a.joined;
  if (lance) {
    a.emit("pz:config", { image: "jardin", taille: "mini" });
    await once(b, "pz:state");
    a.emit("pz:start", {});
    a.st = await once(b, "pz:state");
  }
  return { a, b, code, st: room(code).state };
}

test("pz : choix et lancement réservés à l'hôte, valeurs vérifiées, état complet à l'arrivée en cours de partie", async () => {
  const { a, b, code } = await table({ lance: false });
  assert.equal(await errorOf(b, "pz:config", { image: "duel", taille: "mini" }), "not_host");
  assert.equal(await errorOf(b, "pz:start", {}), "not_host");
  for (const d of [null, "x", { image: "../../etc", taille: "mini" }, { image: "duel", taille: "constructor" }, { image: ["duel"], taille: "mini" }]) assert.equal(await errorOf(a, "pz:config", d), "invalid");
  assert.equal(await errorOf(a, "pz:tidy", {}), "bad_phase");
  a.emit("pz:start", {});
  const s = await once(b, "pz:state");
  assert.equal(s.phase, "play");
  assert.ok(G.restaurer(s.puzzle));
  const c = await client();
  c.emit("pz:join", { code, username: "Chloé" });
  const j = await once(c, "pz:joined");
  assert.deepEqual(j.state.puzzle, s.puzzle);
});

test("pz : verrou, déplacement, dépôt et emboîtement diffusés à tous", async () => {
  const { a, b, st } = await table();
  const vu = once(b, "pz:grab");
  assert.deepEqual(await ask(a, "pz:grab", { piece: 3 }), { ok: true, id: 3 });
  assert.deepEqual(await vu, { id: 3, pid: a.joined.you });
  assert.deepEqual(await ask(b, "pz:grab", { piece: 3 }), { ok: false, by: a.joined.you });
  assert.deepEqual(await ask(b, "pz:drop", { id: 3, dx: 0, dy: 0 }), { ok: false }, "on ne pose pas la pièce d'un autre");
  b.emit("pz:move", { id: 3, dx: 1, dy: 1 }); // ignoré
  const bouge = once(b, "pz:move");
  a.emit("pz:move", { id: 3, dx: 120, dy: 40 });
  assert.deepEqual(await bouge, { id: 3, dx: 120, dy: 40 });
  const [da, db] = [once(a, "pz:drop"), once(b, "pz:drop")];
  assert.deepEqual(await ask(a, "pz:drop", { id: 3, dx: 2, dy: -2 }), { ok: true });
  assert.deepEqual(await da, await db);
  const d = await db;
  assert.deepEqual([d.fixe, d.joints, d.total, d.n, d.rev, d.pid], [true, 1, 1, 1, 1, a.joined.you]);
  assert.deepEqual(await ask(b, "pz:grab", { piece: 3 }), { ok: false }, "pièce fixée");
  assert.equal(st.held.size, 0);
});

test("pz : curseurs relayés aux autres seulement, bornés à la table, disparition fiable, limités", async () => {
  const { a, b, code, st } = await table();
  const t = st.jeu.plan.table;
  const rien = [];
  a.on("pz:cursor", (d) => rien.push(d));
  const vu = once(b, "pz:cursor");
  a.emit("pz:cursor", { x: 12.345, y: -7.04 });
  assert.deepEqual(await vu, { pid: a.joined.you, x: 12.3, y: -7 });
  const borne = once(b, "pz:cursor");
  a.emit("pz:cursor", { x: 1e9, y: -1e9 });
  assert.deepEqual(await borne, { pid: a.joined.you, x: Math.round((t.x + t.w) * 10) / 10, y: Math.round(t.y * 10) / 10 });
  const parti = once(b, "pz:cursor");
  a.emit("pz:cursor", {});
  assert.deepEqual(await parti, { pid: a.joined.you });
  // Valeurs invalides : rien n'est relayé.
  const recus = [];
  b.on("pz:cursor", (d) => recus.push(d));
  for (const d of [null, 5, "x", { x: "1", y: 2 }, { x: 1 }, { x: NaN, y: 0 }, { x: Infinity, y: 0 }, { x: [1], y: 2 }, { x: 1, y: { valueOf: 2 } }]) a.emit("pz:cursor", d);
  await wait(60);
  assert.deepEqual(recus, []);
  // Pièce tenue : le curseur voyage avec le déplacement.
  await ask(a, "pz:grab", { piece: 2 });
  const bouge = once(b, "pz:move");
  a.emit("pz:move", { id: 2, dx: 50, dy: 20, x: 300, y: "pas un nombre" });
  assert.deepEqual(await bouge, { id: 2, dx: 50, dy: 20 });
  const bouge2 = once(b, "pz:move");
  a.emit("pz:move", { id: 2, dx: 60, dy: 20, x: 300, y: 150 });
  assert.deepEqual(await bouge2, { id: 2, dx: 60, dy: 20, x: 300, y: 150 });
  const bouge3 = once(b, "pz:move");
  a.emit("pz:move", { id: 2, dx: 70, dy: 20, x: -1e9, y: 1e9 });
  assert.deepEqual(await bouge3, { id: 2, dx: 70, dy: 20, x: Math.round(t.x * 10) / 10, y: Math.round((t.y + t.h) * 10) / 10 });
  // Limiteur : une rafale ne passe pas en entier (disparitions, jamais perdues en route contrairement aux positions).
  await wait(1100);
  recus.length = 0;
  for (let i = 0; i < 25; i += 1) a.emit("pz:cursor", i % 2 ? {} : { x: i, y: i });
  await wait(150);
  const effaces = recus.filter((d) => d.x === undefined).length;
  assert.ok(effaces >= 5 && effaces <= 7, `${effaces} disparitions relayées`);
  assert.ok(recus.length <= 13, `${recus.length} relayés`);
  // Disparition sans curseur affiché : rien à relayer.
  await wait(1100);
  a.emit("pz:cursor", {}); // efface ce qui restait de la rafale
  await wait(60);
  recus.length = 0;
  a.emit("pz:cursor", {});
  a.emit("pz:cursor", {});
  await wait(60);
  assert.equal(recus.length, 0);
  assert.deepEqual(rien, [], "jamais renvoyé à son auteur");
  // Hors partie : ignoré.
  a.emit("pz:lobby", {});
  await once(b, "pz:state");
  recus.length = 0;
  a.emit("pz:cursor", { x: 1, y: 1 });
  await wait(60);
  assert.deepEqual(recus, []);
  assert.ok(room(code));
});

test("pz : données malveillantes ignorées sans casser la partie", async () => {
  const { a, b, st } = await table();
  for (const d of [null, 5, {}, { piece: -1 }, { piece: 1e9 }, { piece: "1" }, { piece: 1.5 }, { piece: "__proto__" }]) assert.deepEqual(await ask(a, "pz:grab", d), { ok: false });
  a.emit("pz:grab", { piece: 1 }); // sans ack
  a.emit("pz:grab", { piece: 1 }, "pas une fonction");
  await wait(30);
  const avant = { ...st.jeu.groupes.get(1) };
  for (const d of [null, { id: 1 }, { id: 1, dx: "1", dy: 0 }, { id: 1, dx: Infinity, dy: 0 }, { id: "1", dx: 0, dy: 0 }, { id: { toString: 1 }, dx: 0, dy: 0 }]) a.emit("pz:move", d);
  await wait(30);
  assert.deepEqual({ ...st.jeu.groupes.get(1) }, avant);
  const lache = once(b, "pz:release");
  assert.deepEqual(await ask(a, "pz:drop", { id: 1, dx: NaN, dy: 0 }), { ok: false });
  assert.equal((await lache).id, 1);
  const etranger = await client();
  assert.deepEqual(await ask(etranger, "pz:grab", { piece: 2 }), { ok: false });
});

test("pz : un seul groupe à la fois, pièce abandonnée reprise par un autre après le délai", async () => {
  const { a, b, st } = await table();
  await ask(a, "pz:grab", { piece: 0 });
  const lache = once(b, "pz:release");
  await ask(a, "pz:grab", { piece: 8 });
  assert.equal((await lache).id, 0);
  assert.deepEqual([...st.held.keys()], [8]);
  await wait(300);
  const perdu = once(a, "pz:release");
  assert.deepEqual(await ask(b, "pz:grab", { piece: 8 }), { ok: true, id: 8 });
  assert.equal((await perdu).pid, a.joined.you);
  assert.equal(st.held.get(8).pid, b.joined.you);
});

test("pz : déconnexion et reprise lâchent les pièces sans les emboîter", async () => {
  const { a, b, code, st } = await table();
  await ask(b, "pz:grab", { piece: 4 });
  b.emit("pz:move", { id: 4, dx: 1, dy: 1 }); // à portée du cadre
  await once(a, "pz:move");
  const lache = once(a, "pz:release");
  b.close();
  assert.equal((await lache).id, 4);
  assert.equal(st.jeu.groupes.get(4).fixe, false);
  const c = await client();
  c.emit("pz:resume", { code, token: b.joined.token });
  const j = await once(c, "pz:joined");
  assert.equal(j.you, b.joined.you);
  assert.deepEqual(j.state.held, []);
  // Reprise dans un deuxième onglet pendant un geste
  await ask(c, "pz:grab", { piece: 6 });
  const lache2 = once(a, "pz:release");
  const d = await client();
  d.emit("pz:resume", { code, token: j.token });
  assert.equal((await lache2).id, 6);
});

test("pz : ranger épargne la pièce tenue, sync renvoie l'état et reste limité", async () => {
  const { a, b, st } = await table();
  await ask(b, "pz:grab", { piece: 4 });
  b.emit("pz:move", { id: 4, dx: 33, dy: 44 });
  await once(a, "pz:move");
  const s = once(b, "pz:state");
  a.emit("pz:tidy", {});
  await s;
  assert.deepEqual([st.jeu.groupes.get(4).dx, st.jeu.groupes.get(4).dy], [33, 44]);
  assert.equal(await errorOf(a, "pz:tidy", {}), "rate_limited");
  let n = 0;
  b.on("pz:state", () => { n += 1; });
  for (let i = 0; i < 30; i += 1) b.emit("pz:sync", {});
  await wait(150);
  assert.ok(n >= 1 && n <= 5, String(n));
});

test("pz : pièce agitée sans fin reprise quand même, salle jamais remplie par des joueurs fantômes", async () => {
  const { a, b, code, st } = await table();
  await ask(a, "pz:grab", { piece: 8 });
  st.held.get(8).since -= 250 * 6;
  assert.deepEqual(await ask(b, "pz:grab", { piece: 8 }), { ok: true, id: 8 });
  const f = await client();
  for (let i = 0; i < 7; i += 1) {
    f.emit("pz:join", { code, username: `F${i}` });
    await once(f, "pz:joined");
    f.emit("pz:leave", {});
    await wait(10);
  }
  assert.ok(room(code).players.length <= 8);
  const ami = await client();
  ami.emit("pz:join", { code, username: "Ami" });
  assert.equal((await once(ami, "pz:joined")).code, code);
  assert.ok(room(code).players.some((p) => p.pid === a.joined.you && p.connected));
});

test("pz : total de pièces du serveur plafonné, la place se libère au retour au salon", async () => {
  const x = await table({ lance: false }); const y = await table({ lance: false });
  const demarrer = async (t) => { t.a.emit("pz:config", { image: "duel", taille: "legende" }); await once(t.b, "pz:state"); t.a.emit("pz:start", {}); };
  for (const r of game.reg._rooms.values()) if (r.state.jeu && r !== room(x.code) && r !== room(y.code)) r.state.jeu = null; // salles des autres tests
  await demarrer(x);
  const s = await once(x.b, "pz:state");
  assert.equal(G.restaurer(s.puzzle).plan.n, 4982);
  const refus = once(y.a, "pz:error");
  await demarrer(y);
  assert.equal((await refus).code, "too_many_pieces");
  assert.equal(y.st.phase, "lobby");
  y.a.emit("pz:config", { image: "duel", taille: "geant" });
  await once(y.b, "pz:state");
  y.a.emit("pz:start", {}); // une petite taille passe toujours
  assert.equal((await once(y.b, "pz:state")).phase, "play");
  y.a.emit("pz:lobby", {});
  await once(y.b, "pz:state");
  y.a.emit("pz:config", { image: "duel", taille: "legende" });
  await once(y.b, "pz:state");
  x.a.emit("pz:lobby", {});
  await once(x.b, "pz:state");
  y.a.emit("pz:start", {});
  assert.equal((await once(y.b, "pz:state")).phase, "play");
  y.a.emit("pz:lobby", {});
  await once(y.b, "pz:state");
  y.a.emit("pz:start", {});
  assert.equal((await once(y.a, "pz:error")).code, "rate_limited", "lancements limités par salle");
  y.st.allowHeavy = () => true;
  await wait(1500); // 2 actions d'hôte par seconde
  assert.equal(await errorOf(y.a, "pz:start", {}), "too_soon", "dix secondes entre deux grands puzzles");
});

test("pz : plafond atteint, les grands puzzles oubliés sont fermés ; trois au plus par connexion", async () => {
  for (const r of game.reg._rooms.values()) r.state.jeu = null; // salles des autres tests
  const lancer = async (taille) => {
    const t = await table({ lance: false });
    t.a.emit("pz:config", { image: "duel", taille });
    await once(t.b, "pz:state");
    const rep = Promise.race([once(t.b, "pz:state").then((s) => s.phase), once(t.a, "pz:error").then((e) => e.code)]);
    t.a.emit("pz:start", {});
    t.rep = await rep;
    return t;
  };
  const vieux = await lancer("legende");
  assert.equal(vieux.rep, "play");
  assert.equal((await lancer("legende")).rep, "too_many_pieces", "encore actif : on n'y touche pas");
  await wait(450);
  const ferme = once(vieux.b, "pz:error");
  const neuf = await lancer("legende");
  assert.equal(neuf.rep, "play");
  assert.equal((await ferme).code, "closed_idle");
  assert.equal(vieux.st.phase, "lobby");
  neuf.st.jeu = null;
  // Fermer des parties oubliées ne suffirait pas : on n'en ferme aucune.
  const petit = await lancer("expert");
  const actif = await lancer("maitre");
  petit.st.activeAt = 0;
  assert.equal((await lancer("legende")).rep, "too_many_pieces");
  assert.equal(petit.st.phase, "play");
  petit.st.jeu = null; actif.st.jeu = null;
  for (let i = 0; i < 3; i += 1) assert.equal((await lancer("expert")).rep, "play");
  assert.equal((await lancer("expert")).rep, "too_many_big");
  assert.equal((await lancer("geant")).rep, "play");
});

test("pz : reprise d'une sauvegarde : état, temps et contributions retrouvés, résultat non vérifié", async () => {
  const U1 = "44444444-4444-4444-8444-444444444444";
  const U2 = "55555555-5555-4555-8555-555555555555";
  const e = G.nouvelle("jardin", "mini", 77);
  for (let i = 0; i < 18; i += 1) G.deposer(e, e.groupeDe[i], 0, 0);
  G.deposer(e, 19, 200, 100); G.deposer(e, 20, 200, 100);
  const puzzle = JSON.parse(JSON.stringify(G.exporter(e)));
  const { a, b, st } = await table({ lance: false, uids: [U1, U2] });
  assert.equal(await errorOf(b, "pz:load", { puzzle }), "not_host");
  const arrive = once(b, "pz:state");
  a.emit("pz:load", { puzzle, elapsedMs: 90000, contribs: [{ username: "Alice", n: 10 }, { username: "Zoé", n: 5 }, { username: "<b>", n: 99 }, { username: "", n: 3 }, null, { username: "Max", n: -4 }] });
  const s = await arrive;
  assert.equal(s.phase, "play");
  assert.deepEqual(s.config, { image: "jardin", taille: "mini" });
  assert.deepEqual(s.puzzle, puzzle);
  assert.ok(s.elapsedMs >= 90000 && s.elapsedMs < 95000);
  assert.deepEqual(s.contribs, {});
  assert.deepEqual(s.anciens, [{ username: "Alice", n: 10 }, { username: "Zoé", n: 5 }, { username: "b", n: 4 }], "jamais plus que les pièces emboîtées");
  assert.equal(await errorOf(a, "pz:load", { puzzle }), "bad_phase");
  // Les comptes d'avant restent à part : seule la séance compte dans le résultat.
  recorded.length = 0;
  const d = once(b, "pz:drop");
  await ask(a, "pz:grab", { piece: 18 }); await ask(a, "pz:drop", { id: 18, dx: 0, dy: 0 });
  assert.equal((await d).n, 1);
  await ask(b, "pz:grab", { piece: 20 }); await ask(b, "pz:drop", { id: 20, dx: 0, dy: 0 });
  await wait(30);
  assert.equal(st.phase, "done");
  assert.deepEqual(recorded.map((r) => [r.userId, r.meta.unverified]), [[U1, true], [U2, true]]);
  assert.deepEqual(recorded.map((r) => [r.meta.assemblages, r.meta.players]), [[1, 2], [1, 2]]);
});

test("pz : sauvegardes trafiquées refusées, plafonds et temps bornés, la partie suivante redevient normale", async () => {
  const e = G.nouvelle("jardin", "mini", 78);
  const bon = JSON.parse(JSON.stringify(G.exporter(e)));
  const fini = G.nouvelle("jardin", "mini", 78);
  for (let i = 0; i < fini.plan.n; i += 1) G.deposer(fini, fini.groupeDe[i], 0, 0);
  const t = await table({ lance: false });
  const mauvais = [null, 1, {}, { puzzle: null }, { puzzle: { ...bon, image: "x" } }, { puzzle: { ...bon, groupes: bon.groupes.slice(1) } }, { puzzle: { ...bon, groupes: [...bon.groupes, ...bon.groupes] } },
    { puzzle: { ...bon, graine: -1 } }, { puzzle: JSON.parse(JSON.stringify(G.exporter(fini))) }, { puzzle: { ...bon, groupes: "x".repeat(1000) } }];
  for (const d of mauvais) {
    t.st.allowHeavy = () => true; // le limiteur est testé plus bas
    await wait(510); // 2 actions d'hôte par seconde
    assert.equal(await errorOf(t.a, "pz:load", d), "bad_save", JSON.stringify(d).slice(0, 60));
  }
  await wait(2000);
  t.st.allowHeavy = () => false;
  assert.equal(await errorOf(t.a, "pz:load", { puzzle: bon }), "rate_limited");
  t.st.allowHeavy = () => true;
  const s = once(t.b, "pz:state");
  t.a.emit("pz:load", { puzzle: bon, elapsedMs: 1e18, contribs: "x" });
  assert.ok((await s).elapsedMs <= 30 * 24 * 3600 * 1000 + 1000);
  assert.equal(t.st.loaded, true);
  t.a.emit("pz:lobby", {}); await once(t.b, "pz:state");
  t.a.emit("pz:start", {}); await once(t.b, "pz:state");
  assert.equal(t.st.loaded, false);
  // Une sauvegarde compte dans le plafond de pièces comme une partie neuve.
  for (const r of game.reg._rooms.values()) if (r.state.phase !== "lobby") r.state.jeu = null;
  const grand = JSON.parse(JSON.stringify(G.exporter(G.nouvelle("duel", "legende", 5))));
  const x = await table({ lance: false }); const y = await table({ lance: false });
  const ok = once(x.b, "pz:state");
  x.a.emit("pz:load", { puzzle: grand });
  assert.equal((await ok).phase, "play");
  assert.equal(await errorOf(y.a, "pz:load", { puzzle: grand }), "too_many_pieces");
  assert.equal(y.st.phase, "lobby");
  x.st.jeu = null;
});

test("pz : un compte avec un invité, résultat marqué non vérifié", async () => {
  const U1 = "33333333-3333-4333-8333-333333333333";
  const { a, st } = await table({ uids: [U1] });
  recorded.length = 0;
  for (let i = 0; i < st.jeu.plan.n; i += 1) { await ask(a, "pz:grab", { piece: i }); await ask(a, "pz:drop", { id: i, dx: 0, dy: 0 }); }
  assert.deepEqual([recorded.length, recorded[0].meta.unverified], [1, true]);
});

test("pz : fin de partie, une ligne par compte ayant participé, retour au salon", async () => {
  const U1 = "11111111-1111-4111-8111-111111111111";
  const U2 = "22222222-2222-4222-8222-222222222222";
  const { a, b, st } = await table({ uids: [U1, U2] });
  recorded.length = 0;
  const n = st.jeu.plan.n;
  let fin = null;
  b.on("pz:state", (s) => { if (s.phase === "done") fin = s; });
  // Bob pose une pièce, Alice le reste.
  await ask(b, "pz:grab", { piece: n - 1 });
  await ask(b, "pz:drop", { id: n - 1, dx: 0, dy: 0 });
  for (let i = 0; i < n - 1; i += 1) {
    assert.equal((await ask(a, "pz:grab", { piece: i })).ok, true);
    assert.equal((await ask(a, "pz:drop", { id: i, dx: 0, dy: 0 })).ok, true);
  }
  await wait(50);
  assert.equal(fin.phase, "done");
  assert.deepEqual(fin.contribs[a.joined.you], { username: "Alice", n: n - 1 });
  assert.deepEqual(recorded.map((r) => r.userId), [U1, U2]);
  assert.deepEqual([recorded[0].userId, recorded[0].game, recorded[0].score, recorded[0].won, recorded[0].meta.coop, recorded[0].meta.unverified], [U1, "puzzle", n, true, true, undefined]);
  assert.deepEqual(await ask(a, "pz:grab", { piece: 0 }), { ok: false });
  assert.equal(await errorOf(b, "pz:lobby", {}), "not_host");
  const lobby = once(b, "pz:state");
  a.emit("pz:lobby", {});
  const s = await lobby;
  assert.equal(s.phase, "lobby");
  assert.equal(s.puzzle, undefined);
});
