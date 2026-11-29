const crypto = require("crypto");
const { createRoomRegistry } = require("../lib/rooms");
const { hasDistinctAccounts } = require("../lib/results");
const { clean, createRateLimiter, normalizeWord } = require("../lib/util");
const { MAX_SPYNAMES_PLAYERS } = require("../config");
const { MOTS } = require("./spy-names-mots");

// Spy Names : deux équipes (rouge, bleu), un chef espion par équipe qui voit la clé, des agents qui devinent.
// Plateau de 25 mots : 9 pour l'équipe qui commence, 8 pour l'autre, 7 neutres, 1 assassin.
// La clé (couleur des cartes non retournées) n'est envoyée qu'aux chefs espions, et à tous en fin de partie.
const TEAMS = ["rouge", "bleu"];
const other = (t) => (t === "rouge" ? "bleu" : "rouge");
const BOARD_SIZE = 25;
const FIRST_COUNT = 9;
const SECOND_COUNT = 8;
const NEUTRAL_COUNT = 7; // + 1 assassin
const MAX_COUNT = 9; // nombre annoncé : 0 à 9, ou -1 pour « illimité »
const CLUE_MIN = 2;
const CLUE_MAX = 24;
const CLUE_RE = /^\p{L}[\p{L}'-]*$/u; // un seul mot : lettres, tiret ou apostrophe internes

const ERRORS = {
  invalid: "Requête invalide.",
  not_host: "Seul l'hôte peut faire cela.",
  bad_phase: "Action impossible à cette étape de la partie.",
  chef_taken: "Cette équipe a déjà un chef espion.",
  not_your_turn: "Ce n'est pas à toi de jouer.",
  not_ready: "Il faut dans chaque équipe un chef espion et au moins un agent connectés.",
  bad_clue: "Indice refusé : un seul mot de 2 à 24 lettres, sans espace ni chiffre.",
  clue_on_board: "Indice refusé : ce mot ressemble trop à un mot encore visible sur le plateau.",
  already_revealed: "Cette carte est déjà retournée.",
  must_guess: "Retourne au moins une carte avant de passer la main.",
  rate_limited: "Doucement : réessaie dans un instant.",
};

// Parties d'un mot normalisé (« sous-marin » -> sous-marin, sous, marin).
const parts = (n) => [n, ...n.split(/[-' ]+/).filter((p) => p && p !== n)];
// Deux formes trop proches : identiques, ou l'une prolonge l'autre (pluriel, dérivé) dès 3 lettres.
const tooClose = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));

// Indice : { word, count } nettoyés, ou { error }. `visible` : mots du plateau encore non retournés.
function parseClue(d, visible) {
  const raw = d && typeof d.word === "string" ? clean(d.word, 60) : "";
  const word = raw.replace(/\s+/g, " ").trim();
  if (word.length < CLUE_MIN || word.length > CLUE_MAX || !CLUE_RE.test(word)) return { error: "bad_clue" };
  const count = d.count;
  if (!Number.isInteger(count) || count < -1 || count > MAX_COUNT) return { error: "invalid" };
  const mine = parts(normalizeWord(word));
  for (const v of visible) {
    const theirs = parts(normalizeWord(v));
    if (mine.some((a) => theirs.some((b) => tooClose(a, b)))) return { error: "clue_on_board" };
  }
  return { word, count };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 25 mots tirés sans remise dans `used` (remise à zéro quand il n'en reste pas assez), couleurs mélangées.
function makeBoard(starting, used, words = MOTS) {
  let pool = words.filter((w) => !used.has(w));
  if (pool.length < BOARD_SIZE) {
    used.clear();
    pool = words.slice();
  }
  const picked = shuffle(pool).slice(0, BOARD_SIZE);
  picked.forEach((w) => used.add(w));
  const colors = [
    ...Array(FIRST_COUNT).fill(starting),
    ...Array(SECOND_COUNT).fill(other(starting)),
    ...Array(NEUTRAL_COUNT).fill("neutre"),
    "assassin",
  ];
  shuffle(colors);
  return picked.map((word, i) => ({ word, color: colors[i], revealed: false, by: null }));
}

function createSpyNames(io, results, opts = {}) {
  function initState(room) {
    const st = room.state;
    if (!st.phase) {
      st.phase = "lobby"; // lobby | clue | guess | over
      st.roles = Object.create(null); // pid -> { team, chef }
      st.board = [];
      st.used = new Set();
      st.starting = null;
      st.turn = null;
      st.clue = null; // { word, count }
      st.guessesLeft = null; // null = illimité
      st.guessed = 0; // cartes retournées pendant le tour en cours
      st.history = []; // [{ team, word, count, guesses: [{ word, color }] }]
      st.pointers = Object.create(null); // pid -> index de carte montrée par un agent
      st.winner = null;
      st.reason = null; // cartes | assassin
      st.wins = { rouge: 0, bleu: 0 };
    }
    return st;
  }

  const inGame = (st) => st.phase === "clue" || st.phase === "guess";

  const reg = createRoomRegistry(io, {
    prefix: "sn",
    maxPlayers: MAX_SPYNAMES_PLAYERS,
    ipLimiter: opts.ipLimiter, // tests : limiteurs par IP surchargeables
    maxRoomsPerIp: opts.maxRoomsPerIp,
    inGame: (room) => inGame(initState(room)),
    canJoin: (room) => (inGame(initState(room)) ? { code: "game_in_progress" } : null),
    onJoin: (room) => {
      initState(room);
    },
    // Agent en période de grâce : son doigt disparaît du plateau des autres.
    onDisconnect: (room, player) => {
      const st = initState(room);
      if (Number.isInteger(st.pointers[player.pid])) {
        delete st.pointers[player.pid];
        broadcast(room);
      }
    },
    onRemove: (room, player) => {
      if (room.players.length === 0) return;
      const st = initState(room);
      delete st.roles[player.pid];
      delete st.pointers[player.pid];
      if (inGame(st)) repairTeams(room);
      broadcast(room);
    },
    snapshotFor: (room, player) => viewFor(room, player),
  });

  const roleOf = (st, pid) => st.roles[pid] || null;
  const members = (room, team) => room.players.filter((p) => {
    const r = room.state.roles[p.pid];
    return r && r.team === team;
  });
  const remaining = (st, team) => st.board.filter((c) => c.color === team && !c.revealed).length;
  const total = (st, team) => st.board.filter((c) => c.color === team).length;

  // Joueur retiré en pleine partie : l'équipe sans chef en reçoit un (premier agent, connecté de préférence) ;
  // une équipe sans chef ni agent ne peut plus jouer : partie interrompue, retour au salon.
  function repairTeams(room) {
    const st = room.state;
    for (const team of TEAMS) {
      const list = members(room, team);
      if (list.length && !list.some((p) => st.roles[p.pid].chef)) {
        const next = list.find((p) => p.connected) || list[0];
        st.roles[next.pid].chef = true;
        delete st.pointers[next.pid];
        reg.toRoom(room, "notice", { message: `${next.username} devient chef espion de l'équipe ${team}.` });
      }
    }
    const broken = TEAMS.some((team) => {
      const list = members(room, team);
      return !list.some((p) => st.roles[p.pid].chef) || !list.some((p) => !st.roles[p.pid].chef);
    });
    if (broken) {
      st.phase = "lobby";
      st.pointers = Object.create(null);
      reg.toRoom(room, "notice", { message: "Partie interrompue : une équipe n'a plus assez de joueurs." });
    }
  }

  function publicRoles(room) {
    const out = Object.create(null);
    for (const p of room.players) {
      const r = room.state.roles[p.pid];
      if (r) out[p.pid] = { team: r.team, chef: r.chef };
    }
    return out;
  }

  function publicPointers(room) {
    const out = Object.create(null);
    for (const p of room.players) {
      const i = room.state.pointers[p.pid];
      if (Number.isInteger(i)) out[p.pid] = i;
    }
    return out;
  }

  // Vue d'un joueur : la couleur d'une carte non retournée n'est visible que du chef espion (ou de tous à la fin).
  function viewFor(room, player) {
    const st = initState(room);
    const role = roleOf(st, player.pid);
    const seesKey = st.phase === "over" || !!(role && role.chef);
    const view = {
      phase: st.phase,
      roles: publicRoles(room),
      wins: st.wins,
    };
    if (st.phase === "lobby") return view;
    view.board = st.board.map((c) => ({
      word: c.word,
      revealed: c.revealed,
      color: c.revealed || seesKey ? c.color : null,
      by: c.by,
    }));
    view.starting = st.starting;
    view.turn = st.turn;
    view.clue = st.clue;
    view.guessesLeft = st.guessesLeft;
    view.guessed = st.guessed;
    view.history = st.history;
    view.pointers = publicPointers(room);
    view.remaining = { rouge: remaining(st, "rouge"), bleu: remaining(st, "bleu") };
    view.total = { rouge: total(st, "rouge"), bleu: total(st, "bleu") };
    if (st.phase === "over") {
      view.winner = st.winner;
      view.reason = st.reason;
    }
    return view;
  }

  function broadcast(room) {
    for (const p of room.players) if (p.connected) reg.toPlayer(p, "state", viewFor(room, p));
  }

  // Équipes au hasard parmi les joueurs connectés : équilibrées, un chef par équipe.
  function shuffleTeams(room) {
    const st = room.state;
    st.roles = Object.create(null);
    const list = shuffle(reg.connected(room).slice());
    const first = crypto.randomInt(2) === 0 ? "rouge" : "bleu";
    list.forEach((p, i) => {
      const team = i % 2 === 0 ? first : other(first);
      st.roles[p.pid] = { team, chef: i < 2 };
    });
  }

  // Joueurs connectés sans équipe : agents de l'équipe la moins nombreuse.
  function assignMissing(room) {
    const st = room.state;
    for (const p of reg.connected(room)) {
      if (st.roles[p.pid]) continue;
      const r = members(room, "rouge").length;
      const b = members(room, "bleu").length;
      st.roles[p.pid] = { team: r <= b ? "rouge" : "bleu", chef: false };
    }
  }

  function ready(room) {
    const st = room.state;
    return TEAMS.every((team) => {
      const list = members(room, team).filter((p) => p.connected);
      return list.some((p) => st.roles[p.pid].chef) && list.some((p) => !st.roles[p.pid].chef);
    });
  }

  function startGame(room) {
    const st = room.state;
    st.starting = crypto.randomInt(2) === 0 ? "rouge" : "bleu";
    st.turn = st.starting;
    st.board = makeBoard(st.starting, st.used, opts.words);
    st.phase = "clue";
    st.clue = null;
    st.guessesLeft = null;
    st.guessed = 0;
    st.history = [];
    st.pointers = Object.create(null);
    st.winner = null;
    st.reason = null;
  }

  function endTurn(room) {
    const st = room.state;
    st.turn = other(st.turn);
    st.phase = "clue";
    st.clue = null;
    st.guessesLeft = null;
    st.guessed = 0;
    st.pointers = Object.create(null);
  }

  function finish(room, winner, reason) {
    const st = room.state;
    st.phase = "over";
    st.winner = winner;
    st.reason = reason;
    st.wins[winner] += 1;
    st.pointers = Object.create(null);
    recordResults(room);
  }

  // Une ligne par compte (au moins 2 comptes distincts) : score = cartes trouvées par son équipe.
  function recordResults(room) {
    if (!results || typeof results.record !== "function") return;
    const st = room.state;
    const players = room.players.filter((p) => st.roles[p.pid]);
    if (!hasDistinctAccounts(players)) return;
    const identities = new Set(players.map((p) => p.userId || p.pid)).size;
    const seen = new Set();
    for (const p of players) {
      if (!p.userId || seen.has(p.userId)) continue;
      seen.add(p.userId);
      const r = st.roles[p.pid];
      results.record({
        userId: p.userId,
        game: "spy-names",
        score: total(st, r.team) - remaining(st, r.team),
        won: r.team === st.winner,
        rounds: 1,
        meta: { equipe: r.team, chef: r.chef, issue: st.reason, players: identities },
      });
    }
  }

  function reveal(room, team, index) {
    const st = room.state;
    const card = st.board[index];
    card.revealed = true;
    card.by = team;
    st.guessed += 1;
    const last = st.history[st.history.length - 1];
    if (last) last.guesses.push({ word: card.word, color: card.color });
    for (const pid of Object.keys(st.pointers)) if (st.pointers[pid] === index) delete st.pointers[pid];

    if (card.color === "assassin") return finish(room, other(team), "assassin");
    if (card.color !== "neutre" && remaining(st, card.color) === 0) return finish(room, card.color, "cartes");
    if (card.color !== team) return endTurn(room);
    if (st.guessesLeft !== null) {
      st.guessesLeft -= 1;
      if (st.guessesLeft <= 0) endTurn(room);
    }
  }

  function register(socket) {
    reg.register(socket);
    const allow = createRateLimiter({ capacity: 10, perSecond: 4 });
    const fail = (code) => socket.emit("sn:error", { code, message: ERRORS[code] || ERRORS.invalid });

    // Contexte commun : salle du socket, état initialisé, limiteur, hôte éventuellement exigé.
    const ctx = (needHost) => {
      const cur = reg.bySocket(socket);
      if (!cur) return null;
      if (!allow()) {
        fail("rate_limited");
        return null;
      }
      const st = initState(cur.room);
      if (needHost && cur.room.hostPid !== cur.player.pid) {
        fail("not_host");
        return null;
      }
      return { room: cur.room, player: cur.player, st, role: roleOf(st, cur.player.pid) };
    };
    // Agent (pas chef) de l'équipe dont c'est le tour, en phase de devinette.
    const agentCtx = () => {
      const c = ctx(false);
      if (!c) return null;
      if (c.st.phase !== "guess") {
        fail("bad_phase");
        return null;
      }
      if (!c.role || c.role.chef || c.role.team !== c.st.turn) {
        fail("not_your_turn");
        return null;
      }
      return c;
    };
    const cardIndex = (data, st) => {
      const i = data && typeof data === "object" ? data.index : undefined;
      return Number.isInteger(i) && i >= 0 && i < st.board.length ? i : -1;
    };

    socket.on("sn:team", (data) => {
      const c = ctx(false);
      if (!c) return;
      if (c.st.phase !== "lobby") return fail("bad_phase");
      const d = data && typeof data === "object" ? data : {};
      if (d.team === null) {
        delete c.st.roles[c.player.pid];
        return broadcast(c.room);
      }
      if (!TEAMS.includes(d.team) || typeof d.chef !== "boolean") return fail("invalid");
      if (d.chef) {
        const taken = members(c.room, d.team).some((p) => p.pid !== c.player.pid && c.st.roles[p.pid].chef);
        if (taken) return fail("chef_taken");
      }
      c.st.roles[c.player.pid] = { team: d.team, chef: d.chef };
      broadcast(c.room);
    });

    socket.on("sn:shuffle", () => {
      const c = ctx(true);
      if (!c) return;
      if (c.st.phase !== "lobby") return fail("bad_phase");
      shuffleTeams(c.room);
      broadcast(c.room);
    });

    socket.on("sn:start", () => {
      const c = ctx(true);
      if (!c) return;
      if (inGame(c.st)) return fail("bad_phase");
      assignMissing(c.room);
      if (!ready(c.room)) {
        broadcast(c.room); // les joueurs placés d'office apparaissent quand même dans leur équipe
        return fail("not_ready");
      }
      startGame(c.room);
      broadcast(c.room);
    });

    socket.on("sn:lobby", () => {
      const c = ctx(true);
      if (!c) return;
      if (c.st.phase !== "over") return fail("bad_phase");
      c.st.phase = "lobby";
      broadcast(c.room);
    });

    socket.on("sn:clue", (data) => {
      const c = ctx(false);
      if (!c) return;
      if (c.st.phase !== "clue") return fail("bad_phase");
      if (!c.role || !c.role.chef || c.role.team !== c.st.turn) return fail("not_your_turn");
      const visible = c.st.board.filter((card) => !card.revealed).map((card) => card.word);
      const clue = parseClue(data && typeof data === "object" ? data : {}, visible);
      if (clue.error) return fail(clue.error);
      c.st.clue = { word: clue.word, count: clue.count };
      c.st.guessesLeft = clue.count >= 1 ? clue.count + 1 : null; // 0 ou illimité : pas de plafond
      c.st.guessed = 0;
      c.st.history.push({ team: c.st.turn, word: clue.word, count: clue.count, guesses: [] });
      c.st.phase = "guess";
      broadcast(c.room);
    });

    socket.on("sn:point", (data) => {
      const c = agentCtx();
      if (!c) return;
      const d = data && typeof data === "object" ? data : {};
      if (d.index === null) {
        delete c.st.pointers[c.player.pid];
        return broadcast(c.room);
      }
      const i = cardIndex(d, c.st);
      if (i < 0) return fail("invalid");
      if (c.st.board[i].revealed) return fail("already_revealed");
      c.st.pointers[c.player.pid] = i; // pas de bascule : le client envoie null pour retirer son doigt
      broadcast(c.room);
    });

    socket.on("sn:reveal", (data) => {
      const c = agentCtx();
      if (!c) return;
      const i = cardIndex(data, c.st);
      if (i < 0) return fail("invalid");
      if (c.st.board[i].revealed) return fail("already_revealed");
      reveal(c.room, c.role.team, i);
      broadcast(c.room);
    });

    socket.on("sn:end_turn", () => {
      const c = agentCtx();
      if (!c) return;
      if (c.st.guessed < 1) return fail("must_guess");
      endTurn(c.room);
      broadcast(c.room);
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

module.exports = { createSpyNames, parseClue, makeBoard, TEAMS, BOARD_SIZE };
