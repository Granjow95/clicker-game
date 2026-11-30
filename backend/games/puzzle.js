const crypto = require("crypto");
const { createRoomRegistry } = require("../lib/rooms");
const { clean, createRateLimiter } = require("../lib/util");
const { hasDistinctAccounts } = require("../lib/results");
const { MAX_PUZZLE_PLAYERS } = require("../config");
const G = require("../lib/puzzle-logique");

// Puzzle à plusieurs (coopératif). Le serveur décide de tout : qui tient quoi, où est chaque groupe, ce qui s'emboîte.
// Un groupe pris par un joueur est verrouillé pour les autres jusqu'au dépôt, au départ du joueur, ou après HOLD_MS sans bouger.
const HOLD_MS = 15000;
const HOLD_MAX = 6; // un même geste ne dépasse jamais HOLD_MAX * HOLD_MS, même si la pièce bouge sans arrêt
const DEFAULT_CONFIG = { image: G.IMAGES[0].id, taille: "petit" };

const ERRORS = {
  invalid: "Requête invalide.",
  not_host: "Seul l'hôte peut faire cela.",
  bad_phase: "Action impossible à cette étape de la partie.",
  rate_limited: "Doucement : réessaie dans un instant.",
};

function createPuzzle(io, results, opts = {}) {
  const holdMs = opts.holdMs || HOLD_MS;

  function initState(room) {
    const st = room.state;
    if (!st.phase) {
      st.phase = "lobby"; // lobby | play | done
      st.config = { ...DEFAULT_CONFIG };
      st.jeu = null; // état de puzzle-logique
      st.held = new Map(); // id de groupe -> { pid, at : dernier mouvement, since : début }
      st.contribs = Object.create(null); // pid -> { username, n } : assemblages faits
      st.startedAt = 0;
      st.durationMs = 0;
      st.tidyAt = 0;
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

  const heldBy = (st, pid) => {
    for (const [id, h] of st.held) if (h.pid === pid) return id;
    return null;
  };

  function view(room) {
    const st = initState(room);
    const v = { phase: st.phase, config: st.config, contribs: st.contribs, rev: st.rev };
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

  function start(room) {
    const st = room.state;
    st.jeu = G.nouvelle(st.config.image, st.config.taille, crypto.randomInt(G.MAX_GRAINE));
    st.held.clear();
    st.contribs = Object.create(null);
    st.startedAt = Date.now();
    st.durationMs = 0;
    st.phase = "play";
  }

  function finish(room) {
    const st = room.state;
    st.phase = "done";
    st.durationMs = Date.now() - st.startedAt;
    st.held.clear();
    if (!results || typeof results.record !== "function") return;
    // Coopératif : une ligne par compte présent qui a emboîté au moins une pièce.
    const verified = hasDistinctAccounts(room.players); // seul dans sa salle, rien n'empêche un script de tout poser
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
    const allowState = createRateLimiter({ capacity: 8, perSecond: 2 }); // actions de l'hôte : état complet envoyé à toute la salle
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
      start(c.room);
      broadcast(c.room);
    });

    // Retour au choix de l'image (abandon en cours de partie, ou nouvelle partie après la fin).
    on("pz:lobby", () => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase === "lobby") return fail("bad_phase");
      c.st.phase = "lobby";
      c.st.jeu = null;
      c.st.held.clear();
      c.st.contribs = Object.create(null);
      broadcast(c.room);
    });

    // Étale de nouveau les pièces seules autour du cadre (jamais celles qu'un joueur tient).
    on("pz:tidy", () => {
      const c = hostCtx();
      if (!c) return;
      if (c.st.phase !== "play") return fail("bad_phase");
      if (Date.now() - c.st.tidyAt < 2000) return fail("rate_limited");
      c.st.tidyAt = Date.now();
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
      toOthers(c.room, c.player.pid, "move", { id: d.id, dx: g.dx, dy: g.dy }, true);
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
