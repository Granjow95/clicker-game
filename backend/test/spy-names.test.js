const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const { createSpyNames, parseClue, makeBoard, BOARD_SIZE } = require("../games/spy-names");
const { MOTS } = require("../games/spy-names-mots");
const { normalizeWord } = require("../lib/util");

let server, io, game, port;
const clients = [];
const recorded = [];

test.before(async () => {
  server = http.createServer();
  io = new Server(server);
  game = createSpyNames(io, { record: (row) => recorded.push(row) }, { ipLimiter: () => true, maxRoomsPerIp: 1000 });
  io.on("connection", (socket) => {
    game.register(socket);
    socket.on("disconnect", () => game.onDisconnect(socket));
  });
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});

test.after(() => {
  clients.forEach((c) => c.close());
  game.dispose();
  io.close();
});

const once = (c, ev) => new Promise((r) => c.once(ev, r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const c = connect(`http://localhost:${port}`, { transports: ["websocket"], forceNew: true });
  clients.push(c);
  c.last = null;
  c.on("sn:state", (s) => { c.last = s; });
  return new Promise((resolve) => c.on("connect", () => resolve(c)));
}

// Prochain état qui vérifie `ok` (ou l'état courant s'il le vérifie déjà).
function stateWhere(c, ok, ms = 2000) {
  if (c.last && ok(c.last)) return Promise.resolve(c.last);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { c.off("sn:state", f); reject(new Error("état attendu non reçu")); }, ms);
    const f = (s) => { if (ok(s)) { clearTimeout(t); c.off("sn:state", f); resolve(s); } };
    c.on("sn:state", f);
  });
}
const errorOf = (c) => once(c, "sn:error").then((e) => e.code);

// Salle de 4 : A (hôte) et B en rouge, C et D en bleu ; A et C chefs.
async function room4() {
  const [a, b, cc, d] = await Promise.all([client(), client(), client(), client()]);
  a.emit("sn:create", { username: "Alice" });
  const ja = await once(a, "sn:joined");
  for (const [c, name] of [[b, "Bob"], [cc, "Chloé"], [d, "Dan"]]) {
    c.emit("sn:join", { code: ja.code, username: name });
    c.joined = await once(c, "sn:joined");
  }
  a.joined = ja;
  const seats = [[a, "rouge", true], [b, "rouge", false], [cc, "bleu", true], [d, "bleu", false]];
  for (const [c, team, chef] of seats) {
    c.emit("sn:team", { team, chef });
    await stateWhere(c, (s) => s.roles[c.joined.you] && s.roles[c.joined.you].team === team && s.roles[c.joined.you].chef === chef);
  }
  return { a, b, c: cc, d, code: ja.code };
}

const byTeam = (r) => ({ rouge: { chef: r.a, agent: r.b }, bleu: { chef: r.c, agent: r.d } });

test("mots : au moins 300, sans doublon ni espace, 12 lettres au plus", () => {
  assert.ok(MOTS.length >= 300, `seulement ${MOTS.length} mots`);
  const norm = MOTS.map(normalizeWord);
  assert.equal(new Set(norm).size, MOTS.length, "doublon après normalisation");
  for (const m of MOTS) {
    assert.doesNotMatch(m, /\s/, m);
    assert.ok(m.length <= 12, m);
  }
});

test("plateau : 25 cartes, 9 / 8 / 7 neutres / 1 assassin, sans remise entre parties", () => {
  const used = new Set();
  const b1 = makeBoard("bleu", used);
  assert.equal(b1.length, BOARD_SIZE);
  const count = (b, c) => b.filter((x) => x.color === c).length;
  assert.deepEqual([count(b1, "bleu"), count(b1, "rouge"), count(b1, "neutre"), count(b1, "assassin")], [9, 8, 7, 1]);
  const b2 = makeBoard("rouge", used);
  const w1 = new Set(b1.map((x) => x.word));
  assert.ok(b2.every((x) => !w1.has(x.word)), "un mot revient d'une partie à l'autre");
  // Liste trop courte : la réserve repart de zéro au lieu d'échouer.
  const small = Array.from({ length: 30 }, (_, i) => `mot${i}`);
  const u = new Set();
  makeBoard("rouge", u, small);
  assert.equal(makeBoard("rouge", u, small).length, 25);
});

test("indice : un mot, pas de chiffre, pas un mot visible ni une forme proche", () => {
  const visible = ["Chat", "Sous-marin", "Lune"];
  assert.deepEqual(parseClue({ word: " Océan ", count: 2 }, visible), { word: "Océan", count: 2 });
  assert.equal(parseClue({ word: "Pomme d'api", count: 1 }, visible).error, "bad_clue");
  assert.equal(parseClue({ word: "R2D2", count: 1 }, visible).error, "bad_clue");
  assert.equal(parseClue({ word: "a", count: 1 }, visible).error, "bad_clue");
  assert.equal(parseClue({ word: "chat", count: 1 }, visible).error, "clue_on_board");
  assert.equal(parseClue({ word: "Chats", count: 1 }, visible).error, "clue_on_board");
  assert.equal(parseClue({ word: "LUNÉ", count: 1 }, visible).error, "clue_on_board");
  assert.equal(parseClue({ word: "marins", count: 1 }, visible).error, "clue_on_board");
  assert.equal(parseClue({ word: "Lunaire", count: 1 }, visible).error, undefined, "« lun » ne prolonge pas « lune »");
  assert.equal(parseClue({ word: "Mer", count: 10 }, visible).error, "invalid");
  assert.equal(parseClue({ word: "Mer", count: -2 }, visible).error, "invalid");
  assert.equal(parseClue({ word: "Mer", count: 1.5 }, visible).error, "invalid");
  assert.equal(parseClue({ word: "Mer", count: -1 }, visible).count, -1);
});

test("salon : un seul chef par équipe, lancement refusé tant qu'une équipe n'a pas chef et agent", async () => {
  const [a, b, c] = await Promise.all([client(), client(), client()]);
  a.emit("sn:create", { username: "Hôte" });
  const ja = await once(a, "sn:joined");
  b.emit("sn:join", { code: ja.code, username: "Deux" });
  const jb = await once(b, "sn:joined");
  c.emit("sn:join", { code: ja.code, username: "Trois" });
  await once(c, "sn:joined");

  a.emit("sn:team", { team: "rouge", chef: true });
  await stateWhere(a, (s) => s.roles[ja.you] && s.roles[ja.you].chef);
  b.emit("sn:team", { team: "rouge", chef: true });
  assert.equal(await errorOf(b), "chef_taken");
  b.emit("sn:start", {});
  assert.equal(await errorOf(b), "not_host");
  a.emit("sn:start", {});
  assert.equal(await errorOf(a), "not_ready");
  // Les joueurs sans équipe ont été placés d'office.
  const s = await stateWhere(a, (st) => Object.keys(st.roles).length === 3);
  assert.equal(s.phase, "lobby");
  assert.ok(s.roles[jb.you] && s.roles[jb.you].chef === false);

  a.emit("sn:shuffle", {});
  const sh = await stateWhere(a, (st) => Object.values(st.roles).filter((r) => r.chef).length === 2);
  const teams = new Set(Object.values(sh.roles).map((r) => r.team));
  assert.deepEqual([...teams].sort(), ["bleu", "rouge"], "mélange : les deux équipes sont représentées");
  // 3 joueurs : une équipe n'a qu'un chef, sans agent -> refus.
  a.emit("sn:start", {});
  assert.equal(await errorOf(a), "not_ready");
});

test("partie : seuls les chefs voient la clé, tour de jeu, nombre d'essais, assassin", async () => {
  const r = await room4();
  r.a.emit("sn:start", {});
  const sa = await stateWhere(r.a, (s) => s.phase === "clue");
  const sb = await stateWhere(r.b, (s) => s.phase === "clue");
  assert.ok(sa.board.every((x) => x.color), "le chef voit toute la clé");
  assert.ok(sb.board.every((x) => x.color === null), "l'agent ne voit aucune couleur");
  assert.equal(sa.remaining[sa.starting], 9);

  const T = byTeam(r);
  const t1 = sa.turn;
  const t2 = t1 === "rouge" ? "bleu" : "rouge";
  // Mauvais joueur : l'autre chef, puis un agent.
  T[t2].chef.emit("sn:clue", { word: "Océan", count: 1 });
  assert.equal(await errorOf(T[t2].chef), "not_your_turn");
  T[t1].agent.emit("sn:clue", { word: "Océan", count: 1 });
  assert.equal(await errorOf(T[t1].agent), "not_your_turn");
  T[t1].chef.emit("sn:clue", { word: sa.board[0].word, count: 1 });
  assert.equal(await errorOf(T[t1].chef), "clue_on_board");

  // Indice pour 1 : 2 essais au plus.
  const key = sa.board;
  const own = key.map((x, i) => [x, i]).filter(([x]) => x.color === t1).map(([, i]) => i);
  const word = "Zzyzx";
  T[t1].chef.emit("sn:clue", { word, count: 1 });
  const g = await stateWhere(T[t1].agent, (s) => s.phase === "guess");
  assert.deepEqual(g.clue, { word, count: 1 });
  assert.equal(g.guessesLeft, 2);
  // Le chef ne peut pas retourner, l'autre équipe non plus ; passer sans essai est refusé.
  T[t1].chef.emit("sn:reveal", { index: own[0] });
  assert.equal(await errorOf(T[t1].chef), "not_your_turn");
  T[t2].agent.emit("sn:reveal", { index: own[0] });
  assert.equal(await errorOf(T[t2].agent), "not_your_turn");
  T[t1].agent.emit("sn:end_turn", {});
  assert.equal(await errorOf(T[t1].agent), "must_guess");

  // Montrer une carte est visible de tous.
  T[t1].agent.emit("sn:point", { index: own[0] });
  const p = await stateWhere(T[t2].chef, (s) => Object.values(s.pointers).includes(own[0]));
  assert.ok(p);

  T[t1].agent.emit("sn:point", { index: own[0] });
  await wait(30);
  assert.equal(T[t2].chef.last.pointers[T[t1].agent === r.b ? r.b.joined.you : r.d.joined.you], own[0], "renvoyer le même index ne retire pas le doigt");
  T[t1].agent.emit("sn:reveal", { index: own[0] });
  const s1 = await stateWhere(T[t1].agent, (s) => s.board[own[0]].revealed);
  assert.equal(s1.board[own[0]].color, t1, "la couleur d'une carte retournée est publique");
  assert.equal(s1.guessesLeft, 1);
  assert.equal(Object.keys(s1.pointers).length, 0, "le pointeur sur la carte retournée disparaît");
  T[t1].agent.emit("sn:reveal", { index: own[0] });
  assert.equal(await errorOf(T[t1].agent), "already_revealed");
  T[t1].agent.emit("sn:reveal", { index: own[1] });
  const s2 = await stateWhere(T[t1].agent, (s) => s.turn === t2);
  assert.equal(s2.phase, "clue", "deux bonnes réponses pour un indice à 1 : fin du tour");

  // Arrivée refusée pendant la partie.
  const late = await client();
  late.emit("sn:join", { code: r.code, username: "Tard" });
  assert.equal((await once(late, "sn:error")).code, "game_in_progress");

  // Tour suivant : l'autre équipe tombe sur l'assassin et perd.
  const assassin = key.findIndex((x) => x.color === "assassin");
  T[t2].chef.emit("sn:clue", { word: "Quokka", count: -1 });
  await stateWhere(T[t2].agent, (s) => s.phase === "guess" && s.guessesLeft === null);
  T[t2].agent.emit("sn:reveal", { index: assassin });
  const over = await stateWhere(r.b, (s) => s.phase === "over");
  assert.equal(over.winner, t1);
  assert.equal(over.reason, "assassin");
  assert.ok(over.board.every((x) => x.color), "fin de partie : clé visible de tous");
  assert.equal(over.wins[t1], 1);
  assert.equal(over.history.length, 2);
  // Fin de partie : les places ne bougent plus (seul « Changer les équipes » rouvre le salon).
  r.b.emit("sn:team", { team: "bleu", chef: false });
  assert.equal(await errorOf(r.b), "bad_phase");
  assert.deepEqual(recorded, [], "invités seulement : rien d'enregistré");

  // Retour au salon par l'hôte, équipes conservées.
  r.b.emit("sn:lobby", {});
  assert.equal(await errorOf(r.b), "not_host");
  r.a.emit("sn:lobby", {});
  const lobby = await stateWhere(r.d, (s) => s.phase === "lobby");
  assert.equal(Object.keys(lobby.roles).length, 4);
  assert.equal(lobby.board, undefined);
});

test("partie : une carte neutre ou adverse passe la main ; dernière carte d'une équipe = victoire", async () => {
  const r = await room4();
  r.a.emit("sn:start", {});
  const sa = await stateWhere(r.a, (s) => s.phase === "clue");
  const T = byTeam(r);
  const t1 = sa.turn;
  const t2 = t1 === "rouge" ? "bleu" : "rouge";
  const idx = (color) => sa.board.map((x, i) => [x.color, i]).filter(([c]) => c === color).map(([, i]) => i);

  T[t1].chef.emit("sn:clue", { word: "Xylo", count: 0 });
  await stateWhere(T[t1].agent, (s) => s.phase === "guess");
  T[t1].agent.emit("sn:reveal", { index: idx("neutre")[0] });
  await stateWhere(T[t1].agent, (s) => s.turn === t2 && s.phase === "clue");

  // L'équipe 2 retourne ses 8 cartes avec un indice illimité, sauf la dernière qu'elle fait retourner par l'équipe 1.
  T[t2].chef.emit("sn:clue", { word: "Tout", count: -1 });
  await stateWhere(T[t2].agent, (s) => s.phase === "guess");
  const mine = idx(t2);
  for (const i of mine.slice(0, -1)) {
    T[t2].agent.emit("sn:reveal", { index: i });
    await stateWhere(T[t2].agent, (s) => s.board[i].revealed);
  }
  T[t2].agent.emit("sn:end_turn", {});
  await stateWhere(T[t1].chef, (s) => s.turn === t1 && s.phase === "clue");
  T[t1].chef.emit("sn:clue", { word: "Oups", count: 2 });
  await stateWhere(T[t1].agent, (s) => s.phase === "guess");
  T[t1].agent.emit("sn:reveal", { index: mine[mine.length - 1] });
  const over = await stateWhere(r.a, (s) => s.phase === "over");
  assert.equal(over.winner, t2, "la dernière carte d'une équipe la fait gagner, même retournée par l'adversaire");
  assert.equal(over.reason, "cartes");
});

test("départ définitif : chef remplacé par un agent, équipe vidée = partie interrompue", async () => {
  const [a, b, c, d, e] = await Promise.all([client(), client(), client(), client(), client()]);
  a.emit("sn:create", { username: "A" });
  const ja = await once(a, "sn:joined");
  const joined = { a: ja };
  for (const [k, cl] of [["b", b], ["c", c], ["d", d], ["e", e]]) {
    cl.emit("sn:join", { code: ja.code, username: k.toUpperCase() });
    joined[k] = await once(cl, "sn:joined");
  }
  const seats = [[a, "rouge", true], [b, "rouge", false], [e, "rouge", false], [c, "bleu", true], [d, "bleu", false]];
  for (const [cl, team, chef] of seats) cl.emit("sn:team", { team, chef });
  await stateWhere(a, (s) => Object.keys(s.roles).length === 5);
  a.emit("sn:start", {});
  await stateWhere(b, (s) => s.phase === "clue");

  // Le chef rouge (hôte) abandonne : un agent rouge devient chef et voit la clé.
  const note = once(b, "sn:notice");
  a.emit("sn:leave", { forfeit: true });
  await note;
  const sb = await stateWhere(b, (s) => Object.values(s.roles).filter((r) => r.team === "rouge").length === 2);
  const rougeChef = Object.entries(sb.roles).find(([, r]) => r.team === "rouge" && r.chef)[0];
  const promoted = rougeChef === joined.b.you ? b : e;
  const sp = await stateWhere(promoted, (s) => s.board.every((x) => x.color));
  assert.equal(sp.phase, "clue");

  // L'agent bleu part : l'équipe bleue n'a plus d'agent, retour au salon.
  d.emit("sn:leave", { forfeit: true });
  const lobby = await stateWhere(c, (s) => s.phase === "lobby");
  assert.equal(lobby.board, undefined);
  await wait(20);
});

test("enregistrement : une ligne par compte quand au moins 2 comptes jouent", async () => {
  recorded.length = 0;
  const r = await room4();
  // Comptes simulés : identité serveur posée directement sur les joueurs (le registre la lit à la création).
  const room = game.reg._rooms.get(r.code);
  room.players.forEach((p, i) => { if (i < 2) p.userId = `00000000-0000-4000-8000-00000000000${i}`; });
  r.a.emit("sn:start", {});
  const sa = await stateWhere(r.a, (s) => s.phase === "clue");
  const T = byTeam(r);
  const t1 = sa.turn;
  T[t1].chef.emit("sn:clue", { word: "Vlan", count: 1 });
  await stateWhere(T[t1].agent, (s) => s.phase === "guess");
  T[t1].agent.emit("sn:reveal", { index: sa.board.findIndex((x) => x.color === "assassin") });
  await stateWhere(r.a, (s) => s.phase === "over");
  assert.equal(recorded.length, 2);
  for (const row of recorded) {
    assert.equal(row.game, "spy-names");
    assert.equal(row.meta.issue, "assassin");
    assert.equal(row.won, row.meta.equipe !== t1);
  }
});
