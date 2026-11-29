// Spy Names : client (protocole sn:, ADR 0003). Vue montée dans [data-vue="spy-names"] [data-montage].
// Chargé à la première entrée (champ `js` de la route). Tout texte venant d'un joueur passe par granUI.el / textContent.
// Le serveur envoie à chacun sa vue (sn:state) : la couleur des cartes non retournées n'arrive qu'aux chefs espions.
(() => {
  const P = 'sn';
  const el = granUI.el;
  const GRACE_MS = 120000;
  const CLUE_MAX = 24;
  const EN_PARTIE = ['clue', 'guess'];
  const EQUIPES = ['rouge', 'bleu'];
  const NOM_EQUIPE = { rouge: 'Rouge', bleu: 'Bleue' };
  const LES = { rouge: 'les Rouges', bleu: 'les Bleus' };
  const TYPE = { rouge: 'Agent rouge', bleu: 'Agent bleu', neutre: 'Civil', assassin: 'Assassin' };
  const TAMPON = { rouge: 'Rouge', bleu: 'Bleu', neutre: 'Civil', assassin: 'Assassin' };
  const MARQUE = { rouge: 'R', bleu: 'B', neutre: '·', assassin: '☠' };
  const MSG_ERR = { not_host: 'Seul l\'hôte peut faire cela.', bad_phase: 'Action impossible à ce moment.', invalid: 'Action invalide.' };

  let racine = null;   // [data-montage]
  let statut = null;   // bandeau « connexion perdue »
  let vue = null;      // conteneur de l'écran courant
  let dlg = null;      // fenêtre de confirmation de départ
  let dlgResultat = false;
  let dlgResolve = null;
  let entree = null;   // retour de granSalle.mount
  let S = null;        // état local

  const nouvelEtat = () => ({
    code: null, you: null, hostId: null, players: [], names: {}, username: '',
    st: null, ecran: null, signature: '', selection: null, ui: {}, busyTimer: 0,
    auto: false, replaced: false,
  });

  /* ---------- Utilitaires ---------- */
  const phase = () => (S.st ? S.st.phase : null);
  const inGame = () => EN_PARTIE.includes(phase());
  const estHote = () => !!S.you && S.hostId === S.you;
  const roleDe = (pid) => (S.st && S.st.roles && S.st.roles[pid]) || null;
  const monRole = () => roleDe(S.you);
  const nomDe = (pid) => S.names[pid] || 'Un joueur';
  const connecte = (pid) => { const p = S.players.find((x) => x.id === pid); return !!p && p.connected !== false; };
  const membres = (team, chef) => S.players.filter((p) => { const r = roleDe(p.id); return r && r.team === team && (chef === undefined || r.chef === chef); });
  const bouton = (cls, texte, onClick, attrs = {}) => el('button', { class: `key ${cls}`, type: 'button', onclick: onClick, ...attrs }, texte);
  const retourAccueil = () => granRouter.navigate('/');
  const clearBusy = () => { clearTimeout(S.busyTimer); S.busyTimer = 0; };
  const nombreTexte = (n) => (n === -1 ? '∞' : String(n));
  const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;

  function monter(node, focus = true) {
    node.classList.add('ecran');
    if (focus) granUI.showScreen(vue, node);
    else vue.replaceChildren(node);
  }

  function annoncer(texte) {
    const u = S.ui;
    if (u.annonce) { u.annonce.textContent = ''; requestAnimationFrame(() => { if (u.annonce) u.annonce.textContent = texte; }); }
  }

  /* ---------- Départ ---------- */
  function majGarde() { granRouter.setLeaveGuard(S && S.code && inGame() ? garde : null); }
  function garde() {
    return new Promise((resolve) => { dlgResolve = resolve; dlgResultat = false; granUI.openDialog(dlg); });
  }
  function construireDialogue() {
    const fermer = (ok) => { dlgResultat = ok; granUI.closeDialog(dlg); };
    dlg = el('dialog', { class: 'fenetre', 'aria-labelledby': 'sn-garde-titre' },
      el('div', { class: 'fenetre__tete' }, el('h2', { class: 'fenetre__titre', id: 'sn-garde-titre' }, 'Quitter la mission ?')),
      el('div', { class: 'fenetre__corps' },
        el('p', {}, 'Une partie est en cours. Si tu pars maintenant, tu pourras la reprendre pendant 2 minutes.'),
        el('div', { class: 'sn-actions' },
          bouton('key--principal', 'Rester', () => fermer(false)),
          bouton('key--secondaire', 'Quitter', () => fermer(true)))));
    dlg.addEventListener('close', () => { if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(dlgResultat); } });
  }
  function quitterDefinitivement() {
    granRouter.setLeaveGuard(null);
    if (S.code) socket.emit('sn:leave', { forfeit: true });
    granReprise.clear(P);
    S.code = null;
    retourAccueil();
  }

  /* ---------- Entrée de salle ---------- */
  function allerEntree(code, { message = '', focus = false } = {}) {
    clearBusy();
    const ancien = S;
    S = nouvelEtat();
    S.username = ancien ? ancien.username : '';
    granRouter.setLeaveGuard(null);
    statut.hidden = true;
    const holder = el('div');
    vue.replaceChildren(holder);
    entree = granSalle.mount(holder, {
      prefix: P, titre: 'Spy Names', jeuLabel: 'Spy Names',
      intro: 'Deux équipes, vingt-cinq noms de code. Ton chef espion connaît les tiens : il n\'a droit qu\'à un mot pour te guider.',
      onCreate: (u) => { S.username = u; occuper(); socket.emit('sn:create', { username: u }); },
      onJoin: (c, u) => { S.username = u; occuper(); socket.emit('sn:join', { code: c, username: u }); },
      onResume: (e) => { S.username = e.username || S.username; occuper(); socket.emit('sn:resume', { code: e.code, token: e.token }); },
      onForget: () => {},
    });
    if (code) entree.setCode(code);
    if (message) entree.showError('general', message);
    if (focus) entree.focus();
  }
  function occuper() {
    entree.setBusy(true);
    clearBusy();
    S.busyTimer = setTimeout(() => { if (entree) { entree.setBusy(false); entree.showError('general', 'Le serveur ne répond pas. Réessaie dans un instant.'); } }, 10000);
  }

  function lienSalle() { return `${location.origin}${location.pathname}#/spy-names/${S.code}`; }
  async function copierLien() {
    const url = lienSalle();
    try { await navigator.clipboard.writeText(url); granUI.toast('Lien copié.', { type: 'succes' }); return; } catch { /* repli ci-dessous */ }
    try {
      const t = el('textarea', { class: 'sr-only', 'aria-hidden': 'true' }); t.value = url;
      document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove();
      if (ok) { granUI.toast('Lien copié.', { type: 'succes' }); return; }
    } catch { /* échec silencieux */ }
    granUI.toast(url, { type: 'info', titre: 'Copie impossible :' });
  }

  /* ---------- Salon (QG) ---------- */
  function ligneJoueur(p) {
    const moi = p.id === S.you;
    const hors = p.connected === false;
    return el('li', { class: `sn-membre${moi ? ' sn-membre--moi' : ''}${hors ? ' sn-membre--absent' : ''}` },
      el('span', { class: 'sn-membre__nom' }, p.username),
      p.id === S.hostId ? el('span', { class: 'badge badge--hote' }, 'Hôte') : null,
      moi ? el('span', { class: 'badge badge--moi' }, 'Toi') : null,
      hors ? el('span', { class: 'badge badge--absent' }, 'hors ligne') : null);
  }

  function choisir(team, chef) { socket.emit('sn:team', { team, chef }); }

  function blocEquipe(team) {
    const u = S.ui;
    const chefZone = el('div', { class: 'sn-siege' });
    const agents = el('ul', { class: 'sn-membres', 'aria-label': `Agents de l'équipe ${NOM_EQUIPE[team].toLowerCase()}` });
    const actions = el('div', { class: 'sn-equipe__actions' });
    const compte = el('span', { class: 'sn-compte' });
    u.equipes[team] = { chefZone, agents, actions, compte };
    return el('section', { class: `sn-equipe sn-equipe--${team}`, 'aria-labelledby': `sn-eq-${team}` },
      el('div', { class: 'sn-equipe__tete' }, el('h2', { class: 'sn-equipe__titre', id: `sn-eq-${team}` }, `Équipe ${NOM_EQUIPE[team].toLowerCase()}`), compte),
      el('p', { class: 'sn-etiquette' }, 'Chef espion'), chefZone,
      el('p', { class: 'sn-etiquette' }, 'Agents'), agents, actions);
  }

  function rafraichirSalon() {
    const u = S.ui;
    if (S.ecran !== 'salon' || !u.equipes) return;
    const moi = monRole();
    for (const team of EQUIPES) {
      const z = u.equipes[team];
      const chef = membres(team, true)[0];
      const agents = membres(team, false);
      z.compte.textContent = pluriel(membres(team).length, 'joueur');
      z.chefZone.replaceChildren(chef
        ? el('ul', { class: 'sn-membres' }, ligneJoueur(chef))
        : el('p', { class: 'sn-vide' }, 'Place libre'));
      z.agents.replaceChildren(...(agents.length ? agents.map(ligneJoueur) : [el('li', { class: 'sn-vide' }, 'Personne pour l\'instant')]));
      const btns = [];
      if (!chef && !(moi && moi.team === team && moi.chef)) btns.push(bouton('key--sombre key--compact', 'Devenir chef espion', () => choisir(team, true)));
      if (!(moi && moi.team === team && !moi.chef)) btns.push(bouton('key--secondaire key--compact', moi && moi.team === team ? 'Redevenir agent' : 'Rejoindre en agent', () => choisir(team, false)));
      if (moi && moi.team === team) btns.push(bouton('key--secondaire key--compact', 'Quitter l\'équipe', () => choisir(null, false)));
      z.actions.replaceChildren(...btns);
    }
    const sans = S.players.filter((p) => !roleDe(p.id));
    u.sans.hidden = sans.length === 0;
    u.sansListe.replaceChildren(...sans.map(ligneJoueur));
    if (u.wins) {
      const w = S.st && S.st.wins;
      const total = w ? w.rouge + w.bleu : 0;
      u.wins.hidden = !total;
      if (total) u.wins.textContent = `Missions gagnées dans cette salle : Rouges ${w.rouge}, Bleus ${w.bleu}.`;
    }
    if (u.start) {
      const pret = EQUIPES.every((t) => membres(t, true).some((p) => connecte(p.id)) && membres(t, false).some((p) => connecte(p.id)));
      const assez = S.players.filter((p) => p.connected !== false).length >= 4;
      u.start.disabled = !assez;
      u.aide.textContent = !assez ? 'Il faut au moins 4 joueurs connectés : un chef espion et un agent par équipe.'
        : !pret ? 'Chaque équipe a besoin d\'un chef espion et d\'au moins un agent. Les joueurs sans équipe seront placés d\'office.'
          : 'Les deux équipes sont prêtes. Lance la mission.';
    }
  }

  function afficherSalon({ focus = true } = {}) {
    S.ecran = 'salon'; S.signature = ''; S.selection = null;
    S.ui = { equipes: {} };
    const u = S.ui;
    const codeBloc = el('div', { class: 'sn-code-bloc' },
      el('p', { class: 'sn-code-label' }, 'Code de la salle'),
      el('p', { class: 'sn-code', 'aria-label': `Code de la salle : ${S.code.split('').join(' ')}` }, S.code),
      bouton('key--secondaire key--compact', 'Copier le lien', copierLien));
    u.sansListe = el('ul', { class: 'sn-membres' });
    u.sans = el('section', { class: 'sn-sans', 'aria-labelledby': 'sn-sans-titre', hidden: true },
      el('h2', { class: 'sn-sous-titre', id: 'sn-sans-titre' }, 'Pas encore d\'équipe'), u.sansListe,
      el('p', { class: 'sn-aide' }, 'Choisis une place ci-dessus. Sinon, tu seras placé d\'office au lancement.'));
    u.wins = el('p', { class: 'sn-aide', hidden: true });
    const regles = el('details', { class: 'sn-regles' },
      el('summary', {}, 'Comment on joue ?'),
      el('ul', {},
        el('li', {}, 'Le chef espion voit la couleur de chaque carte. Il donne un seul mot et un nombre : combien de cartes de son équipe s\'y rattachent.'),
        el('li', {}, 'Les agents retournent les cartes une à une : autant que le nombre, plus une. Une carte civile ou adverse passe la main.'),
        el('li', {}, 'La première équipe qui trouve toutes ses cartes gagne. Celle qui retourne l\'assassin perd aussitôt.'),
        el('li', {}, 'L\'indice ne peut pas être un mot visible sur le plateau, ni une de ses formes (pluriel, dérivé).')));
    const noeuds = [
      el('h1', { class: 'sn-titre' }, 'Spy Names, le QG'),
      codeBloc,
      el('div', { class: 'sn-equipes' }, blocEquipe('rouge'), blocEquipe('bleu')),
      u.sans, u.wins, regles,
    ];
    if (estHote()) {
      u.aide = el('p', { class: 'sn-aide', id: 'sn-start-aide' });
      u.start = bouton('key--principal key--bloc', 'Lancer la mission', () => socket.emit('sn:start', {}), { 'aria-describedby': 'sn-start-aide' });
      noeuds.push(el('div', { class: 'sn-actions' }, bouton('key--secondaire', 'Mélanger les équipes', () => socket.emit('sn:shuffle', {}))), u.start, u.aide);
    } else {
      noeuds.push(el('p', { class: 'sn-attente', role: 'status' }, 'En attente de l\'hôte…'));
    }
    noeuds.push(bouton('key--fantome sn-sortie', 'Quitter la salle', retourAccueil));
    monter(el('div', { class: 'sn-ecran' }, noeuds), focus);
    rafraichirSalon();
  }

  /* ---------- Partie ---------- */
  const signature = (st) => (st.board || []).map((c) => c.word).join('|');

  function construirePartie({ focus = true } = {}) {
    const st = S.st;
    S.ecran = 'partie'; S.signature = signature(st);
    const doigt = st.pointers && st.pointers[S.you];
    S.selection = Number.isInteger(doigt) ? doigt : null; // reprise : on retrouve la carte qu'on montrait
    S.ui = {};
    const u = S.ui;
    u.annonce = el('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
    u.plaques = {};
    const plaque = (team) => {
      const n = el('span', { class: 'sn-plaque__n' });
      const tour = el('span', { class: 'sn-plaque__tour' }, 'À elle de jouer');
      u.plaques[team] = { n, tour, node: null };
      const node = el('div', { class: `sn-plaque sn-plaque--${team}` },
        el('span', { class: 'sn-plaque__nom' }, NOM_EQUIPE[team]), n, el('span', { class: 'sn-plaque__reste' }, 'à trouver'), tour);
      u.plaques[team].node = node;
      return node;
    };
    u.role = el('p', { class: 'sn-role' });
    u.consigne = el('p', { class: 'sn-consigne', role: 'status' });
    u.indice = el('div', { class: 'sn-indice', hidden: true });

    u.cartes = st.board.map((c, i) => {
      const mot = el('span', { class: 'sn-carte__mot' }, c.word);
      const marque = el('span', { class: 'sn-carte__marque', 'aria-hidden': 'true' });
      const tampon = el('span', { class: 'sn-carte__tampon', 'aria-hidden': 'true' });
      const doigts = el('span', { class: 'sn-carte__doigts', 'aria-hidden': 'true' });
      const b = el('button', { type: 'button', class: 'sn-carte', onclick: () => surCarte(i) }, marque, mot, tampon, doigts);
      b.mot = mot; b.marque = marque; b.tampon = tampon; b.doigts = doigts;
      return b;
    });
    u.plateau = el('div', { class: 'sn-plateau', role: 'group', 'aria-label': 'Plateau : 25 noms de code' }, u.cartes);

    // Commandes : formulaire du chef, ou retourner / passer pour les agents.
    u.motIndice = el('input', { class: 'field__input sn-indice__saisie', id: 'sn-mot', maxlength: CLUE_MAX, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-describedby': 'sn-mot-err' });
    u.nombre = el('select', { id: 'sn-nombre', class: 'sn-nombre' },
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((n) => el('option', { value: n }, String(n))), el('option', { value: -1 }, '∞ illimité'));
    u.nombre.value = '1';
    u.motErr = el('p', { class: 'field__erreur', id: 'sn-mot-err', role: 'alert' });
    u.envoyer = el('button', { class: 'key key--principal', type: 'submit' }, 'Donner l\'indice');
    u.formChef = el('form', { class: 'sn-form-chef sur-papier', novalidate: true, hidden: true, onsubmit: envoyerIndice },
      el('div', { class: 'field sn-form-chef__mot' }, el('label', { class: 'field__label', for: 'sn-mot' }, 'Ton indice (un seul mot)'), u.motIndice),
      el('div', { class: 'field' }, el('label', { class: 'field__label', for: 'sn-nombre' }, 'Nombre'), u.nombre),
      u.envoyer, u.motErr);
    u.motIndice.addEventListener('input', () => { u.motErr.textContent = ''; u.motIndice.removeAttribute('aria-invalid'); });
    u.retourner = bouton('key--principal', 'Retourner la carte', retournerSelection, { disabled: true });
    u.passer = bouton('key--secondaire', 'Fin du tour', () => socket.emit('sn:end_turn', {}));
    u.agent = el('div', { class: 'sn-commandes-agent', hidden: true }, u.retourner, u.passer);
    u.fin = el('section', { class: 'sn-fin', hidden: true, 'aria-labelledby': 'sn-fin-titre' });

    u.membres = {};
    const colonneEquipe = (team) => {
      const ul = el('ul', { class: 'sn-membres sn-membres--partie' });
      u.membres[team] = ul;
      return el('div', { class: `sn-cote__equipe sn-cote__equipe--${team}` }, el('h3', { class: 'sn-cote__titre' }, `Équipe ${NOM_EQUIPE[team].toLowerCase()}`), ul);
    };
    u.historique = el('ol', { class: 'sn-historique' });
    const cote = el('aside', { class: 'sn-cote', 'aria-label': 'Équipes et indices' },
      el('div', { class: 'sn-cote__equipes' }, colonneEquipe('rouge'), colonneEquipe('bleu')),
      el('h2', { class: 'sn-sous-titre' }, 'Les indices'), u.historique);

    monter(el('div', { class: 'sn-ecran sn-ecran--partie' },
      el('h1', { class: 'sr-only' }, `Spy Names, salle ${S.code}`),
      u.annonce, u.fin,
      el('div', { class: 'sn-tableau' },
        el('div', { class: 'sn-centre' },
          el('div', { class: 'sn-bandeau' }, plaque('rouge'), el('div', { class: 'sn-bandeau__milieu' }, u.role, u.consigne, u.indice), plaque('bleu')),
          u.plateau,
          el('div', { class: 'sn-commandes' }, u.formChef, u.agent)),
        cote),
      bouton('key--fantome sn-sortie', 'Quitter définitivement', quitterDefinitivement)), focus);
    majPartie(null);
  }

  function surCarte(i) {
    const st = S.st;
    const r = monRole();
    if (!st || st.phase !== 'guess' || !r || r.chef || r.team !== st.turn) return;
    if (st.board[i].revealed) return;
    S.selection = S.selection === i ? null : i;
    socket.emit('sn:point', { index: S.selection === null ? null : i });
    majPartie(null);
  }
  function retournerSelection() {
    const i = S.selection;
    if (i === null || !S.st || !S.st.board[i] || S.st.board[i].revealed) return;
    socket.emit('sn:reveal', { index: i });
    S.selection = null;
    S.ui.retourner.disabled = true;
  }

  function envoyerIndice(e) {
    e.preventDefault();
    const u = S.ui;
    const mot = u.motIndice.value.replace(/\s+/g, ' ').trim();
    let err = '';
    if (mot.length < 2) err = 'Écris un mot d\'au moins 2 lettres.';
    else if (/\s/.test(mot)) err = 'Un seul mot, sans espace.';
    else if (!/^\p{L}[\p{L}'-]*$/u.test(mot)) err = 'Des lettres seulement (tiret et apostrophe acceptés).';
    if (err) {
      u.motErr.textContent = err; u.motIndice.setAttribute('aria-invalid', 'true'); u.motIndice.focus(); granUI.shake(u.motIndice);
      return;
    }
    socket.emit('sn:clue', { word: mot, count: Number.parseInt(u.nombre.value, 10) });
  }

  function texteCarte(c, i, st) {
    const parts = [c.word];
    if (c.revealed) parts.push(`retournée, ${TYPE[c.color].toLowerCase()}`);
    else if (c.color) parts.push(`clé : ${TYPE[c.color].toLowerCase()}`);
    const qui = Object.entries(st.pointers || {}).filter(([, idx]) => idx === i).map(([pid]) => (pid === S.you ? 'toi' : nomDe(pid)));
    if (qui.length) parts.push(`montrée par ${qui.join(', ')}`);
    return parts.join(', ');
  }

  // Mise à jour sans reconstruire (garde le focus et la saisie de l'indice). `avant` : état précédent.
  function majPartie(avant) {
    const st = S.st;
    const u = S.ui;
    const r = monRole();
    const monTour = !!r && r.team === st.turn;
    const jeAgis = st.phase === 'guess' && monTour && !r.chef;
    if (S.selection !== null && (!jeAgis || st.board[S.selection].revealed)) S.selection = null;

    for (const team of EQUIPES) {
      const p = u.plaques[team];
      p.n.textContent = String(st.remaining ? st.remaining[team] : 0);
      const actif = inGame() && st.turn === team;
      p.node.classList.toggle('sn-plaque--actif', actif);
      p.tour.hidden = !actif;
    }

    u.role.replaceChildren(r
      ? el('span', { class: `sn-pastille sn-pastille--${r.team}` }, `${r.chef ? 'Chef espion' : 'Agent'} · ${NOM_EQUIPE[r.team]}`)
      : el('span', { class: 'sn-pastille' }, 'Observateur'));

    let consigne = '';
    if (st.phase === 'clue') {
      if (monTour && r.chef) consigne = 'À toi : trouve un mot qui relie plusieurs de tes cartes.';
      else if (monTour) consigne = 'Ton chef espion cherche un indice…';
      else consigne = `Le chef de l'équipe ${NOM_EQUIPE[st.turn].toLowerCase()} cherche un indice…`;
    } else if (st.phase === 'guess') {
      const essais = st.guessesLeft === null ? 'essais illimités' : pluriel(st.guessesLeft, 'essai') + ' restant' + (st.guessesLeft > 1 ? 's' : '');
      if (jeAgis) consigne = `Choisis une carte puis retourne-la (${essais}).`;
      else if (monTour) consigne = `Tes agents cherchent (${essais}).`;
      else consigne = `${LES[st.turn][0].toUpperCase()}${LES[st.turn].slice(1)} cherchent (${essais}).`;
    } else if (st.phase === 'over') consigne = 'Mission terminée.';
    u.consigne.textContent = consigne;

    u.indice.hidden = !st.clue || st.phase !== 'guess';
    if (st.clue) {
      u.indice.className = `sn-indice sn-indice--${st.turn}`;
      u.indice.replaceChildren(el('span', { class: 'sn-indice__mot' }, st.clue.word), el('span', { class: 'sn-indice__n' }, nombreTexte(st.clue.count)));
      u.indice.setAttribute('aria-label', `Indice : ${st.clue.word}, ${st.clue.count === -1 ? 'illimité' : st.clue.count}`);
    }

    // Cartes
    st.board.forEach((c, i) => {
      const b = u.cartes[i];
      const prev = avant && avant.board && avant.board[i];
      b.dataset.couleur = c.color || '';
      b.dataset.retournee = c.revealed ? '1' : '';
      b.marque.textContent = c.color && !c.revealed ? MARQUE[c.color] : '';
      b.tampon.textContent = c.revealed ? TAMPON[c.color] : '';
      const qui = Object.entries(st.pointers || {}).filter(([, idx]) => idx === i).map(([pid]) => pid);
      b.doigts.replaceChildren(...qui.slice(0, 4).map((pid) => el('i', { class: pid === S.you ? 'moi' : '' }, nomDe(pid).slice(0, 1).toUpperCase())));
      b.classList.toggle('sn-carte--montree', qui.length > 0);
      b.classList.toggle('sn-carte--choisie', S.selection === i);
      b.setAttribute('aria-pressed', jeAgis && !c.revealed ? String(S.selection === i) : 'false');
      if (!jeAgis || c.revealed) b.removeAttribute('aria-pressed');
      b.disabled = !jeAgis || c.revealed;
      b.setAttribute('aria-label', texteCarte(c, i, st));
      if (prev && !prev.revealed && c.revealed) {
        if (!granUI.reducedMotion()) { b.classList.remove('sn-carte--flip'); void b.offsetWidth; b.classList.add('sn-carte--flip'); }
        annoncer(`${c.word} : ${TYPE[c.color].toLowerCase()}.`);
      }
    });

    // Commandes
    const chefDonne = st.phase === 'clue' && monTour && r.chef;
    const etaitCache = u.formChef.hidden;
    u.formChef.hidden = !chefDonne;
    if (chefDonne && etaitCache) { u.motIndice.value = ''; u.motErr.textContent = ''; u.nombre.value = '1'; u.motIndice.focus({ preventScroll: true }); }
    u.agent.hidden = !jeAgis;
    if (jeAgis) {
      const sel = S.selection;
      u.retourner.disabled = sel === null;
      u.retourner.textContent = sel === null ? 'Choisis une carte' : `Retourner « ${st.board[sel].word} »`;
      u.passer.disabled = !(st.guessed >= 1);
      u.passer.title = st.guessed >= 1 ? '' : 'Retourne au moins une carte avant de passer la main.';
    }

    // Côté : équipes, historique
    for (const team of EQUIPES) {
      u.membres[team].replaceChildren(...membres(team).sort((a, b) => Number(roleDe(b.id).chef) - Number(roleDe(a.id).chef)).map((p) => el('li', {
        class: `sn-membre${p.id === S.you ? ' sn-membre--moi' : ''}${p.connected === false ? ' sn-membre--absent' : ''}`,
      }, el('span', { class: 'sn-membre__nom' }, p.username), roleDe(p.id).chef ? el('span', { class: 'badge sn-badge-chef' }, 'Chef') : null,
      p.connected === false ? el('span', { class: 'badge badge--absent' }, 'hors ligne') : null)));
    }
    const hist = (st.history || []).slice().reverse();
    u.historique.replaceChildren(...(hist.length ? hist.map((h) => el('li', { class: `sn-historique__ligne sn-historique__ligne--${h.team}` },
      el('span', { class: 'sn-historique__indice' }, `${h.word} · ${nombreTexte(h.count)}`),
      el('span', { class: 'sr-only' }, `, équipe ${NOM_EQUIPE[h.team].toLowerCase()}. Cartes retournées : `),
      el('span', { class: 'sn-historique__cartes' }, h.guesses.length
        ? h.guesses.map((g) => el('span', { class: `sn-mini sn-mini--${g.color}` }, g.word, el('span', { class: 'sr-only' }, ` (${TYPE[g.color].toLowerCase()})`)))
        : el('span', { class: 'sn-mini sn-mini--vide' }, 'aucune'))))
      : [el('li', { class: 'sn-vide' }, 'Pas encore d\'indice.')]));

    // Annonces de changement de tour et d'indice
    if (avant && avant.phase && st.phase !== 'over') {
      if (st.phase === 'guess' && avant.phase !== 'guess' && st.clue) annoncer(`Indice de l'équipe ${NOM_EQUIPE[st.turn].toLowerCase()} : ${st.clue.word}, ${st.clue.count === -1 ? 'illimité' : st.clue.count}.`);
      else if (st.turn !== avant.turn) setTimeout(() => annoncer(`Au tour de l'équipe ${NOM_EQUIPE[st.turn].toLowerCase()}.`), 600);
    }

    majFin(avant);
  }

  function majFin(avant) {
    const st = S.st;
    const u = S.ui;
    const fini = st.phase === 'over';
    u.fin.hidden = !fini;
    u.plateau.classList.toggle('sn-plateau--fini', fini);
    if (!fini) return;
    if (avant && avant.phase === 'over' && u.finFaite === estHote()) return;
    u.finFaite = estHote();
    const r = monRole();
    const gagne = r && r.team === st.winner;
    const Gagnants = `${LES[st.winner][0].toUpperCase()}${LES[st.winner].slice(1)}`;
    const perdants = LES[st.winner === 'rouge' ? 'bleu' : 'rouge'];
    const titre = st.reason === 'assassin'
      ? `${Gagnants} gagnent : ${perdants} ont retourné l'assassin`
      : `${Gagnants} gagnent : tous leurs agents sont trouvés`;
    const actions = estHote()
      ? el('div', { class: 'sn-actions' },
        bouton('key--principal', 'Nouvelle mission', () => socket.emit('sn:start', {})),
        bouton('key--secondaire', 'Changer les équipes', () => socket.emit('sn:lobby', {})))
      : el('p', { class: 'sn-attente', role: 'status' }, 'En attente de l\'hôte pour la suite…');
    u.fin.className = `sn-fin sn-fin--${st.winner}`;
    u.fin.replaceChildren(
      el('p', { class: 'sn-fin__tampon', 'aria-hidden': 'true' }, gagne ? 'Mission réussie' : r ? 'Mission ratée' : 'Dossier clos'),
      el('h2', { class: 'sn-fin__titre', id: 'sn-fin-titre' }, titre),
      el('p', { class: 'sn-aide' }, `La clé est maintenant visible de tous. Missions gagnées : Rouges ${st.wins.rouge}, Bleus ${st.wins.bleu}.`),
      actions);
    if (!avant || avant.phase !== 'over') {
      const h = u.fin.querySelector('h2');
      h.setAttribute('tabindex', '-1');
      h.focus({ preventScroll: false });
    }
  }

  /* ---------- Aiguillage ---------- */
  function appliquer(st, { focus = true } = {}) {
    const avant = S.st;
    S.st = st;
    if (st.phase === 'lobby') {
      if (S.ecran !== 'salon') afficherSalon({ focus });
      else rafraichirSalon();
    } else if (S.ecran !== 'partie' || S.signature !== signature(st)) {
      construirePartie({ focus });
    } else {
      majPartie(avant);
    }
    majGarde();
  }

  function setJoueurs(players) {
    S.players = Array.isArray(players) ? players : [];
    S.players.forEach((p) => { S.names[p.id] = p.username; });
  }

  function afficherRemplace() {
    S.code = null; S.replaced = true; S.ui = {}; S.ecran = null;
    granRouter.setLeaveGuard(null);
    monter(el('div', { class: 'sn-ecran' },
      el('h1', { class: 'sn-titre' }, 'Partie reprise dans un autre onglet'),
      el('p', { class: 'sn-aide' }, 'Ta place dans la salle est maintenant occupée par un autre onglet. Tu peux fermer celui-ci.'),
      bouton('key--principal key--bloc', 'Retour à l\'accueil', retourAccueil)));
  }

  /* ---------- Écouteurs socket ---------- */
  const surSocket = {
    'sn:joined': (d) => {
      clearBusy();
      S.code = d.code; S.you = d.you; S.hostId = d.hostId; S.replaced = false;
      setJoueurs(d.players);
      const moi = S.players.find((p) => p.id === d.you);
      if (moi) S.username = moi.username;
      granReprise.save(P, { code: d.code, pid: d.you, token: d.token, username: S.username });
      statut.hidden = true;
      if (d.resumed && S.auto) granUI.toast(`Tu es de retour dans la salle ${d.code}`, { type: 'succes' });
      S.auto = false;
      S.ecran = null;
      appliquer(d.state || { phase: 'lobby', roles: {}, wins: { rouge: 0, bleu: 0 } });
    },
    'sn:room': (d) => {
      if (!S.code) return;
      const hoteAvant = S.hostId;
      S.hostId = d.hostId; setJoueurs(d.players);
      if (!S.st) return;
      if (S.ecran === 'salon') {
        if (hoteAvant !== S.hostId && (hoteAvant === S.you || S.hostId === S.you)) afficherSalon({ focus: false });
        else rafraichirSalon();
      } else if (S.ecran === 'partie') {
        if (hoteAvant !== S.hostId && S.st.phase === 'over') S.ui.finFaite = null;
        majPartie(S.st);
      }
    },
    'sn:state': (st) => { if (S.code && st && typeof st === 'object') appliquer(st, { focus: true }); },
    'sn:notice': (d) => { if (S.code && d && d.message) granUI.toast(String(d.message), { type: 'info' }); },
    'sn:replaced': () => { if (S.code) afficherRemplace(); },
    'sn:error': (e) => {
      const code = e && e.code;
      const msg = (e && e.message) || MSG_ERR[code] || 'Une erreur est survenue.';
      clearBusy();
      if (code === 'resume_failed') {
        granReprise.clear(P);
        allerEntree(null, { message: msg, focus: true });
        return;
      }
      if (!S.code) {
        if (!entree) return;
        entree.setBusy(false);
        entree.showError(code === 'room_not_found' || code === 'bad_code' ? 'code' : code === 'username_taken' ? 'pseudo' : 'general', msg);
        entree.refreshResume();
        return;
      }
      if ((code === 'bad_clue' || code === 'clue_on_board') && S.ui.motErr) {
        S.ui.motErr.textContent = msg; S.ui.motIndice.setAttribute('aria-invalid', 'true'); S.ui.motIndice.focus(); granUI.shake(S.ui.motIndice);
        return;
      }
      granUI.toast(msg, { type: 'erreur' });
    },
    connect: () => {
      statut.hidden = true;
      if (!S.code || S.replaced) return;
      const e = granReprise.get(P);
      if (e) { S.auto = true; socket.emit('sn:resume', { code: e.code, token: e.token }); }
    },
    disconnect: () => {
      if (S.code && inGame()) granReprise.touch(P, GRACE_MS);
      if (S.code) { statut.textContent = 'Connexion perdue. Reconnexion en cours…'; statut.hidden = false; }
    },
  };
  const surPagehide = () => { if (S && S.code && inGame()) granReprise.touch(P, GRACE_MS); };

  let attache = false;
  function attacher() {
    if (attache) return;
    attache = true;
    Object.entries(surSocket).forEach(([ev, fn]) => socket.on(ev, fn));
    window.addEventListener('pagehide', surPagehide);
  }
  function detacher() {
    if (!attache) return;
    attache = false;
    Object.entries(surSocket).forEach(([ev, fn]) => socket.off(ev, fn));
    window.removeEventListener('pagehide', surPagehide);
  }

  /* ---------- Routeur ---------- */
  granRouter.register('spy-names', {
    enter(params) {
      const point = document.querySelector('[data-vue="spy-names"] [data-montage]');
      if (!point) return;
      racine = point;
      S = nouvelEtat();
      statut = el('p', { class: 'sn-statut', role: 'status', hidden: true });
      vue = el('div', { class: 'sn-vue' });
      construireDialogue();
      racine.replaceChildren(statut, vue, dlg);
      attacher();
      allerEntree(params && params.code ? params.code : null);
    },
    leave() {
      detacher();
      if (!S) return;
      clearBusy();
      if (S.code && !S.replaced) {
        socket.emit('sn:leave', {});
        if (inGame()) granReprise.touch(P, GRACE_MS); else granReprise.clear(P);
      }
      if (dlg && dlg.open) dlg.close();
      if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(false); }
      granRouter.setLeaveGuard(null);
      S = nouvelEtat();
      entree = null;
    },
  });
})();
