// Faux Supabase en mémoire pour le sudoku : filtre vraiment sur les colonnes et impose l'index unique partiel.
const { randomUUID } = require("node:crypto");

function createFakeSupabase({ users = {}, names = {} } = {}) {
  const tables = { sudoku_games: [], game_results: [], profiles: Object.entries(names).map(([id, username]) => ({ id, username })) };
  const state = { fail: false, dropReply: 0, delay: 0, log: [], rpc: [] };
  const DEFAULTS = () => ({
    id: randomUUID(), status: "in_progress", rev: 0, last_op: null, wrong_seen: [], hinted: [], mistakes: 0, elapsed_s: 0,
    running: false, score: null, timed: false, started_at: new Date().toISOString(), finished_at: null,
  });
  function from(table) {
    const rows = tables[table];
    const q = { op: "select", filters: [], patch: null, limit: Infinity, single: false };
    async function run() {
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      if (state.fail) return { data: null, error: { message: "panne", code: "XX000" } };
      const match = (r) => q.filters.every(([k, v]) => r[k] === v);
      let out;
      if (q.op === "insert") {
        if (state.failInsert && table === "sudoku_games") return { data: null, error: { message: "panne", code: "XX000" } };
        const row = { ...(table === "sudoku_games" ? DEFAULTS() : { id: rows.length + 1 }), ...structuredClone(q.patch) };
        if (table === "sudoku_games" && rows.some((r) => r.user_id === row.user_id && r.difficulty === row.difficulty && r.status === "in_progress")) {
          return { data: null, error: { message: "duplicate key", code: "23505" } };
        }
        rows.push(row);
        out = [row];
      } else if (q.op === "update") {
        out = rows.filter(match);
        out.forEach((r) => Object.assign(r, structuredClone(q.patch)));
      } else out = rows.filter(match).slice(0, q.limit);
      state.log.push({ table, op: q.op });
      if (state.dropReply > 0 && q.op === "update") { state.dropReply--; throw new Error("délai dépassé"); }
      const data = structuredClone(out);
      return { data: q.single ? data[0] || null : data, error: null };
    }
    const b = {
      select: () => b,
      insert: (row) => { q.op = "insert"; q.patch = row; return b; },
      update: (patch) => { q.op = "update"; q.patch = patch; return b; },
      eq: (k, v) => { q.filters.push([k, v]); return b; },
      ilike: (k, v) => { q.filters.push([k, v]); return b; },
      limit: (n) => { q.limit = n; return b; },
      abortSignal: () => b,
      maybeSingle: () => { q.single = true; return b; },
      then: (ok, ko) => run().then(ok, ko),
    };
    return b;
  }
  // Même règle que docs/sql/0003-sudoku.sql (SQL vérifié à part sur Postgres).
  function rpc(name, { p_difficulte, p_limite, p_decalage, p_user }) {
    state.rpc.push({ name, p_difficulte, p_limite, p_decalage, p_user });
    const by = new Map();
    for (const g of tables.sudoku_games) {
      if ((p_difficulte && g.difficulty !== p_difficulte) || (g.status !== "done" && g.cells === g.puzzle)) continue;
      const a = by.get(g.user_id) || { points: 0, finies: 0, temps: { facile: null, moyen: null, difficile: null } };
      if (g.status === "done") { a.points += g.score; a.finies++; }
      if (g.timed) a.temps[g.difficulty] = Math.min(a.temps[g.difficulty] ?? Infinity, g.elapsed_s);
      by.set(g.user_id, a);
    }
    const list = [...by].sort((a, b) => b[1].points - a[1].points || b[1].finies - a[1].finies || (a[0] < b[0] ? -1 : 1));
    const lines = list.map(([id, a], i) => ({
      id, ligne: { ...a, pos: i + 1, pseudo: names[id] || "Joueur", rang: 1 + list.filter(([, x]) => x.points > a.points || (x.points === a.points && x.finies > a.finies)).length },
    }));
    const res = state.fail ? { data: null, error: { message: "panne" } } : {
      error: null,
      data: { total: lines.length, lignes: lines.slice(p_decalage, p_decalage + p_limite).map((l) => l.ligne), moi: lines.find((l) => l.id === p_user)?.ligne ?? null },
    };
    const b = { abortSignal: () => b, then: (ok, ko) => Promise.resolve(res).then(ok, ko) };
    return b;
  }
  return {
    tables, state, from, rpc,
    auth: {
      getUser: async (t) => (users[t] ? { data: { user: { id: users[t] } }, error: null } : { data: {}, error: { message: "bad" } }),
      admin: { deleteUser: async () => ({ error: null }) },
    },
  };
}

module.exports = { createFakeSupabase };
