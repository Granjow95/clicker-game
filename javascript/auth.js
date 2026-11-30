// Authentification (Supabase) + création du socket. Le compte est optionnel : sans session, le socket est invité.
// Expose la globale granAuth. Le jeton est relu à chaque (re)connexion via auth: (cb) => cb({ token }).
const granAuth = (() => {
  let token = null;
  let session = null;
  let sb = null;
  let lastUserId = null;
  let pendingReconnect = false;
  let refreshing = false;
  const listeners = [];

  // Jetons Discord (provider_token, provider_refresh_token) : inutiles au site, jamais gardés (ni stockage, ni mémoire).
  function sansJetonsFournisseur(s) {
    if (!s || typeof s !== 'object') return s;
    const copie = { ...s };
    delete copie.provider_token;
    delete copie.provider_refresh_token;
    return copie;
  }
  // Stockage de la session : localStorage filtré, mémoire si localStorage est indisponible.
  const memoire = new Map();
  function filtrer(valeur) {
    try {
      const o = JSON.parse(valeur);
      return o && typeof o === 'object' && !Array.isArray(o) ? JSON.stringify(sansJetonsFournisseur(o)) : valeur;
    } catch { return valeur; } // verifier PKCE : simple chaîne
  }
  const stockage = {
    getItem(cle) {
      if (memoire.has(cle)) return memoire.get(cle); // dernière écriture refusée par localStorage (quota) : c'est la plus récente
      try { return localStorage.getItem(cle); } catch { return null; }
    },
    setItem(cle, valeur) {
      const v = filtrer(valeur);
      try { localStorage.setItem(cle, v); memoire.delete(cle); } catch { memoire.set(cle, v); }
    },
    removeItem(cle) {
      memoire.delete(cle);
      try { localStorage.removeItem(cle); } catch { /* stockage indisponible */ }
    },
  };
  // Sessions enregistrées avant ce filtre : on retire les jetons Discord déjà présents.
  try {
    Object.keys(localStorage).filter((k) => /^sb-.+-auth-token$/.test(k)).forEach((k) => {
      const avant = localStorage.getItem(k);
      const apres = filtrer(avant);
      if (apres !== avant) localStorage.setItem(k, apres);
    });
  } catch { /* stockage indisponible */ }

  // Retour de Discord ou d'un lien d'email : s'il reste un code, un jeton ou une erreur dans l'adresse (lien ouvert sur un
  // autre appareil, flux abandonné, ancien lien), on l'efface, historique compris, et on explique quoi faire.
  function nettoyerAdresse(connecte) {
    const url = new URL(location.href);
    const hash = new URLSearchParams(url.hash.startsWith('#/') ? '' : url.hash.slice(1));
    const CLES = ['code', 'error', 'error_code', 'error_description', 'sb_flow_id'];
    const code = url.searchParams.has('code');
    const erreur = url.searchParams.has('error') || hash.has('error');
    const jeton = hash.has('access_token') || hash.has('refresh_token') || hash.has('provider_token');
    if (!code && !erreur && !jeton) return;
    const expire = /expired|invalid/i.test(`${url.searchParams.get('error_code')} ${hash.get('error_code')}`);
    CLES.forEach((k) => url.searchParams.delete(k));
    if (!url.hash.startsWith('#/')) url.hash = ''; // une route (#/profil) reste
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    if (connecte) return;
    const prevenir = () => {
      if (erreur) granUI.toast(expire ? 'Ce lien a expiré. Demande-en un nouveau.' : 'Connexion annulée ou refusée.', { type: 'erreur' });
      else granUI.toast('Connecte-toi pour continuer (si tu viens de confirmer ton email, il est validé).', { type: 'info', duree: 8000 });
    };
    if (typeof granUI === 'undefined') document.addEventListener('DOMContentLoaded', prevenir, { once: true }); // ui.js pas encore exécuté
    else prevenir();
  }

  const socket = io(GRAN_BACKEND, { autoConnect: false, auth: (cb) => cb({ token }) });
  window.socket = socket;

  function inGame() {
    if (typeof currentRoomId !== 'undefined' && currentRoomId) return true;
    return typeof kk !== 'undefined' && !!kk.roomId;
  }

  // Nouveau handshake (nouvelle identité) : jamais pendant une partie, différé jusqu'au retour au menu.
  function reconnect() {
    if (inGame()) { pendingReconnect = true; return; }
    pendingReconnect = false;
    if (socket.connected) socket.disconnect();
    socket.connect();
  }

  function onSession(s) {
    session = sansJetonsFournisseur(s) || null;
    token = session ? session.access_token : null;
    const uid = session ? session.user.id : null;
    const changed = uid !== lastUserId;
    lastUserId = uid;
    listeners.forEach((fn) => { try { fn(session); } catch (e) { console.error(e); } });
    return changed;
  }

  if (window.supabase && window.supabase.createClient) {
    sb = window.supabase.createClient(GRAN_SUPABASE_URL, GRAN_SUPABASE_KEY, {
      // PKCE : le retour de Discord porte un code à usage unique, inutilisable sans le secret gardé par ce navigateur.
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storage: stockage },
    });
    sb.auth.onAuthStateChange((event, s) => {
      // Le callback ne doit pas appeler d'API supabase de façon synchrone : on décale.
      setTimeout(() => {
        const changed = onSession(s);
        if (event !== 'INITIAL_SESSION' && changed) reconnect();
      }, 0);
    });
    // getSession limité à ~3 s : au-delà (ou en cas d'échec) on se connecte en invité.
    const sessionP = sb.auth.getSession().then(({ data }) => { onSession(data.session); return Boolean(data.session); });
    sessionP.catch(() => false).then(nettoyerAdresse);
    const timeoutP = new Promise((resolve) => setTimeout(resolve, 3000));
    Promise.race([sessionP, timeoutP]).catch(() => {}).finally(() => socket.connect());
  } else {
    socket.connect(); // CDN indisponible : on joue en invité
  }

  socket.on('auth_error', () => {
    // Jeton refusé par le serveur : on retombe en invité côté serveur ; on tente un rafraîchissement.
    // Garde : une seule tentative à la fois, et seulement si le jeton a réellement changé (pas de boucle).
    if (!sb || refreshing) return;
    refreshing = true;
    const rejected = token;
    sb.auth.refreshSession()
      .then(({ data, error }) => {
        if (error || !data || !data.session || data.session.access_token === rejected) return;
        onSession(data.session);
        reconnect(); // même uid : on force le nouveau handshake ; reporté si une partie est en cours
      })
      .catch(() => {})
      .finally(() => { refreshing = false; });
  });

  const fail = (error) => (error ? { error: error.message || 'Erreur' } : {});
  const redirectTo = () => location.origin + location.pathname;

  return {
    available: () => !!sb,
    client: () => sb,
    session: () => session,
    user: () => (session ? session.user : null),
    onChange(fn) { listeners.push(fn); },
    inGame,
    // À appeler au retour au menu pour appliquer un changement de compte reporté.
    flushReconnect() { if (pendingReconnect && !inGame()) reconnect(); },
    async signUp(email, password, username) {
      if (!sb) return { error: 'Comptes indisponibles.' };
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { username }, emailRedirectTo: redirectTo() },
      });
      if (error) return fail(error);
      return { needsConfirm: !data.session };
    },
    async resend(email) {
      if (!sb) return { error: 'Comptes indisponibles.' };
      const { error } = await sb.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo() } });
      return fail(error);
    },
    async signIn(email, password) {
      if (!sb) return { error: 'Comptes indisponibles.' };
      const { error } = await sb.auth.signInWithPassword({ email, password });
      return fail(error);
    },
    async signInOAuth(provider) {
      if (provider !== 'discord') return { error: 'Fournisseur non pris en charge.' };
      if (!sb) return { error: 'Comptes indisponibles.' };
      const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: redirectTo() } });
      return fail(error);
    },
    async signOut() {
      if (!sb) return {};
      const { error } = await sb.auth.signOut();
      return fail(error);
    },
  };
})();
