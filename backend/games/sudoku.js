// Sudoku (solo) : parties sauvegardées par compte et classement. ADR 0006.
// Le serveur fait autorité pour les comptes : la solution reste en base (sudoku_games, service_role seulement).
// Invité : grille + solution envoyées, rien n'est retenu ici et rien ne compte au classement.
const { clean, createRateLimiter, createKeyedLimiter, clientIp } = require("../lib/util");
const { getSupabase } = require("../lib/supabase");
const sudoku = require("../lib/sudoku");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVELS = new Set(Object.keys(sudoku.DIFFICULTIES));
const FILTERS = new Set(["global", ...LEVELS]);
const PAGE_SIZE = 25;
const MAX_PAGE = 200;
const MAX_GAP_MS = 90 * 1000; // temps compté au plus entre deux écritures
const DB_TIMEOUT_MS = 4000;
const BOARD_REFRESH_MS = 10 * 1000;
const MAX_QUEUE = 20; // grilles en attente de génération
const COLUMNS =
  "id, user_id, difficulty, status, rev, last_op, puzzle, solution, cells, notes, wrong_seen, hinted, mistakes, elapsed_s, running, tick_at, score, timed";
const EMPTY_NOTES = () => new Array(81).fill(0);

// Seule forme d'une partie envoyée au client : ni solution, ni wrong_seen, ni user_id.
const view = (row) => ({
  gameId: row.id,
  difficulte: row.difficulty,
  rev: row.rev,
  puzzle: row.puzzle,
  cells: row.cells,
  notes: row.notes,
  elapsed: row.elapsed_s,
  mistakes: row.mistakes,
  hinted: row.hinted,
  indicesMax: sudoku.MAX_HINTS,
});
const endView = (row) => ({
  gameId: row.id,
  difficulte: row.difficulty,
  score: row.score,
  elapsed: row.elapsed_s,
  mistakes: row.mistakes,
  indices: row.hinted.length,
  record: row.timed,
  cells: row.cells,
});

const isUuid = (v) => typeof v === "string" && v.length === 36 && UUID.test(v);
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

// Charge commune aux écritures ; null si un seul champ est incorrect (aucune correction silencieuse).
function parseMove(data) {
  if (!isUuid(data.gameId) || !isUuid(data.op) || !intIn(data.rev, 0, 2 ** 31 - 2)) return null;
  const prevOps = data.prevOps === undefined ? [] : data.prevOps;
  if (!Array.isArray(prevOps) || prevOps.length > 8 || !prevOps.every(isUuid)) return null;
  if (typeof data.cells !== "string" || data.cells.length !== 81) return null; // avant clean(), qui tronque
  const cells = clean(data.cells, 81);
  if (!sudoku.GRID_RE.test(cells)) return null;
  if (!Array.isArray(data.notes) || data.notes.length !== 81 || !data.notes.every((n) => intIn(n, 0, 511))) return null;
  return {
    gameId: data.gameId.toLowerCase(),
    op: data.op.toLowerCase(),
    prevOps: prevOps.map((id) => id.toLowerCase()), // envois restés sans accusé
    rev: data.rev,
    cells,
    notes: data.notes.slice(),
    running: data.actif === true,
  };
}

// Temps : horloge du serveur, jamais celle du client. Un plateau modifié pendant une pause compte aussi.
function tick(row, now, running, changed) {
  const prev = Date.parse(row.tick_at);
  const gap = Number.isFinite(prev) ? now - prev : 0;
  let elapsed = row.elapsed_s;
  let at = now;
  if (gap > 0 && (row.running || changed)) {
    const counted = Math.min(gap, MAX_GAP_MS);
    if (running && gap <= MAX_GAP_MS) {
      const s = Math.floor(counted / 1000);
      elapsed += s;
      at = prev + s * 1000; // garde la fraction : des écritures rapprochées ne font pas disparaître de temps
    } else elapsed += Math.ceil(counted / 1000); // mise en pause : arrondi au-dessus
  }
  return { elapsed_s: elapsed, running, tick_at: new Date(at).toISOString() };
}

// Cache borné avec déduplication ; ce qui a été demandé avant un vidage n'est pas retenu, un échec non plus.
function createLoader(ttl, max) {
  const map = new Map();
  let generation = 0;
  return {
    get(key, load) {
      const hit = map.get(key);
      if (hit && Date.now() < hit.until) return hit.promise;
      const mine = generation;
      const promise = load();
      const entry = { until: Date.now() + ttl, promise };
      map.delete(key);
      if (map.size >= max) map.delete(map.keys().next().value);
      map.set(key, entry);
      const drop = () => { if (map.get(key) === entry) map.delete(key); };
      promise.then(() => { if (mine !== generation) drop(); }, drop);
      return promise;
    },
    forget(key) { map.delete(key); },
    clear() { generation++; map.clear(); },
  };
}

class Refus extends Error {
  constructor(code, extra = {}) {
    super(code);
    this.code = code;
    this.extra = extra;
  }
}

function createSudoku(_io, results, { getClient = getSupabase, now = Date.now, generate = sudoku.generate } = {}) {
  const allowSave = createKeyedLimiter({ max: 60, windowMs: 60 * 1000 });
  const allowCheck = createKeyedLimiter({ max: 20, windowMs: 60 * 1000 });
  const allowNewHour = createKeyedLimiter({ max: 30, windowMs: 3600 * 1000 });
  const allowNewDay = createKeyedLimiter({ max: 60, windowMs: 24 * 3600 * 1000 });
  const allowGuestIp = createKeyedLimiter({ max: 10, windowMs: 60 * 1000 });
  const allowBoardIp = createKeyedLimiter({ max: 60, windowMs: 60 * 1000 });
  const allowRead = createKeyedLimiter({ max: 60, windowMs: 60 * 1000 }); // etat, nouvelle : par compte, tous sockets confondus
  // Tout le serveur : budgets séparés, des invités en rafale ne privent pas les comptes de grille.
  const allowGenerate = createKeyedLimiter({ max: 60, windowMs: 60 * 1000 });
  const allowRpc = createKeyedLimiter({ max: 240, windowMs: 60 * 1000 });
  const boards = createLoader(30 * 1000, 800);
  const mine = createLoader(15 * 1000, 2000);

  // Fin de partie : le rang du joueur est frais tout de suite, les pages au plus toutes les 10 s (chacune agrège la table).
  let boardsClearedAt = 0;
  function finished(uid) {
    for (const f of FILTERS) mine.forget(`${uid}|${f}`);
    if (Date.now() - boardsClearedAt < BOARD_REFRESH_MS) return;
    boardsClearedAt = Date.now();
    boards.clear();
  }

  // Une requête Supabase : délai qui annule vraiment la requête, erreur loguée mais jamais renvoyée au client.
  async function query(build) {
    const supabase = getClient();
    if (!supabase) throw new Refus("indisponible");
    let res;
    try {
      res = await build(supabase, AbortSignal.timeout(DB_TIMEOUT_MS));
    } catch (err) {
      console.error("sudoku :", clean(String(err?.message), 200));
      throw new Refus("indisponible");
    }
    if (res.error && res.error.code !== "23505") {
      console.error("sudoku :", clean(String(res.error.message), 200));
      throw new Refus("indisponible");
    }
    return res;
  }

  const readGame = async (uid, id) =>
    (await query((db, signal) => db.from("sudoku_games").select(COLUMNS).eq("id", id).eq("user_id", uid).abortSignal(signal).maybeSingle())).data;
  const readOpen = async (uid, difficulty) =>
    (await query((db, signal) => db.from("sudoku_games").select(COLUMNS).eq("user_id", uid).eq("difficulty", difficulty).eq("status", "in_progress").abortSignal(signal).maybeSingle())).data;

  // Comparer-et-écrire : null si la ligne a bougé entre-temps.
  const write = async (row, patch) =>
    (await query((db, signal) => db.from("sudoku_games").update({ ...patch, rev: row.rev + 1, updated_at: new Date(now()).toISOString() })
      .eq("id", row.id).eq("user_id", row.user_id).eq("status", "in_progress").eq("rev", row.rev)
      .select(COLUMNS).abortSignal(signal).maybeSingle())).data;

  // Une génération à la fois : la boucle d'événements sert aussi les salles multi.
  let queue = Promise.resolve();
  let waiting = 0;
  const newGrid = async (difficulty, who) => {
    if (waiting >= MAX_QUEUE || !allowGenerate(who)) throw new Refus("limite");
    waiting++;
    const job = queue.then(() => generate(difficulty));
    queue = job.catch(() => {});
    try {
      return await job;
    } catch (err) {
      console.error("sudoku :", clean(String(err?.message), 200));
      throw new Refus("indisponible");
    } finally {
      waiting--;
    }
  };

  function level(data) {
    if (typeof data.difficulte !== "string" || !LEVELS.has(data.difficulte)) throw new Refus("invalide");
    return data.difficulte;
  }

  /* ---------- Écriture d'une partie (sauver, verifier, indice) ---------- */
  async function play(uid, kind, data) {
    const move = parseMove(data);
    if (!move) throw new Refus("invalide");
    if (kind === "indice" && !intIn(data.cell, 0, 80)) throw new Refus("invalide");
    if (!(kind === "sauver" ? allowSave : allowCheck)(uid)) throw new Refus("limite");

    const row = await readGame(uid, move.gameId);
    if (!row || row.status === "abandoned") throw new Refus("introuvable");
    if (row.status === "done") return { fin: endView(row) }; // accusé perdu : même réponse, rien n'est réenregistré
    // La dernière écriture est bien celle de cet onglet, seul son accusé s'est perdu.
    const lostAck = row.rev > move.rev && !!row.last_op && move.prevOps.includes(row.last_op);
    if (row.rev !== move.rev && !lostAck) throw new Refus("conflit", { partie: view(row) });

    for (let i = 0; i < 81; i++) {
      if (row.puzzle[i] !== "0" && move.cells[i] !== row.puzzle[i]) throw new Refus("invalide");
    }
    let cells = move.cells;
    const notes = move.notes;
    const missing = row.hinted.filter((i) => cells[i] !== row.solution[i]);
    if (missing.length && !lostAck) throw new Refus("conflit", { partie: view(row) });
    // Indice accordé dont l'accusé s'est perdu : on le remet, le client l'adopte depuis la réponse.
    for (const i of missing) {
      cells = cells.slice(0, i) + row.solution[i] + cells.slice(i + 1);
      notes[i] = 0;
    }
    const hinted = row.hinted.slice();
    const wrongSeen = row.wrong_seen.slice();
    const wrong = [];
    if (kind === "verifier") {
      for (let i = 0; i < 81; i++) {
        if (cells[i] === "0" || cells[i] === row.solution[i]) continue;
        wrong.push(i);
        const key = i * 10 + Number(cells[i]);
        if (!wrongSeen.includes(key)) wrongSeen.push(key);
      }
    }
    if (kind === "indice" && !hinted.includes(data.cell)) {
      if (row.puzzle[data.cell] !== "0") throw new Refus("invalide");
      if (hinted.length >= sudoku.MAX_HINTS) throw new Refus("indices");
      hinted.push(data.cell);
      cells = cells.slice(0, data.cell) + row.solution[data.cell] + cells.slice(data.cell + 1);
      notes[data.cell] = 0;
    }

    const patch = {
      cells, notes, hinted,
      wrong_seen: wrongSeen,
      mistakes: wrongSeen.length,
      last_op: move.op,
      ...tick(row, now(), move.running, cells !== row.cells),
    };
    const won = cells === row.solution;
    if (won) {
      const stats = { elapsed: patch.elapsed_s, mistakes: patch.mistakes, hints: hinted.length };
      patch.status = "done";
      patch.running = false;
      patch.finished_at = new Date(now()).toISOString();
      patch.score = sudoku.score(row.difficulty, stats);
      patch.timed = sudoku.timed(row.difficulty, stats);
    }
    // La pénalité est écrite avant que quoi que ce soit soit révélé.
    const saved = await write(row, patch);
    if (!saved) {
      const current = await readGame(uid, move.gameId);
      if (!current || current.status === "abandoned") throw new Refus("introuvable");
      if (current.status === "done") return { fin: endView(current) };
      throw new Refus("conflit", { partie: view(current) });
    }
    if (won) {
      finished(uid);
      results?.record?.({
        userId: uid, game: "sudoku", score: saved.score, won: true, rounds: 1, durationS: saved.elapsed_s,
        meta: { difficulte: saved.difficulty, erreurs: saved.mistakes, indices: saved.hinted.length },
      });
      return { fin: endView(saved) };
    }
    const reply = { rev: saved.rev, elapsed: saved.elapsed_s, mistakes: saved.mistakes };
    if (kind === "verifier") reply.faux = wrong;
    if (kind === "indice" || (lostAck && hinted.length)) reply.partie = view(saved);
    return reply;
  }

  /* ---------- Actions : (uid, data, socket) -> réponse, ou Refus ---------- */
  const actions = {
    // « connecte » : identité du socket vue par le serveur (peut différer de la session du navigateur).
    async etat(uid) {
      if (!uid) return { connecte: false, parties: [] };
      if (!allowRead(uid)) throw new Refus("limite");
      const { data } = await query((db, signal) =>
        db.from("sudoku_games").select(COLUMNS).eq("user_id", uid).eq("status", "in_progress").limit(3).abortSignal(signal));
      return { connecte: true, parties: data.map(view) };
    },

    async invite(_uid, data, socket) {
      const difficulty = level(data);
      if (!allowGuestIp(clientIp(socket))) throw new Refus("limite");
      const { puzzle, solution } = await newGrid(difficulty, "invites");
      return { difficulte: difficulty, puzzle, solution };
    },

    async nouvelle(uid, data) {
      const difficulty = level(data);
      if (!allowRead(uid)) throw new Refus("limite");
      const open = await readOpen(uid, difficulty);
      if (open && data.remplacer !== open.id) throw new Refus("existe", { partie: view(open) });
      if (!allowNewHour(uid) || !allowNewDay(uid)) throw new Refus("limite");
      const { puzzle, solution } = await newGrid(difficulty, "comptes"); // avant l'abandon : un échec ne coûte pas la grille en cours
      if (open && !(await write(open, { status: "abandoned", running: false, finished_at: new Date(now()).toISOString() }))) {
        const current = await readOpen(uid, difficulty);
        if (current) throw new Refus("existe", { partie: view(current) });
      }
      let inserted;
      try {
        inserted = await query((db, signal) =>
          db.from("sudoku_games").insert({
            user_id: uid, difficulty, puzzle, solution, cells: puzzle, notes: EMPTY_NOTES(),
            running: false, tick_at: new Date(now()).toISOString(),
          }).select(COLUMNS).abortSignal(signal).maybeSingle());
      } catch (err) {
        // Au mieux : rendre la grille qui vient d'être abandonnée (l'index unique refuse si l'insertion était passée).
        if (open) {
          await query((db, signal) => db.from("sudoku_games").update({ status: "in_progress", finished_at: null })
            .eq("id", open.id).eq("user_id", uid).eq("status", "abandoned").eq("rev", open.rev + 1).abortSignal(signal)).catch(() => {});
        }
        throw err;
      }
      const { data: row, error } = inserted;
      if (error) { // 23505 : une autre « nouvelle » est passée avant
        const current = await readOpen(uid, difficulty);
        if (!current) throw new Refus("indisponible");
        throw new Refus("existe", { partie: view(current) });
      }
      if (!row) throw new Refus("indisponible");
      return { partie: view(row) };
    },

    sauver: (uid, data) => play(uid, "sauver", data),
    verifier: (uid, data) => play(uid, "verifier", data),
    indice: (uid, data) => play(uid, "indice", data),

    async abandon(uid, data) {
      if (!isUuid(data.gameId) || !intIn(data.rev, 0, 2 ** 31 - 2)) throw new Refus("invalide");
      if (!allowSave(uid)) throw new Refus("limite");
      const row = await readGame(uid, data.gameId.toLowerCase());
      if (!row || row.status !== "in_progress") throw new Refus("introuvable");
      if (row.rev !== data.rev) throw new Refus("conflit", { partie: view(row) });
      if (!(await write(row, { status: "abandoned", running: false, finished_at: new Date(now()).toISOString() }))) throw new Refus("conflit");
      return {};
    },

    async classement(uid, data, socket) {
      if (typeof data.filtre !== "string" || !FILTERS.has(data.filtre) || !intIn(data.page, 0, MAX_PAGE - 1)) throw new Refus("invalide");
      if (!allowBoardIp(clientIp(socket))) throw new Refus("limite");
      const call = async (limit, offset, user) => {
        if (!allowRpc("all")) throw new Refus("limite");
        return (await query((db, signal) => db.rpc("sudoku_classement", {
          p_difficulte: data.filtre === "global" ? null : data.filtre, p_limite: limit, p_decalage: offset, p_user: user,
        }).abortSignal(signal))).data;
      };
      const page = (n) => boards.get(`${data.filtre}|${n}`, () => call(PAGE_SIZE, n * PAGE_SIZE, null));
      let board = await page(0);
      if (data.page > 0) { // page au-delà de la fin : vide, sans requête
        board = data.page * PAGE_SIZE < board.total ? await page(data.page) : { total: board.total, lignes: [] };
      }
      const own = uid ? await mine.get(`${uid}|${data.filtre}`, () => call(0, 0, uid)) : null;
      return { total: board.total, lignes: board.lignes, moi: own ? own.moi : null, parPage: PAGE_SIZE };
    },
  };
  const OPEN_TO_GUESTS = new Set(["etat", "invite", "classement"]);
  const EXCLUSIVE = new Set(["nouvelle", "sauver", "verifier", "indice", "abandon"]);

  function register(socket) {
    const allow = createRateLimiter({ capacity: 10, perSecond: 1 });
    let busy = false;
    for (const [name, run] of Object.entries(actions)) {
      socket.on(`sdk:${name}`, async (data, ack) => {
        if (typeof ack !== "function") return;
        if (!allow()) return ack({ ok: false, code: "limite" });
        if (!data || typeof data !== "object") return ack({ ok: false, code: "invalide" });
        const uid = socket.data.userId || null;
        if (!uid && !OPEN_TO_GUESTS.has(name)) return ack({ ok: false, code: "connexion" });
        const exclusive = EXCLUSIVE.has(name);
        if (exclusive && busy) return ack({ ok: false, code: "occupe" });
        if (exclusive) busy = true;
        let reply;
        try {
          reply = { ok: true, ...(await run(uid, data, socket)) };
        } catch (err) {
          if (!(err instanceof Refus)) console.error("sudoku :", clean(String(err?.message), 200));
          reply = err instanceof Refus ? { ok: false, code: err.code, ...err.extra } : { ok: false, code: "indisponible" };
        } finally {
          if (exclusive) busy = false;
        }
        // L'identité a pu changer pendant l'attente (compte supprimé) : ne rien lui renvoyer.
        if ((socket.data.userId || null) !== uid) return ack({ ok: false, code: "connexion" });
        ack(reply);
      });
    }
  }

  // Compte supprimé : ses lignes partent par cascade SQL, il reste les caches.
  return { register, forgetUser: () => { boards.clear(); mine.clear(); } };
}

module.exports = { createSudoku, tick, parseMove };
