// Garde-fous de sécurité : publication, CSP, secrets, XSS, force brute.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const http = require("http");
const { execFileSync } = require("child_process");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const { createRoomRegistry } = require("../lib/rooms");
const { createKeyedLimiter, ipKey, wideKey, requestIp } = require("../lib/util");
const { createConnectionLimiter, watchBacklog } = require("../lib/connexions");

const ROOT = path.join(__dirname, "../..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const FRONT_JS = fs.readdirSync(path.join(ROOT, "javascript")).filter((f) => f.endsWith(".js"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- Publication et secrets ---------- */
test("netlify : seul le front est publié, en-têtes présents", () => {
  const t = read("netlify.toml");
  assert.match(t, /publish = "dist"/);
  assert.match(t, /cp -r index\.html javascript styles images dist\//);
  for (const h of ['X-Frame-Options = "DENY"', 'X-Content-Type-Options = "nosniff"', "Strict-Transport-Security", "Permissions-Policy"]) assert.ok(t.includes(h), h);
  const scripts = t.match(/script-src ([^;]+);/)[1];
  assert.doesNotMatch(scripts, /unsafe-inline|unsafe-eval|\*|data:|https:\s/);
  assert.match(t, /default-src 'none'/);
  assert.match(t, /frame-ancestors 'none'/);
  assert.match(t, /base-uri 'none'/);
});

test("index.html : aucun script ni gestionnaire inline, scripts externes figés (SRI) et autorisés par la CSP", () => {
  const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  const csp = read("netlify.toml");
  for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) {
    const src = (tag.match(/src="([^"]+)"/) || [])[1];
    assert.ok(src, `script inline : ${tag}`);
    if (!/^https:/.test(src)) continue;
    assert.match(tag, /integrity="sha384-/);
    assert.ok(csp.includes(src), `absent de la CSP : ${src}`);
  }
});

test("chaque bouton data-kk-action a son action", () => {
  const kk = read("javascript/karaoke.js");
  const actions = [...read("index.html").matchAll(/data-kk-action="(\w+)"/g)].map((m) => m[1]);
  assert.ok(actions.length >= 18);
  for (const a of new Set(actions)) {
    assert.match(kk, new RegExp(`^  ${a}: \\(`, "m"), a);
    assert.match(kk, new RegExp(`^window\\.${a} = `, "m"), a);
  }
});

const SECRETS = /sb_secret_[\w-]{8,}|eyJ[\w-]{15,}\.eyJ[\w-]{15,}|sbp_[a-f0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|discord(?:app)?\.com\/api\/webhooks\/\d+|-----BEGIN [A-Z ]*PRIVATE KEY|postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@|service_role/;
test("front : aucun secret", () => {
  for (const f of ["index.html", ...FRONT_JS.map((f) => `javascript/${f}`)]) assert.doesNotMatch(read(f), SECRETS, f);
});

test("git : aucun .env ni secret suivi, .env ignoré", (t) => {
  const git = (...a) => execFileSync("git", ["-C", ROOT, ...a], { encoding: "utf8" });
  let files;
  try { files = git("ls-files").split("\n").filter(Boolean); } catch { return t.skip("git absent"); }
  assert.deepEqual(files.filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !f.endsWith(".env.example")), []);
  assert.deepEqual(files.filter((f) => /\.(pem|key|p12|pfx)$/.test(f)), []);
  for (const f of ["backend/.env", ".env", "backend/.env.local", "backend/.env.production"]) git("check-ignore", "-q", f); // échoue si non ignoré
  const vals = read("backend/.env.example").split("\n").filter((l) => /KEY=/.test(l));
  assert.ok(vals.every((l) => /KEY=\s*$/.test(l)), "valeur dans .env.example");
});

test(".env local : lisible par son propriétaire seul", (t) => {
  const f = path.join(ROOT, "backend/.env");
  if (process.platform === "win32" || !fs.existsSync(f)) return t.skip("pas de .env");
  assert.equal(fs.statSync(f).mode & 0o077, 0, "faire : chmod 600 backend/.env");
});

test("client : aucun HTML construit en texte", () => {
  for (const f of FRONT_JS) {
    const code = read(`javascript/${f}`).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`])\/\/.*$/gm, "$1");
    const hits = code.match(/\.(innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML|document\.write|\beval\(|new Function/g) || [];
    assert.deepEqual(hits, f === "account.js" ? [".innerHTML ="] : [], f); // account.js : gabarits SVG constants
  }
});

/* ---------- Client exécuté : granUI.el et granAuth ---------- */
function loadUi() {
  const mk = (tag) => ({ tag, attrs: {}, on: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.on[k] = f; }, append() {} });
  const ctx = { document: { createElement: mk, createTextNode: String, baseURI: "https://granjow.netlify.app/", addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] }, window: { addEventListener() {} }, matchMedia: () => ({ matches: false }), Node: class {}, URL, console };
  vm.createContext(ctx);
  vm.runInContext(`${read("javascript/ui.js")}\n;globalThis.granUI = granUI;`, ctx);
  return ctx.granUI;
}
test("granUI.el : gestionnaires en texte, srcdoc et adresses exécutables refusés", () => {
  const { el } = loadUi();
  for (const url of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "data:text/html,<script>1</script>", "vbscript:x", "blob:https://x/1"]) {
    assert.equal(el("a", { href: url }).attrs.href, undefined, url);
    assert.equal(el("iframe", { src: url }).attrs.src, undefined, url);
  }
  assert.equal(el("a", { onclick: "alert(1)" }).attrs.onclick, undefined);
  assert.equal(el("iframe", { srcdoc: "<b>" }).attrs.srcdoc, undefined);
  for (const url of ["#/profil", "https://cdn.discordapp.com/a.png", "styles/base.css"]) assert.equal(el("a", { href: url }).attrs.href, url);
  assert.equal(el("button", { onclick: () => {} }).on.click instanceof Function, true);
});

function loadAuth({ href = "https://granjow.netlify.app/", stored = {}, session = null, bloque = false, plein = false } = {}) {
  const data = { ...stored };
  const api = { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { if (plein) throw new Error("quota"); data[k] = String(v); }, removeItem: (k) => { delete data[k]; } };
  const jeter = () => { throw new Error("bloqué"); };
  const localStorage = bloque
    ? { getItem: jeter, setItem: jeter, removeItem: jeter }
    : new Proxy(data, { get: (o, k) => api[k] || o[k], ownKeys: (o) => Reflect.ownKeys(o) });
  const out = { toasts: [], data };
  const location = { href, origin: new URL(href).origin, pathname: new URL(href).pathname };
  const ctx = {
    GRAN_BACKEND: "x", GRAN_SUPABASE_URL: "x", GRAN_SUPABASE_KEY: "x", localStorage, location, URL, URLSearchParams, console, setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; },
    history: { state: { gi: 3 }, replaceState: (s, _t, u) => { out.state = s; out.url = u; } },
    granUI: { toast: (m) => out.toasts.push(m) },
    io: () => ({ on() {}, connect() {}, connected: false }),
  };
  ctx.window = { supabase: { createClient: (_u, _k, o) => { out.options = o.auth; return { auth: { onAuthStateChange: (cb) => { out.cb = cb; }, getSession: async () => ({ data: { session } }) } }; } } };
  vm.createContext(ctx);
  vm.runInContext(`${read("javascript/auth.js")}\n;globalThis.granAuth = granAuth;`, ctx);
  out.auth = ctx.granAuth;
  return out;
}
test("auth : PKCE, jetons Discord jamais stockés ni gardés en mémoire", async () => {
  const vieux = JSON.stringify({ access_token: "A", provider_token: "D", provider_refresh_token: "R" });
  const a = loadAuth({ stored: { "sb-x-auth-token": vieux, autre: vieux }, session: { access_token: "A", provider_token: "D", user: { id: "u" } } });
  assert.equal(a.options.flowType, "pkce");
  assert.doesNotMatch(a.data["sb-x-auth-token"], /provider/); // purge d'une session existante
  assert.match(a.data["sb-x-auth-token"], /access_token/);
  assert.equal(a.data.autre, vieux);
  a.options.storage.setItem("sb-x-auth-token", JSON.stringify({ access_token: "B", provider_token: "D", provider_refresh_token: "R" }));
  assert.equal(a.data["sb-x-auth-token"], '{"access_token":"B"}');
  a.options.storage.setItem("v", '"verifier/PKCE"');
  assert.equal(a.options.storage.getItem("v"), '"verifier/PKCE"');
  a.options.storage.setItem("v2", "chaine-brute");
  assert.equal(a.options.storage.getItem("v2"), "chaine-brute");
  a.options.storage.removeItem("v");
  assert.equal(a.options.storage.getItem("v"), null);
  await wait(10);
  assert.equal(a.auth.session().provider_token, undefined);
  assert.equal(a.auth.session().access_token, "A");
});
test("auth : localStorage bloqué, la session reste en mémoire", () => {
  const { options: { storage } } = loadAuth({ bloque: true });
  storage.setItem("k", '{"a":1,"provider_token":"D"}');
  assert.equal(storage.getItem("k"), '{"a":1}');
  storage.removeItem("k");
  assert.equal(storage.getItem("k"), null);
});
test("auth : stockage plein, la session la plus récente l'emporte sur l'ancienne", () => {
  const a = loadAuth({ stored: { k: '{"v":"ancienne"}' }, plein: true });
  a.options.storage.setItem("k", '{"v":"nouvelle"}');
  assert.equal(a.options.storage.getItem("k"), '{"v":"nouvelle"}');
});
test("auth : codes, jetons et erreurs effacés de l'adresse", async () => {
  const B = "https://granjow.netlify.app/";
  const cas = [
    [`${B}?code=abc`, "/", /Connecte-toi/],
    [`${B}?code=abc&x=1#/profil`, "/?x=1#/profil", /Connecte-toi/],
    [`${B}#access_token=A&refresh_token=R&provider_token=D`, "/", /Connecte-toi/],
    [`${B}#error=access_denied&error_code=otp_expired`, "/", /expiré/],
    [`${B}?error=access_denied&error_code=x`, "/", /annulée/],
    [`${B}?error=x#/profil`, "/#/profil", /annulée/],
    [`${B}#/karaoke/BCDF`, undefined, null],
    [B, undefined, null],
  ];
  for (const [href, url, toast] of cas) {
    const a = loadAuth({ href });
    await wait(10);
    assert.equal(a.url, url, href);
    if (url !== undefined) assert.deepEqual({ ...a.state }, { gi: 3 });
    assert.equal(a.toasts.length, toast ? 1 : 0, href);
    if (toast) assert.match(a.toasts[0], toast);
  }
  const ok = loadAuth({ href: `${B}?code=abc`, session: { access_token: "A", user: { id: "u" } } });
  await wait(10);
  assert.equal(ok.url, "/");
  assert.equal(ok.toasts.length, 0);
});

/* ---------- Serveur : adresses ---------- */
test("IP : CF-Connecting-IP seulement sur Render, IPv6 regroupée par /64", () => {
  const h = { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1, 10.0.0.9" };
  assert.deepEqual(requestIp(h, "::1", { onRender: true, isProd: true }), { ip: "203.0.113.7", sure: true });
  assert.deepEqual(requestIp(h, "::1", { onRender: false, isProd: false }), { ip: "10.0.0.9", sure: true }); // en-tête falsifiable : ignoré
  assert.equal(requestIp({ "x-forwarded-for": "1.1.1.1" }, "::1", { onRender: true, isProd: true }).sure, false);
  assert.equal(requestIp({ "cf-connecting-ip": "pas une ip" }, "8.8.8.8", { onRender: true, isProd: true }).ip, "8.8.8.8");
  assert.equal(ipKey("::ffff:127.0.0.1"), "127.0.0.1");
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), ipKey("2001:0db8:0001:0002:bbbb:cccc:dddd:eeee"));
  assert.notEqual(ipKey("2001:db8:1:2::1"), ipKey("2001:db8:1:3::1"));
  assert.equal(wideKey(ipKey("2001:db8:1:2::1")), wideKey(ipKey("2001:db8:1:3::1")));
  assert.notEqual(wideKey(ipKey("2001:db8:1::1")), wideKey(ipKey("2001:db8:2::1")));
  assert.equal(wideKey(ipKey("203.0.113.7")), null);
  assert.equal(ipKey("n'importe quoi"), null);
});

/* ---------- Serveur : force brute ---------- */
async function serveur(t, setup, limiter) {
  const server = http.createServer();
  const io = new Server(server, limiter ? { allowRequest: (req, cb) => cb(null, limiter.allow(req)) } : {});
  if (limiter) limiter.watch(io);
  const clients = [];
  const extra = setup(io);
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  t.after(() => { clients.forEach((c) => c.close()); if (extra && extra.dispose) extra.dispose(); io.close(); });
  return {
    extra,
    url,
    client: (ip = "9.9.9.9") => {
      const c = connect(`http://localhost:${server.address().port}`, { transports: ["websocket"], forceNew: true, reconnection: false, extraHeaders: { "x-forwarded-for": ip } });
      clients.push(c);
      return c;
    },
  };
}
const once = (c, ev) => new Promise((r) => c.once(ev, r));

test("codes de salle : au-delà du quota d'échecs, même un bon code est refusé ; les autres IP jouent", async (t) => {
  let resolutions = 0;
  const s = await serveur(t, (io) => {
    const reg = createRoomRegistry(io, {
      prefix: "tst",
      failLimiter: createKeyedLimiter({ max: 3, windowMs: 60000 }),
      resolveUsername: async (_s, username) => { resolutions++; return { username }; },
    });
    io.on("connection", (socket) => reg.register(socket));
    return reg;
  });
  const hote = s.client("8.8.8.8");
  await once(hote, "connect");
  hote.emit("tst:create", { username: "hote" });
  const { code } = await once(hote, "tst:joined");
  const faux = code === "BCDF" ? "BCDG" : "BCDF";
  const essai = (c, k) => { const p = Promise.race([once(c, "tst:error").then((e) => e.code), once(c, "tst:joined").then(() => "ok")]); c.emit("tst:join", { code: k, username: "x" }); return p; };

  const a = s.client();
  await once(a, "connect");
  const avant = resolutions;
  for (let i = 0; i < 3; i++) assert.equal(await essai(a, faux), "room_not_found");
  assert.equal(resolutions, avant); // deviner ne coûte aucune requête
  assert.equal(await essai(a, code), "rate_limited");
  const b = s.client(); // autre socket, même IP
  await once(b, "connect");
  assert.equal(await essai(b, code), "rate_limited");
  const autre = s.client("7.7.7.7");
  await once(autre, "connect");
  assert.equal(await essai(autre, code), "ok");
});

test("codes de salle : quota par socket, une nouvelle salle de classe n'est pas bloquée par un seul joueur", async (t) => {
  const s = await serveur(t, (io) => {
    const reg = createRoomRegistry(io, { prefix: "tst", maxSocketFails: 2, resolveUsername: async (_s, username) => ({ username }) });
    io.on("connection", (socket) => reg.register(socket));
    return reg;
  });
  const essai = (c) => { const p = once(c, "tst:error").then((e) => e.code); c.emit("tst:join", { code: "BCDF", username: "x" }); return p; };
  const a = s.client(); await once(a, "connect");
  assert.deepEqual([await essai(a), await essai(a), await essai(a)], ["room_not_found", "room_not_found", "rate_limited"]);
  const b = s.client(); await once(b, "connect"); // même IP
  assert.equal(await essai(b), "room_not_found");
});

const refuse = async (c) => assert.equal(await Promise.race([once(c, "connect_error").then(() => "refus"), once(c, "connect").then(() => "ok")]), "refus");
test("connexions : plafond par IP, refus sans allocation ni consommation, place libérée à la fermeture", async (t) => {
  const lim = createConnectionLimiter({ max: 2, perMin: 4 });
  const s = await serveur(t, () => null, lim);
  const [a, b] = [s.client(), s.client()];
  await Promise.all([once(a, "connect"), once(b, "connect")]);
  for (let i = 0; i < 10; i++) await refuse(s.client());
  // Handshakes polling abandonnés : refusés eux aussi, rien d'alloué.
  for (let i = 0; i < 5; i++) assert.equal((await fetch(`${s.url}/socket.io/?EIO=4&transport=polling`, { headers: { "x-forwarded-for": "9.9.9.9" } })).status, 403);
  assert.equal(lim.count("9.9.9.9"), 2);
  const autre = s.client("7.7.7.7");
  await once(autre, "connect");
  a.close();
  await wait(50);
  const d = s.client(); // les 15 refus n'ont pas consommé le quota par minute
  await once(d, "connect");
});

test("connexions : rafale refusée, polling puis websocket compté une fois, adresse incertaine jamais plafonnée", async (t) => {
  const s = await serveur(t, () => null, createConnectionLimiter({ max: 100, perMin: 2 }));
  const a = s.client(); await once(a, "connect"); a.close();
  const b = s.client(); await once(b, "connect"); b.close();
  await refuse(s.client());

  const lim = createConnectionLimiter({ max: 5, perMin: 5 });
  const p = await serveur(t, () => null, lim);
  const c = connect(p.url, { forceNew: true, reconnection: false, extraHeaders: { "x-forwarded-for": "5.5.5.5" } });
  t.after(() => c.close());
  await once(c, "connect");
  await wait(200);
  assert.equal(c.io.engine.transport.name, "websocket");
  assert.equal(lim.count("5.5.5.5"), 1);

  const libre = await serveur(t, () => null, createConnectionLimiter({ max: 1, perMin: 1, resolve: () => ({ ip: "x", sure: false }) }));
  const cs = [libre.client(), libre.client(), libre.client()];
  await Promise.all(cs.map((x) => once(x, "connect")));
});

test("serveur : en-têtes, pas de version, 404 et erreurs sans détail, client socket.io non servi, inondation déconnectée", async (t) => {
  const { server, io } = require("../server");
  await new Promise((r) => server.listen(0, r));
  t.after(() => io.close());
  const base = `http://localhost:${server.address().port}`;
  const r = await fetch(base);
  assert.equal(r.headers.get("x-powered-by"), null);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  for (const p of ["/.env", "/backend/.env", "/../.env", "/config.js", "/package.json", "/%E0%A4%A"]) {
    const x = await fetch(base + p);
    assert.ok(x.status === 404 || x.status === 400, p);
    assert.doesNotMatch(await x.text(), /node_modules|\/home\/|SUPABASE/);
  }
  assert.notEqual((await fetch(`${base}/socket.io/socket.io.js.map`)).status, 200);

  const c = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  await once(c, "connect");
  for (let i = 0; i < 800; i++) c.emit("gri:undo", {});
  await once(c, "disconnect");
  c.close();
});

test("connexions : un client qui ne lit plus est coupé, les autres restent", async (t) => {
  const WebSocket = require(require.resolve("ws", { paths: [require.resolve("socket.io")] })); // dépendance de socket.io
  const srv = http.createServer();
  const io2 = new Server(srv);
  await new Promise((r) => srv.listen(0, r));
  const stop = watchBacklog(io2, { max: 256 * 1024, everyMs: 100 });
  const url = `http://localhost:${srv.address().port}`;
  const bon = connect(url, { transports: ["websocket"], forceNew: true, reconnection: false });
  await once(bon, "connect");
  const ws = new WebSocket(`${url.replace("http", "ws")}/socket.io/?EIO=4&transport=websocket`);
  t.after(() => { stop(); bon.close(); ws.terminate(); io2.close(); });
  await new Promise((r) => ws.once("open", r));
  ws.send("40");
  while (io2.sockets.sockets.size < 2) await wait(10);
  const sourd = [...io2.sockets.sockets.values()].find((s) => s.id !== bon.id);
  const conn = sourd.conn;
  ws._socket.pause(); // reste connecté sans rien lire
  const gros = "x".repeat(200 * 1024);
  for (let i = 0; i < 100; i += 1) sourd.emit("gros", gros);
  ws.send("41"); // sort du namespace : la connexion et ses tampons restent
  for (let i = 0; i < 60 && conn.readyState === "open"; i += 1) await wait(50);
  assert.equal(conn.readyState, "closed");
  assert.equal(conn.writeBuffer.length, 0);
  assert.equal(bon.connected, true);
});
