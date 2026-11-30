const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const { PORT, IS_PROD, isOriginAllowed, MAX_BUFFER_BYTES } = require("./config");
const { createRateLimiter, createKeyedLimiter, httpIp } = require("./lib/util");
const { ytSearchHandler } = require("./lib/ytSearch");
const { getSupabase } = require("./lib/supabase");
const { authMiddleware, announceAuth, registerAccount } = require("./lib/auth");
const { createResults } = require("./lib/results");
const { createConnectionLimiter, watchBacklog } = require("./lib/connexions");
const { forgetPseudos } = require("./lib/pseudos");
const { createImposteur } = require("./games/imposteur");
const { createKaraoke } = require("./games/karaoke");
const { createGribouille } = require("./games/gribouille");
const { createPetitBac } = require("./games/petit-bac");
const { createSpyNames } = require("./games/spy-names");
const { createSudoku } = require("./games/sudoku");
const { createPuzzle } = require("./games/puzzle");

const app = express();
app.disable("x-powered-by");
// Ce serveur ne rend aucune page : rien à charger, rien à encadrer, rien à deviner sur le type des réponses.
app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  if (IS_PROD) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});
const server = http.createServer(app);
const connections = createConnectionLimiter();
const io = new Server(server, {
  maxHttpBufferSize: MAX_BUFFER_BYTES,
  serveClient: false, // le client vient du CDN (SRI) : inutile d'exposer /socket.io/socket.io.js et ses sources
  // Filtre aussi le transport websocket (l'option cors ne couvre que les requêtes HTTP).
  allowRequest: (req, cb) => cb(null, isOriginAllowed(req.headers.origin) && connections.allow(req)),
  cors: {
    origin: (origin, cb) => cb(null, isOriginAllowed(origin)),
    methods: ["GET", "POST"],
  },
});

connections.watch(io);
watchBacklog(io);

app.get("/", (req, res) => res.send("Backend is alive!"));
app.get("/yt-search", ytSearchHandler());

// Vérifie vraiment Supabase (utile au keep-alive). Résultat mis en cache 30 s, limite par IP.
const allowHealth = createKeyedLimiter({ max: 30, windowMs: 60 * 1000 });
let healthCache = null; // { at, status, body }
app.get("/health", async (req, res) => {
  if (!allowHealth(httpIp(req))) return res.status(429).json({ ok: false });
  if (healthCache && Date.now() - healthCache.at < 30000) return res.status(healthCache.status).json(healthCache.body);
  const done = (status, body) => {
    healthCache = { at: Date.now(), status, body };
    res.status(status).json(body);
  };
  const supabase = getSupabase();
  if (!supabase) return done(503, { ok: false });
  try {
    const { error } = await supabase
      .from("profiles")
      .select("id", { head: true, count: "exact" })
      .limit(1)
      .abortSignal(AbortSignal.timeout(5000));
    if (error) throw error;
    done(200, { ok: true });
  } catch {
    done(503, { ok: false });
  }
});

// Dernier recours : jamais de pile ni de message interne dans une réponse.
app.use((req, res) => res.status(404).json({ error: "not_found" }));
app.use((err, req, res, _next) => {
  if (res.headersSent) return res.destroy();
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({ error: "error" });
});

io.use(authMiddleware());

const results = createResults();
const imposteur = createImposteur(io, results);
const karaoke = createKaraoke(io, results);
const gribouille = createGribouille(io, results);
const petitBac = createPetitBac(io, results);
const spyNames = createSpyNames(io, results);
const sudoku = createSudoku(io, results);
const puzzle = createPuzzle(io, results);
// Logs de connexion seulement quand le serveur est lancé directement (pas sous node --test).
const MAX_DROPPED = 600; // messages refusés en une minute
const verbose = require.main === module;

io.on("connection", (socket) => {
  if (verbose) console.log("✅ Un joueur s'est connecté :", socket.id);

  // Anti-flood : au-delà du quota, les messages du socket sont ignorés.
  const allow = createRateLimiter({ capacity: 30, perSecond: 15 });
  socket.on("error", () => {}); // évite le log « Missing error handler » sur rate_limited
  // Un client qui insiste très au-delà du quota (jamais le cas en jeu) est déconnecté.
  let dropped = 0;
  let droppedSince = 0;
  socket.use((packet, next) => {
    if (allow()) return next();
    if (Date.now() - droppedSince > 60 * 1000) { droppedSince = Date.now(); dropped = 0; }
    if (++dropped >= MAX_DROPPED) return socket.disconnect(true);
    next(new Error("rate_limited"));
  });

  announceAuth(socket);
  registerAccount(socket, undefined, (uid) => {
    // Compte supprimé : plus aucun socket du compte ne garde l'identité (ni les joueurs en salle).
    for (const s of io.sockets.sockets.values()) if (s.data.userId === uid) s.data.userId = null;
    forgetPseudos(); // son pseudo redevient libre
    imposteur.forgetUser(uid);
    karaoke.forgetUser(uid);
    gribouille.forgetUser(uid);
    petitBac.forgetUser(uid);
    spyNames.forgetUser(uid);
    sudoku.forgetUser(uid);
    puzzle.forgetUser(uid);
  });
  results.registerLyrics(socket);
  results.registerSolo(socket);
  imposteur.register(socket);
  karaoke.register(socket);
  gribouille.register(socket);
  petitBac.register(socket);
  spyNames.register(socket);
  sudoku.register(socket);
  puzzle.register(socket);

  socket.on("disconnect", () => {
    imposteur.onDisconnect(socket);
    karaoke.onDisconnect(socket);
    gribouille.onDisconnect(socket);
    petitBac.onDisconnect(socket);
    spyNames.onDisconnect(socket);
    puzzle.onDisconnect(socket);
    if (verbose) console.log("❌ Un joueur s'est déconnecté :", socket.id);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`🚀 Serveur WebSocket lancé sur http://localhost:${PORT}`);
  });
}

module.exports = { server, io, resetHealthCache: () => { healthCache = null; } };
