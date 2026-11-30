// Plafond de connexions Socket.io par IP : simultanées et nouvelles par minute (déni de service, force brute par rafales).
const { createKeyedLimiter, requestIp, wideKey } = require("./util");
const { CONN_IP_MAX, CONN_IP_PER_MIN } = require("../config");

const WIDE = 10; // un /48 IPv6 (beaucoup de /64) a droit à 10 fois le plafond d'une adresse

// allow(req) : à appeler dans allowRequest. Le refus a lieu avant toute allocation et ne consomme rien : un client refusé
// qui réessaie n'use pas le quota des autres. watch(io) : compte les connexions réelles d'Engine.IO.
// Adresse incertaine (proxy commun à tous) : aucun plafond.
function createConnectionLimiter({ max = CONN_IP_MAX, perMin = CONN_IP_PER_MIN, resolve = requestIp } = {}) {
  const open = new Map(); // clé -> connexions ouvertes
  const perAddress = createKeyedLimiter({ max: perMin, windowMs: 60 * 1000 });
  const perNetwork = createKeyedLimiter({ max: perMin * WIDE, windowMs: 60 * 1000 });
  const keysOf = (ip) => [ip, wideKey(ip)].filter(Boolean);
  const count = (key) => open.get(key) || 0;

  function allow(req) {
    const sid = req._query ? req._query.sid : new URL(req.url, "http://x").searchParams.get("sid");
    if (sid) return true; // suite d'une connexion déjà comptée (polling, passage en websocket)
    const { ip, sure } = resolve(req.headers, req.socket && req.socket.remoteAddress);
    if (!sure) return true;
    const wide = wideKey(ip);
    if (count(ip) >= max || (wide && count(wide) >= max * WIDE)) return false;
    if (wide && !perNetwork(wide)) return false;
    return perAddress(ip);
  }

  function watch(io) {
    io.engine.on("connection", (conn) => {
      const { ip, sure } = resolve(conn.request.headers, conn.remoteAddress);
      if (!sure) return;
      const keys = keysOf(ip);
      for (const k of keys) open.set(k, count(k) + 1);
      conn.once("close", () => {
        for (const k of keys) {
          if (count(k) > 1) open.set(k, count(k) - 1);
          else open.delete(k);
        }
      });
    });
  }

  return { allow, watch, count };
}

// Client qui reste connecté mais ne lit plus : ses messages s'empilent en mémoire. Au-delà de `max` octets en attente
// à deux contrôles de suite (ou de 3 x `max` d'un coup), il est coupé ; un joueur réel se reconnecte et reprend sa place.
const poids = (d) => (typeof d === "string" ? d.length : (d && d.byteLength) || 0);
function enAttente(conn) {
  let n = 0;
  for (const p of conn.writeBuffer || []) n += poids(p.data);
  const ws = conn.transport && conn.transport.socket;
  return n + ((ws && ws.bufferedAmount) || 0);
}
function watchBacklog(io, { max = 1024 * 1024, everyMs = 5000 } = {}) {
  const lents = new WeakSet();
  const timer = setInterval(() => {
    // Connexions Engine.IO, pas io.sockets : un client peut quitter le namespace en gardant sa connexion (et ses tampons).
    for (const conn of Object.values(io.engine.clients)) {
      const n = enAttente(conn);
      if (n <= max) { lents.delete(conn); continue; }
      if (n <= 3 * max && !lents.has(conn)) { lents.add(conn); continue; }
      const ws = conn.transport && conn.transport.socket;
      if (ws && typeof ws.terminate === "function") ws.terminate(); // une fermeture polie attendrait que tout soit lu
      conn.close(true);
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { watchBacklog, createConnectionLimiter };
