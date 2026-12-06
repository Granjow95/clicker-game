const crypto = require("crypto");
const { createRoomRegistry } = require("../lib/rooms");
const { clean, createRateLimiter, requestIp, wideKey } = require("../lib/util");
const { hasDistinctAccounts } = require("../lib/results");
const { MAX_PUZZLE_PLAYERS } = require("../config");
const G = require("../lib/puzzle-logique");

// Puzzle à plusieurs (coopératif). Le serveur décide de tout : qui tient quoi, où est chaque groupe, ce qui s'emboîte.
// Un groupe pris par un joueur est verrouillé pour les autres jusqu'au dépôt, au départ du joueur, ou après HOLD_MS sans bouger.
const HOLD_MS = 15000;
const HOLD_MAX = 6; // un même geste ne dépasse jamais HOLD_MAX * HOLD_MS, même si la pièce bouge sans arrêt
const MAX_PIECES = 200000; // total des grands puzzles ouverts, toutes salles : borne la mémoire du serveur (environ 70 Mo)
// Grands puzzles ouverts par une même IP (et par un même réseau IPv6 /48) : le plafond global ne se laisse pas remplir par un seul.
const MAX_BIG_PER_IP = 3;
const MAX_BIG_PER_WIDE = 8;
// Plafond global atteint : on ferme d'abord les grands puzzles oubliés (jamais avant, on peut laisser une partie ouverte).
const IDLE_MS = 30 * 60 * 1000;
const DONE_IDLE_MS = 2 * 60 * 1000;
const MAX_ELAPSED_MS = 30 * 24 * 3600 * 1000; // temps de jeu d'une sauvegarde
const MAX_SAVED_HELPERS = 20;
const TIDY_MS = 2000;
const BIG_MS = 10000; // entre deux envois complets (lancement, rangement) d'un grand puzzle
const DEFAULT_CONFIG = { image: G.IMAGES[0].id, taille: "petit" };
const CURSOR_PER_S = 12; // le client en envoie 8 par seconde au plus (move compris)

const ERRORS = {
  invalid: "Requête invalide.",
  not_host: "Seul l'hôte peut faire cela.",
  bad_phase: "Action impossible à cette étape de la partie.",
  too_many_pieces: "Trop de grands puzzles sont en cours sur le serveur. Choisis une taille plus petite.",
  too_many_big: "Trop de grands puzzles sont déjà ouverts depuis ta connexion. Choisis une taille plus petite.",
  too_soon: "Un grand puzzle vient d'être lancé ici : attends une dizaine de secondes.",
  bad_save: "Cette sauvegarde est illisible ou déjà terminée.",
  closed_idle: "Ce puzzle a été fermé : personne n'y touchait plus et le serveur manquait de place.",
  rate_limited: "Doucement : réessaie dans un instant.",
};

function createPuzzle(io, results, opts = {}) {
  const maxPieces = opts.maxPieces || MAX_PIECES;
  const maxBigPerIp = opts.maxBigPerIp || MAX_BIG_PER_IP;
  const idleMs = opts.idleMs || IDLE_MS;
  const holdMs = opts.holdMs || HOLD_MS;

  function initState(room) {
    const st = room.state;
    if (!st.phase) {
      st.phase = "lobby"; // lobby | play | done
      st.config = { ...DEFAULT_CONFIG };
      st.jeu = null; // état de puzzle-logique
      st.held = new Map(); // id de groupe -> { pid, at : dernier mouvement, since : début }
      st.contribs = Object.create(null); // pid -> { username, n } : assemblages faits pendant cette séance
      st.anciens = []; // [{ username, n }] d'avant une reprise, déclarés par un client : affichage seulement
      st.loaded = false; // partie venue d'une sauvegarde de joueur : résultat jamais vérifié
      st.startedAt = 0;
      st.durationMs = 0;
      st.tidyAt = 0;
      st.bigAt = 0; // dernier état complet d'un grand puzzle envoyé à tous (lancement ou rangement)
      st.activeAt = 0; // dernier geste
      st.opener = null; // { ip, wide } de celui qui a lancé, si l'adresse est sûre
      st.allowHeavy = createRateLimiter({ capacity: 3, perSecond: 1 / 3 }); // lancer, ranger : jusqu'à 5000 pièces placées et envoyées à tous
      st.rev = 0; // +1 à chaque dépôt ou lâcher : un trou chez un client lui fait redemander l'état (pz:sync)
    }
    return st;
  }

  const reg = createRoomRegistry(io, {
    prefix: "pz",
    maxPlayers: MAX_PUZZLE_PLAYERS,
    graceMs: opts.graceMs,
    ipLimiter: opts.ipLimiter, // tests : limiteurs par IP surchargeables
    maxRoomsPerIp: opts.maxRoomsPerIp,
    inGame: (room) => initState(room).phase === "play",
    // Sinon des allées et venues en partie rempliraient la salle de joueurs fantômes. D'abord ceux qui n'ont rien posé.
    evictAbsent: (room) => {
      const absents = room.players.filter((p) => !p.connected);
      return absents.find((p) => !initState(room).contribs[p.pid]) || absents[0] || null;
    },
    // Coopératif : on peut arriver en cours de partie (canJoin par défaut).
    onJoin: (room) => { initState(room); },
    onDisconnect: (room, player) => releaseAll(room, player.pid),
    onResume: (room, player) => releaseAll(room, player.pid), // le geste en cours est perdu avec l'ancienne connexion
    onRemove: (room, player) => { if (room.players.length) releaseAll(room, player.pid); },
    snapshotFor: (room) => view(room),
  });

  // Curseur reçu : { x, y } bornés à la table et arrondis, null pour « hors du plateau », undefined si invalide.
  function cursorOf(plan, d) {
    if (d.x === undefined && d.y === undefined) return null;
    if (typeof d.x !== "number" || typeof d.y !== "number" || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return undefined;
    const t = plan.table;
    const fit = (v, a, l) => Math.round(Math.min(a + l, Math.max(a, v)) * 10) / 10;
    return { x: fit(d.x, t.x, t.w), y: fit(d.y, t.y, t.h) };
  }

  const heldBy = (st, pid) => {
    for (const [id, h] of st.held) if (h.pid === pid) return id;
    return null;
  };

  function view(room) {
    const st = initState(room);
    const v = { phase: st.phase, config: st.config, contribs: st.contribs, anciens: st.anciens, rev: st.rev };
    if (st.jeu) {
      v.puzzle = G.exporter(st.jeu);
      v.held = [...st.held].map(([id, h]) => [id, h.pid]);
      v.elapsedMs = st.phase === "play" ? Date.now() - st.startedAt : st.durationMs;
    }
    return v;
  }
  const broadcast = (room) => reg.toRoom(room, "state", view(room));
  // Positions intermédiaires : perdables, inutile de les empiler pour un client lent.
  const toOthers = (room, pid, ev, data, volatile = false) => {
    for (const p of reg.connected(room)) {
      if (p.pid === pid || !p.socketId) continue;
      const target = io.to(p.socketId);
      (volatile ? target.volatile : target).emit(`pz:${ev}`, data);
    }
  };

  // Lâche les pièces d'un joueur là où elles sont, sans les emboîter.
  function releaseAll(room, pid) {
    const st = initState(room);
    for (const [id, h] of [...st.held]) if (h.pid === pid) release(room, st, id);
  }
  function release(room, st, id) {
    const h = st.held.get(id);
    st.held.delete(id);
    const g = st.jeu && st.jeu.groupes.get(id);
    if (h && g) reg.toRoom(room, "release", { id, pid: h.pid, dx: g.dx, dy: g.dy, rev: ++st.rev });
  }

  const big = (st) => !!st.jeu && st.jeu.plan.n > G.PETIT;
  const bigRooms = () => [...reg._rooms.values()].filter((r) => big(r.state));
  const piecesOuvertes = () => bigRooms().reduce((n, r) => n + r.state.jeu.plan.n, 0);
  function toLobby(room) {
    const st = room.state;
    st.phase = "lobby";
    st.jeu = null;
    st.opener = null;
    st.loaded = false;
    st.held.clear();
    st.contribs = Object.create(null);
    st.anciens = [];
  }
  // Ferme les grands puzzles oubliés, du plus ancien au plus récent, jusqu'à avoir la place.
  function reclaim(need) {
    const now = Date.now();
    const old = bigRooms()
      .filter((r) => now - r.state.activeAt > (r.state.phase === "done" ? Math.min(DONE_IDLE_MS, idleMs) : idleMs))
      .sort((a, b) => a.state.activeAt - b.state.activeAt);
    const free = maxPieces - piecesOuvertes() + old.reduce((n, r) => n + r.state.jeu.plan.n, 0);
    if (free < need) return; // fermer des parties ne suffirait pas : on n'en ferme aucune
    for (const r of old) {
      if (piecesOuvertes() + need <= maxPieces) return;
      toLobby(r);
      broadcast(r);
      reg.toRoom(r, "error", { code: "closed_idle", message: ERRORS.closed_idle });
    }
  }
  // Sauvegarde envoyée par un client : { jeu, elapsedMs, anciens } vérifiés, ou null.
  function parseSave(d) {
    const jeu = G.restaurer(d.puzzle);
    if (!jeu || jeu.fini) return null;
    const elapsedMs = Number.isFinite(d.elapsedMs) ? Math.min(MAX_ELAPSED_MS, Math.max(0, Math.trunc(d.elapsedMs))) : 0;
    const anciens = [];
    let left = jeu.joints;
    for (const c of Array.isArray(d.contribs) ? d.contribs.slice(0, MAX_SAVED_HELPERS) : []) {
      const username = clean(c && c.username, 20);
      const n = c && Number.isInteger(c.n) ? Math.min(left, c.n) : 0;
      if (!username || n < 1) continue;
      left -= n;
      anciens.push({ username, n });
    }
    return { jeu, elapsedMs, anciens };
  }
  // Nouvelle partie, ou reprise de `save`. Rend un code d'erreur, ou null si la partie est lancée.
  function start(room, socket, save = null) {
    const st = room.state;
    const { n } = save ? save.jeu.plan : G.plan(st.config.image, st.config.taille);
    st.opener = null;
    if (n > G.PETIT) { // les petites tailles passent toujours
      if (Date.now() - st.bigAt < BIG_MS) return "too_soon";
      const { ip, sure } = requestIp(socket.handshake.headers, socket.handshake.address);
      if (sure) {
        const wide = wideKey(ip);
        const others = bigRooms().map((r) => r.state.opener).filter(Boolean);
        if (others.filter((o) => o.ip === ip).length >= maxBigPerIp) return "too_many_big";
        if (wide && others.filter((o) => o.wide === wide).length >= MAX_BIG_PER_WIDE) return "too_many_big";
        st.opener = { ip, wide };
      }
      if (piecesOuvertes() + n > maxPieces) reclaim(n);
      if (piecesOuvertes() + n > maxPieces) { st.opener = null; return "too_many_pieces"; }
    }
    st.jeu = save ? save.jeu : G.nouvelle(st.config.image, st.config.taille, crypto.randomInt(G.MAX_GRAINE));
    if (save) st.config = { image: save.jeu.plan.image, taille: save.jeu.plan.taille };
    st.loaded = !!save;
    st.held.clear();
    st.contribs = Object.create(null);
    st.anciens = save ? save.anciens : [];
    st.startedAt = Date.now() - (save ? save.elapsedMs : 0);
    st.durationMs = 0;
    st.activeAt = Date.now();
    if (big(st)) st.bigAt = st.activeAt;
    st.phase = "play";
    return null;
  }

  function finish(room) {
    const st = room.state;
    st.phase = "done";
    st.durationMs = Date.now() - st.startedAt;
    st.held.clear();
    if (!results || typeof results.record !== "function") return;
    // Coopératif : une ligne par compte présent qui a emboîté au moins une pièce.
    const verified = !st.loaded && hasDistinctAccounts(room.players.filter((p) => st.contribs[p.pid])); // seul, rien n'empêche un script de tout poser
    const seen = new Set();
    const helpers = Object.keys(st.contribs).length;
    for (const p of room.players) {
      const c = st.contribs[p.pid];
      if (!p.userId || !c || seen.has(p.userId)) continue;
      seen.add(p.userId);
      results.record({
        userId: p.userId,
        game: "puzzle",
        score: st.jeu.plan.n,
        won: true,
        rounds: 1,
        durationS: Math.round(st.durationMs / 1000),
        meta: { image: st.config.image, taille: st.config.taille, players: helpers, assemblages: c.n, coop: true, ...(verified ? {} : { unverified: true }) },
      });
    }
  }

  function register(socket) {
    reg.register(socket);
    const allowSync = createRateLimiter({ capacity: 4, perSecond: 0.5 });
    const allowSyncBig = createRateLimiter({ capacity: 2, perSecond: 1 / 8 }); // 100 Ko par état au-delà de 350 pièces
    const allowState = createRateLimiter({ capacity: 8, perSecond: 2 }); // actions de l'hôte : état complet envoyé à toute la salle
    const allowCursor = createRateLimiter({ capacity: CURSOR_PER_S, perSecond: CURSOR_PER_S }); // chaque curseur part vers 7 joueurs
    let cursorShown = false; // une disparition (non volatile) n'est relayée que s'il y avait un curseur à effacer
    const fail = (code) => {
      socket.emit("pz:error", { code, message: ERRORS[code] || ERRORS.invalid });
      return null; // emit() rend une valeur vraie : jamais confondue avec un contexte
    };
    // Une exception ici ne doit jamais arrêter le serveur (tous les jeux partagent le processus).
    const on = (ev, fn) => socket.on(ev, (data, ack) => {
      try {
        fn(data, ack);
      } catch (err) {
        console.error(`${ev} :`, clean(String(err && err.message), 200));
      }
    });
    const obj = (d) => (d && typeof d === "object" ? d : {});
    const answer = (ack, data) => { if (typeof ack === "function") ack(data); };

    function hostCtx() {
      const cur = reg.bySocket(socket);
      if (!cur) return fail("invalid");
      if (cur.room.hostPid !== cur.player.pid) return fail("not_host");
      if (!allowState()) return fail("rate_limited");
      return { ...cur, st: initState(cur.room) };
    }
    // Contexte d'un geste sur le plateau : silencieux hors partie (un geste peut arriver juste après la fin).
    function playCtx() {
      const cur = reg.bySocket(socket);
      if (!cur) return null;
      const st = initState(cur.room);
      return st.phase === "play" ? { ...cur, st } : null;
    }

    on("pz:config", (data) => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase !== "lobby") return fail("bad_phase");
      const d = obj(data);
      if (!G.image(d.image) || !G.taille(d.taille)) return fail("invalid");
      c.st.config = { image: d.image, taille: d.taille };
      broadcast(c.room);
    });

    on("pz:start", () => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase !== "lobby") return fail("bad_phase");
      if (!c.st.allowHeavy()) return fail("rate_limited");
      const refused = start(c.room, socket);
      if (refused) return fail(refused);
      broadcast(c.room);
    });

    // Reprise d'une partie gardée dans le navigateur de l'hôte.
    on("pz:load", (data, ack) => {
      answer(ack, { ok: true }); // reçu : le client sait que ce serveur connaît les reprises
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase !== "lobby") return fail("bad_phase");
      if (!c.st.allowHeavy()) return fail("rate_limited");
      const save = parseSave(obj(data));
      if (!save) return fail("bad_save");
      const refused = start(c.room, socket, save);
      if (refused) return fail(refused);
      broadcast(c.room);
    });

    // Retour au choix de l'image (abandon en cours de partie, ou nouvelle partie après la fin).
    on("pz:lobby", () => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase === "lobby") return fail("bad_phase");
      toLobby(c.room);
      broadcast(c.room);
    });

    // Étale de nouveau les pièces seules autour du cadre (jamais celles qu'un joueur tient).
    on("pz:tidy", () => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase !== "play") return fail("bad_phase");
      if (Date.now() - (big(c.st) ? c.st.bigAt : c.st.tidyAt) < (big(c.st) ? BIG_MS : TIDY_MS) || !c.st.allowHeavy()) return fail("rate_limited");
      c.st.tidyAt = Date.now();
      if (big(c.st)) c.st.bigAt = c.st.tidyAt;
      G.ranger(c.st.jeu, crypto.randomInt(G.MAX_GRAINE), c.st.held);
      broadcast(c.room);
    });

    on("pz:grab", (data, ack) => {
      const c = playCtx();
      const piece = obj(data).piece;
      if (!c || !Number.isInteger(piece) || piece < 0 || piece >= c.st.jeu.plan.n) return answer(ack, { ok: false });
      const id = c.st.jeu.groupeDe[piece];
      const g = c.st.jeu.groupes.get(id);
      if (g.fixe) return answer(ack, { ok: false });
      const holder = c.st.held.get(id);
      if (holder && holder.pid !== c.player.pid) {
        const now = Date.now();
        if (now - holder.at < holdMs && now - holder.since < holdMs * HOLD_MAX) return answer(ack, { ok: false, by: holder.pid });
        release(c.room, c.st, id);
      }
      const other = heldBy(c.st, c.player.pid);
      if (other !== null && other !== id) release(c.room, c.st, other); // un seul groupe à la fois
      if (holder && holder.pid === c.player.pid) holder.at = Date.now();
      else c.st.held.set(id, { pid: c.player.pid, at: Date.now(), since: Date.now() });
      toOthers(c.room, c.player.pid, "grab", { id, pid: c.player.pid });
      answer(ack, { ok: true, id });
    });

    on("pz:move", (data) => {
      const c = playCtx();
      if (!c) return;
      const d = obj(data);
      const h = c.st.held.get(d.id);
      if (!h || h.pid !== c.player.pid) return;
      const g = c.st.jeu.groupes.get(d.id);
      const { dx, dy } = g;
      if (!G.deplacer(c.st.jeu, d.id, d.dx, d.dy) || (g.dx === dx && g.dy === dy)) return;
      h.at = Date.now();
      const cur = d.x !== undefined && allowCursor() ? cursorOf(c.st.jeu.plan, d) : null; // la main qui tient la pièce, facultative
      if (cur) cursorShown = true;
      toOthers(c.room, c.player.pid, "move", cur ? { id: d.id, dx: g.dx, dy: g.dy, ...cur } : { id: d.id, dx: g.dx, dy: g.dy }, true);
    });

    // Curseur d'un joueur sur la table (coordonnées du monde), rediffusé aux autres. Sans x ni y : il a quitté le plateau.
    on("pz:cursor", (data) => {
      const c = playCtx();
      if (!c || !data || typeof data !== "object" || !allowCursor()) return;
      const cur = cursorOf(c.st.jeu.plan, data);
      if (cur === undefined || (!cur && !cursorShown)) return;
      cursorShown = !!cur;
      // Une position perdue est vite remplacée ; la disparition, elle, doit arriver.
      toOthers(c.room, c.player.pid, "cursor", cur ? { pid: c.player.pid, ...cur } : { pid: c.player.pid }, !!cur);
    });

    on("pz:drop", (data, ack) => {
      const c = playCtx();
      if (!c) return answer(ack, { ok: false });
      const d = obj(data);
      const h = c.st.held.get(d.id);
      if (!h || h.pid !== c.player.pid) return answer(ack, { ok: false });
      c.st.held.delete(d.id);
      const r = G.deposer(c.st.jeu, d.id, d.dx, d.dy, c.st.held);
      if (!r) { // coordonnées invalides : le groupe est lâché où il était
        const g = c.st.jeu.groupes.get(d.id);
        reg.toRoom(c.room, "release", { id: d.id, pid: c.player.pid, dx: g.dx, dy: g.dy, rev: ++c.st.rev });
        return answer(ack, { ok: false });
      }
      c.st.activeAt = Date.now();
      if (r.joints) {
        const mine = c.st.contribs[c.player.pid] || (c.st.contribs[c.player.pid] = { username: c.player.username, n: 0 });
        mine.n += r.joints;
      }
      reg.toRoom(c.room, "drop", { ...r, rev: ++c.st.rev, pid: c.player.pid, total: c.st.jeu.joints, n: (c.st.contribs[c.player.pid] || { n: 0 }).n });
      answer(ack, { ok: true });
      if (c.st.jeu.fini) {
        finish(c.room);
        broadcast(c.room);
      }
    });

    // Un client qui doute (message refusé par l'anti-flood, coupure) redemande l'état complet.
    on("pz:sync", () => {
      const cur = reg.bySocket(socket);
      if (!cur || !allowSync()) return;
      if (big(initState(cur.room)) && !allowSyncBig()) return;
      if (socket.conn.writeBuffer.length > 20) return; // il n'a pas fini de recevoir : inutile d'empiler
      reg.toPlayer(cur.player, "state", view(cur.room));
    });
  }

  return {
    register,
    onDisconnect: reg.onSocketDisconnect,
    forgetUser: reg.forgetUser,
    dispose: reg.dispose,
    reg,
  };
}

module.exports = { createPuzzle };
