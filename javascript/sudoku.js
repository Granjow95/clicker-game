// Sudoku (solo) : 3 difficultés, partie sauvegardée sur le compte, classement. ADR 0006. Chargé par la route.
// Compte : le serveur fait autorité (événements sdk:*, la solution n'arrive jamais ici).
// Invité : grille et solution locales, rien n'est gardé. C'est « sdk:etat.connecte » qui décide, pas granAuth.user().
(() => {
  const { el } = granUI;
  const CLE_BROUILLON = 'granGames:sudoku:brouillon:'; // + gameId
  const NIVEAUX = [
    { id: 'facile', nom: 'Facile', aide: 'Beaucoup de chiffres au départ. Parfait pour se lancer.', points: 'Jusqu’à 200 points', base: 100 },
    { id: 'moyen', nom: 'Moyen', aide: 'Moins de chiffres, il faut croiser lignes et carrés.', points: 'Jusqu’à 500 points', base: 250 },
    { id: 'difficile', nom: 'Difficile', aide: 'Les notes deviennent indispensables.', points: 'Jusqu’à 1000 points', base: 500 },
  ];
  const NOM = Object.fromEntries(NIVEAUX.map((n) => [n.id, n.nom]));
  const FILTRES = [['global', 'Général'], ['facile', 'Facile'], ['moyen', 'Moyen'], ['difficile', 'Difficile']];
  const ERREURS = {
    connexion: 'Connecte-toi pour garder ta progression.',
    indisponible: 'La sauvegarde est indisponible pour le moment.',
    invalide: 'Action refusée par le serveur.',
    introuvable: 'Cette grille n’existe plus.',
    limite: 'Doucement : réessaie dans un instant.',
    occupe: 'Une sauvegarde est déjà en cours.',
    indices: 'Tu as utilisé tous tes indices.',
    horsligne: 'Serveur injoignable. Réessaie dans un instant.',
    reseau: 'Serveur injoignable. Réessaie dans un instant.',
  };
  const DELAI_SAUVE_MS = 2000;
  const BATTEMENT_MS = 30000;
  const MAX_ECART_S = 90; // même plafond que le serveur

  const ligneDe = (i) => Math.floor(i / 9);
  const colDe = (i) => i % 9;
  const carreDe = (i) => Math.floor(ligneDe(i) / 3) * 3 + Math.floor(colDe(i) / 3);
  const VOISINS = Array.from({ length: 81 }, (_, i) => Array.from({ length: 81 }, (_, j) => j)
    .filter((j) => j !== i && (ligneDe(i) === ligneDe(j) || colDe(i) === colDe(j) || carreDe(i) === carreDe(j))));
  const duree = (s) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  };
  const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
  const nbNombre = (n) => Number(n || 0).toLocaleString('fr-FR');
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  /* ---------- État ---------- */
  let racine = null;
  let ui = {};
  let actif = false; // la vue est affichée
  let etat = { charge: false, connecte: false, parties: [], panne: false };
  let partie = null; // voir ouvrir()
  let sel = 40;
  let modeNotes = false;
  let horloge = null; // intervalle d'affichage
  let battement = null;
  let minuterieSauve = null;
  let chaine = Promise.resolve(); // file des écritures : une seule à la fois
  let enFile = 0;
  let jeton = 0; // change à chaque grille ouverte et à chaque entrée ou sortie de la vue
  let occupation = false; // Vérifier ou Indice en cours
  const comptees = new Set(); // grilles déjà comptées dans les stats locales
  let etatSeq = 0;
  let reconnexionTentee = false;
  let vueClassement = { filtre: 'global', page: 0, seq: 0 };
  let uidVu = null;

  /* ---------- Réseau ---------- */
  // Jamais d'émission hors ligne : Socket.io la mettrait en file et la rejouerait sous une autre identité.
  function demander(nom, data = {}, delai = 8000) {
    return new Promise((resolve) => {
      if (typeof socket === 'undefined' || !socket.connected) { resolve({ ok: false, code: 'horsligne' }); return; }
      socket.timeout(delai).emit(`sdk:${nom}`, data, (err, res) => {
        resolve(err || !res || typeof res !== 'object' ? { ok: false, code: 'reseau' } : res);
      });
    });
  }
  const message = (code) => ERREURS[code] || 'Une erreur est survenue.';
  const erreur = (code) => granUI.toast(message(code), { type: 'erreur' });
  const uidCourant = () => { const u = granAuth.user(); return u ? u.id : null; };

  /* ---------- Outils de markup ---------- */
  const bouton = (cls, contenu, fn, attrs = {}) => el('button', { type: 'button', class: `key ${cls}`, onclick: fn, ...attrs }, contenu);
  function montrer(nom) {
    racine.querySelectorAll('[data-ecran]').forEach((s) => {
      const on = s.dataset.ecran === nom;
      s.hidden = !on;
      if (on) { s.classList.remove('ecran'); void s.offsetWidth; s.classList.add('ecran'); }
    });
    granUI.focusScreen(racine.querySelector(`[data-ecran="${nom}"]`));
    window.scrollTo(0, 0);
  }
  const ecranCourant = () => { const s = racine && racine.querySelector('[data-ecran]:not([hidden])'); return s ? s.dataset.ecran : null; };

  /* ---------- Construction (une seule fois) ---------- */
  function construire() {
    ui = {};
    ui.compte = el('div', { class: 'sdk-compte', role: 'status' });
    ui.niveaux = el('div', { class: 'sdk-niveaux' });
    const depart = el('section', { class: 'sdk-ecran', 'data-ecran': 'depart', 'aria-labelledby': 'sdk-titre' },
      el('div', { class: 'sdk-entete' },
        el('div', {},
          el('h1', { class: 'sdk-titre', id: 'sdk-titre' }, 'Sudoku'),
          el('p', { class: 'sdk-accroche' }, 'Chaque ligne, chaque colonne et chaque carré contient les chiffres de 1 à 9, une seule fois.')),
        bouton('key--principal', 'Classement', () => ouvrirClassement())),
      ui.compte, ui.niveaux);

    // Jeu
    ui.cases = Array.from({ length: 81 }, (_, i) => {
      const c = el('div', {
        class: 'sdk-case', role: 'gridcell', tabindex: '-1', 'data-i': i,
        onclick: () => choisir(i, true),
      },
      el('span', { class: 'sdk-chiffre', 'aria-hidden': 'true' }),
      el('span', { class: 'sdk-notes', 'aria-hidden': 'true' }, Array.from({ length: 9 }, () => el('span', {}))));
      if (colDe(i) % 3 === 2 && colDe(i) < 8) c.classList.add('sdk-case--bord-d');
      if (ligneDe(i) % 3 === 2 && ligneDe(i) < 8) c.classList.add('sdk-case--bord-b');
      return c;
    });
    ui.grille = el('div', { class: 'sdk-grille', role: 'grid', 'aria-label': 'Grille de sudoku', 'aria-rowcount': '9', 'aria-colcount': '9' },
      Array.from({ length: 9 }, (_, r) => el('div', { class: 'sdk-rangee', role: 'row' }, ui.cases.slice(r * 9, r * 9 + 9))));
    ui.voile = el('div', { class: 'sdk-voile', hidden: true },
      ui.voileTitre = el('p', { class: 'sdk-voile__titre', id: 'sdk-voile-titre' }, 'En pause'),
      ui.voileTexte = el('p', { class: 'sdk-voile__texte', id: 'sdk-voile-texte' }),
      ui.voileBouton = bouton('key--principal', 'Reprendre', () => reprendre(), { 'aria-describedby': 'sdk-voile-titre sdk-voile-texte' }));
    ui.niveau = el('h2', { class: 'sdk-niveau', tabindex: '-1' });
    ui.temps = el('span', { class: 'sdk-hud__val', role: 'timer' }, '0:00');
    ui.fautes = el('span', { class: 'sdk-hud__val' }, '0');
    ui.indices = el('span', { class: 'sdk-hud__val' }, '3');
    ui.sauvegarde = el('p', { class: 'sdk-sauvegarde' });
    ui.message = el('p', { class: 'sdk-message', role: 'status' });
    ui.annonce = el('p', { class: 'sr-only', 'aria-live': 'polite' });
    ui.touches = Array.from({ length: 9 }, (_, k) => el('button', { type: 'button', class: 'sdk-touche', onclick: () => saisir(k + 1) },
      el('span', { class: 'sdk-touche__chiffre' }, String(k + 1)),
      el('span', { class: 'sdk-touche__reste', 'aria-hidden': 'true' })));
    ui.bAnnuler = bouton('key--secondaire key--compact', 'Annuler', annuler);
    ui.bEffacer = bouton('key--secondaire key--compact', 'Effacer', effacer);
    ui.bNotes = bouton('key--secondaire key--compact sdk-bascule', 'Notes', basculerNotes, { 'aria-pressed': 'false' });
    ui.bIndice = bouton('key--secondaire key--compact', 'Indice', indice);
    ui.bVerifier = bouton('key--secondaire key--compact', 'Vérifier', verifier);
    ui.bPause = bouton('key--fantome key--compact', 'Pause', () => pause());
    const hud = (lib, val) => el('div', { class: 'sdk-hud__bloc' }, el('span', { class: 'sdk-hud__lib' }, lib), val);
    ui.commandes = el('div', { class: 'sdk-commandes' },
      el('div', { class: 'sdk-pave', role: 'group', 'aria-label': 'Chiffres' }, ui.touches),
      el('div', { class: 'sdk-outils', role: 'group', 'aria-label': 'Outils' }, ui.bNotes, ui.bEffacer, ui.bAnnuler, ui.bIndice, ui.bVerifier),
      el('p', { class: 'sdk-aide' }, 'Vérifier compte chaque chiffre faux comme une erreur. Un indice coûte plus cher.'),
      ui.sauvegarde);
    const jeu = el('section', { class: 'sdk-ecran sdk-jeu', 'data-ecran': 'jeu', 'aria-label': 'Partie en cours' },
      el('div', { class: 'sdk-barre' },
        bouton('key--fantome key--compact', 'Quitter', quitter),
        ui.niveau, ui.bPause),
      el('div', { class: 'sdk-hud' }, hud('Temps', ui.temps), hud('Erreurs', ui.fautes), hud('Indices', ui.indices)),
      el('div', { class: 'sdk-table' },
        el('div', { class: 'sdk-plateau' }, ui.grille, ui.voile, ui.message),
        ui.commandes),
      ui.annonce);

    // Fin
    ui.finTitre = el('h2', { class: 'sdk-titre sdk-titre--fin', id: 'sdk-fin-titre' });
    ui.finScore = el('p', { class: 'sdk-fin__score' });
    ui.finDetails = el('dl', { class: 'sdk-fin__details' });
    ui.finNote = el('p', { class: 'sdk-fin__note' });
    ui.finActions = el('div', { class: 'sdk-actions' });
    const fin = el('section', { class: 'sdk-ecran sdk-fin', 'data-ecran': 'fin', 'aria-labelledby': 'sdk-fin-titre' },
      ui.finTitre, ui.finScore, ui.finDetails, ui.finNote, ui.finActions);

    // Classement
    ui.filtres = FILTRES.map(([id, nom]) => el('button', { type: 'button', class: 'sdk-filtre', 'data-filtre': id, 'aria-pressed': 'false', onclick: () => chargerClassement(id, 0) }, nom));
    ui.moi = el('p', { class: 'sdk-moi' });
    ui.tableau = el('div', { class: 'sdk-tableau', 'aria-live': 'polite' });
    ui.pages = el('div', { class: 'sdk-pages' });
    const classement = el('section', { class: 'sdk-ecran', 'data-ecran': 'classement', 'aria-labelledby': 'sdk-cl-titre' },
      el('div', { class: 'sdk-barre' }, bouton('key--fantome key--compact', 'Retour', () => afficherDepart())),
      el('h2', { class: 'sdk-titre sdk-titre--fin', id: 'sdk-cl-titre' }, 'Classement'),
      el('p', { class: 'sdk-accroche' }, 'Tous les comptes qui ont joué au sudoku. Les points de chaque grille finie s’additionnent.'),
      el('div', { class: 'sdk-filtres', role: 'group', 'aria-label': 'Difficulté' }, ui.filtres),
      ui.moi, ui.tableau, ui.pages);

    // Confirmation (nouvelle grille, quitter une partie invité)
    ui.dialogue = el('dialog', { class: 'fenetre sur-papier sdk-dialogue', 'aria-labelledby': 'sdk-dlg-titre' },
      el('div', { class: 'fenetre__corps' },
        ui.dlgTitre = el('h2', { class: 'sdk-dialogue__titre', id: 'sdk-dlg-titre', tabindex: '-1' }),
        ui.dlgTexte = el('p', {}),
        el('div', { class: 'sdk-actions' },
          ui.dlgNon = bouton('key--secondaire', 'Annuler', () => repondre(false)),
          ui.dlgOui = bouton('key--danger', 'Continuer', () => repondre(true)))));
    ui.dialogue.addEventListener('close', () => { if (ui.dlgReponse) { const r = ui.dlgReponse; ui.dlgReponse = null; r(ui.dlgValeur === true); } });

    racine.replaceChildren(el('div', { class: 'sdk' }, depart, jeu, fin, classement, ui.dialogue));
  }

  function repondre(v) { ui.dlgValeur = v; granUI.closeDialog(ui.dialogue); }
  function confirmer(titre, texte, oui) {
    if (ui.dlgReponse) return Promise.resolve(false);
    ui.dlgTitre.textContent = titre;
    ui.dlgTexte.textContent = texte;
    ui.dlgOui.textContent = oui;
    ui.dlgValeur = false;
    return new Promise((resolve) => { ui.dlgReponse = resolve; granUI.openDialog(ui.dialogue); ui.dlgNon.focus(); });
  }

  /* ---------- Écran de départ ---------- */
  async function chargerEtat() {
    const seq = ++etatSeq;
    const uidAvant = uidCourant();
    const r = await demander('etat');
    if (seq !== etatSeq || !actif) return;
    if (r.ok) etat = { charge: true, connecte: r.connecte === true, parties: Array.isArray(r.parties) ? r.parties : [], panne: false };
    else etat = { charge: true, connecte: false, parties: [], panne: true, code: r.code };
    // Session présente mais socket invité (session lue trop tard, jeton refusé) : une seule nouvelle poignée de main.
    if (r.ok && !r.connecte && uidAvant && !reconnexionTentee && !granAuth.inGame()) {
      reconnexionTentee = true;
      socket.disconnect();
      socket.connect(); // « connect » rappelle chargerEtat()
      return;
    }
    if (r.ok && r.connecte) reconnexionTentee = false;
    // Autre compte, ou compte déconnecté : la grille à l'écran ne lui appartient pas.
    // Connecté : le serveur tranche (fin dont l'accusé s'est perdu, ou « introuvable »).
    if (partie && !partie.invite && !partie.finie && r.ok && !etat.parties.some((p) => p.gameId === partie.gameId)) {
      if (etat.connecte) synchroniser(true);
      else {
        fermerPartie();
        if (ecranCourant() === 'jeu') { afficherDepart(false); granUI.toast('Tu n’es plus connecté : ta grille t’attend sur ton compte.', { type: 'info' }); }
      }
    }
    peindreDepart();
  }

  function peindreDepart() {
    if (!ui.compte) return;
    const lignes = [];
    if (!etat.charge) lignes.push(el('p', {}, 'Connexion au serveur… Le premier réveil peut prendre une minute.'));
    else if (etat.panne) {
      lignes.push(el('p', {}, message(etat.code), uidCourant() ? ' Tu peux jouer, mais la grille ne sera pas gardée.' : ''),
        bouton('key--secondaire key--compact', 'Réessayer', () => { etat.charge = false; peindreDepart(); chargerEtat(); }));
    } else if (etat.connecte) lignes.push(el('p', {}, 'Ta progression est sauvegardée sur ton compte. Tu peux garder une grille en cours par difficulté.'));
    else {
      lignes.push(el('p', {}, uidCourant()
        ? 'Le serveur ne reconnaît pas ta session. Reconnecte-toi pour garder ta progression.'
        : 'Sans compte, ta grille est perdue quand tu quittes le jeu et tu n’apparais pas au classement.'));
      if (!uidCourant()) {
        lignes.push(el('div', { class: 'sdk-actions' },
          bouton('key--principal key--compact', 'Créer un compte', () => granAccount.open('signup')),
          bouton('key--secondaire key--compact', 'Me connecter', () => granAccount.open('signin'))));
      }
    }
    ui.compte.replaceChildren(...lignes);
    ui.compte.classList.toggle('sdk-compte--ok', etat.charge && etat.connecte);

    ui.niveaux.replaceChildren(...NIVEAUX.map((n) => {
      const p = etat.parties.find((x) => x.difficulte === n.id);
      const carte = el('article', { class: `sdk-carte sdk-carte--${n.id}`, 'aria-labelledby': `sdk-n-${n.id}` },
        el('h2', { class: 'sdk-carte__nom', id: `sdk-n-${n.id}` }, n.nom),
        el('p', { class: 'sdk-carte__aide' }, n.aide),
        el('p', { class: 'sdk-carte__points' }, n.points));
      const inactif = etat.charge ? null : true;
      if (p) {
        const vides = [...p.puzzle].filter((c) => c === '0').length;
        const posees = [...p.cells].filter((c) => c !== '0').length - (81 - vides);
        const pct = vides ? Math.round((posees / vides) * 100) : 0;
        carte.append(
          el('div', { class: 'sdk-progres', role: 'img', 'aria-label': `Grille remplie à ${pct} %` }, el('span', { style: `width:${pct}%` })),
          el('p', { class: 'sdk-carte__etat' }, `${pct} % · ${duree(p.elapsed)} · ${pluriel(p.mistakes, 'erreur')}`),
          el('div', { class: 'sdk-actions' },
            bouton('key--principal', 'Reprendre', () => ouvrir(p), { 'aria-label': `Reprendre la grille ${n.nom}` }),
            bouton('key--secondaire key--compact', 'Nouvelle', (e) => nouvelle(n.id, p, e.currentTarget), { 'aria-label': `Nouvelle grille ${n.nom}` })));
      } else {
        carte.append(el('div', { class: 'sdk-actions sdk-actions--bas' },
          bouton('key--principal', 'Jouer', (e) => nouvelle(n.id, null, e.currentTarget), { 'aria-label': `Jouer en ${n.nom}`, disabled: inactif })));
      }
      return carte;
    }));
  }

  function afficherDepart(recharger = true) {
    peindreDepart();
    montrer('depart');
    if (recharger) chargerEtat();
  }

  async function nouvelle(difficulte, existante, declencheur) {
    if (existante && !(await confirmer('Commencer une nouvelle grille ?', `Ta grille ${NOM[difficulte].toLowerCase()} en cours sera abandonnée, sans points.`, 'Nouvelle grille'))) return;
    const mien = jeton;
    if (declencheur) { declencheur.disabled = true; declencheur.setAttribute('aria-busy', 'true'); }
    try {
      if (etat.connecte && !etat.panne) {
        const r = await demander('nouvelle', { difficulte, remplacer: existante ? existante.gameId : undefined }, 12000);
        if (r.ok) remplacerPartie(r.partie);
        if (!actif || mien !== jeton) { if (actif && r.ok) peindreDepart(); return; } // le joueur est passé à autre chose
        if (r.ok) { ouvrir(r.partie); return; }
        if (r.code === 'existe' && r.partie) { remplacerPartie(r.partie); peindreDepart(); granUI.toast('Tu as déjà une grille en cours à ce niveau.', { type: 'info' }); return; }
        erreur(r.code);
        if (['connexion', 'indisponible', 'reseau', 'horsligne'].includes(r.code)) chargerEtat();
        return;
      }
      const r = await demander('invite', { difficulte }, 12000);
      if (!actif || mien !== jeton) return;
      if (!r.ok) { erreur(r.code); return; }
      ouvrir({ difficulte, puzzle: r.puzzle, cells: r.puzzle, notes: Array(81).fill(0), elapsed: 0, mistakes: 0, hinted: [], indicesMax: 3, solution: r.solution }, true);
    } finally {
      if (declencheur && declencheur.isConnected) { declencheur.disabled = false; declencheur.removeAttribute('aria-busy'); }
    }
  }

  function remplacerPartie(p) {
    etat.parties = etat.parties.filter((x) => x.difficulte !== p.difficulte).concat(p);
  }
  function retirerPartie(id) { etat.parties = etat.parties.filter((x) => x.gameId !== id); }

  /* ---------- Brouillon : ce que le serveur n'a pas encore reçu ---------- */
  function ecrireBrouillon(p = partie) {
    if (!p || p.invite) return;
    try { localStorage.setItem(CLE_BROUILLON + p.gameId, JSON.stringify({ rev: p.rev, prevOps: p.prevOps, cells: p.cells.join(''), notes: p.notes })); } catch { /* ignoré */ }
  }
  function effacerBrouillon(id) { try { localStorage.removeItem(CLE_BROUILLON + id); } catch { /* ignoré */ } }
  // Utilisable si le serveur n'a pas bougé, ou si l'écriture qui l'a fait bouger peut être la nôtre (accusé perdu) :
  // dans ce cas on ouvre avec l'ancienne révision et c'est le serveur qui tranche.
  function lireBrouillon(p) {
    try {
      const b = JSON.parse(localStorage.getItem(CLE_BROUILLON + p.gameId));
      if (!b || !Number.isInteger(b.rev) || !Array.isArray(b.prevOps)) return null;
      const prevOps = b.prevOps.filter((x) => typeof x === 'string' && x.length === 36).slice(-8);
      if (b.rev !== p.rev && !(b.rev < p.rev && prevOps.length)) return null;
      if (typeof b.cells !== 'string' || !/^[0-9]{81}$/.test(b.cells)) return null;
      if (!Array.isArray(b.notes) || b.notes.length !== 81 || !b.notes.every((n) => Number.isInteger(n) && n >= 0 && n <= 511)) return null;
      const cells = Array.from(b.cells, Number);
      for (let i = 0; i < 81; i++) {
        if (p.puzzle[i] !== '0' && b.cells[i] !== p.puzzle[i]) return null;
        if (p.hinted.includes(i)) cells[i] = Number(p.cells[i]);
      }
      return { rev: b.rev, prevOps, cells, notes: b.notes };
    } catch { return null; }
  }

  /* ---------- Partie ---------- */
  function ouvrir(p, invite = false) {
    jeton += 1;
    arreterMinuteries();
    partie = {
      invite, gameId: p.gameId || null, difficulte: p.difficulte, rev: p.rev || 0, puzzle: p.puzzle,
      cells: Array.from(p.cells, Number), notes: p.notes.slice(), elapsed: p.elapsed, mistakes: p.mistakes,
      hinted: p.hinted.slice(), indicesMax: p.indicesMax, solution: invite ? p.solution : null,
      fautes: new Set(), vues: new Set(), historique: [], depuis: null, pause: false, gele: false, finie: false,
      sale: false, prevOps: [], version: 0, avertiPleine: false, rejouer: false, brouillon: false,
    };
    const b = invite ? null : lireBrouillon(p);
    if (b) Object.assign(partie, { rev: b.rev, prevOps: b.prevOps, cells: b.cells, notes: b.notes.slice(), sale: true, brouillon: true });
    else if (!invite) effacerBrouillon(p.gameId);
    modeNotes = false;
    sel = partie.cells.findIndex((v) => !v);
    if (sel < 0) sel = 40;
    ui.bNotes.setAttribute('aria-pressed', 'false');
    ui.niveau.textContent = NOM[partie.difficulte];
    ui.message.textContent = '';
    ui.grille.classList.remove('sdk-grille--notes');
    leverVoile();
    peindre();
    montrer('jeu');
    marquerSauvegarde(invite ? 'invite' : 'ok');
    demarrerTemps();
    if (!invite) synchroniser(); // prend la main sur la grille et lance le temps côté serveur
    granRouter.setLeaveGuard(invite ? gardeInvite : null);
  }

  async function gardeInvite() {
    if (!partie || !partie.invite || partie.finie || !partie.historique.length) return true;
    return confirmer('Quitter la grille ?', 'Sans compte, ta progression n’est pas gardée.', 'Quitter');
  }

  function fermerPartie() {
    arreterMinuteries();
    partie = null;
  }
  function arreterMinuteries() {
    clearInterval(horloge); clearInterval(battement); clearTimeout(minuterieSauve);
    horloge = battement = minuterieSauve = null;
  }
  const texte = () => partie.cells.join('');
  const fixe = (i) => partie.puzzle[i] !== '0' || partie.hinted.includes(i);
  const jouable = () => partie && !partie.finie && !partie.pause && !partie.gele;

  /* Temps affiché ; le serveur tient le sien (celui qui compte). */
  function tempsAffiche() {
    if (!partie) return 0;
    const ecart = partie.depuis === null ? 0 : (Date.now() - partie.depuis) / 1000;
    return partie.elapsed + Math.floor(Math.max(0, partie.invite ? ecart : Math.min(ecart, MAX_ECART_S)));
  }
  const peindreTemps = () => { if (partie) ui.temps.textContent = duree(tempsAffiche()); };
  function demarrerTemps() {
    if (!partie || partie.finie) return;
    partie.depuis = Date.now();
    clearInterval(horloge);
    horloge = setInterval(peindreTemps, 500);
    clearInterval(battement);
    battement = partie.invite ? null : setInterval(() => synchroniser(), BATTEMENT_MS);
    peindreTemps();
  }
  function figerTemps() {
    if (!partie || partie.depuis === null) return;
    partie.elapsed = tempsAffiche();
    partie.depuis = null;
    clearInterval(horloge); clearInterval(battement);
    peindreTemps();
  }

  function voile(titre, texteVoile, libelle) {
    ui.voileTitre.textContent = titre;
    ui.voileTexte.textContent = texteVoile;
    ui.voileBouton.textContent = libelle;
    ui.voile.hidden = false;
    ui.grille.inert = true;
    ui.commandes.inert = true;
    ui.bPause.hidden = true;
    ui.grille.classList.add('sdk-grille--masquee');
    // La grille devient inerte : le focus irait au <body>. Sauf si une fenêtre (compte) est ouverte.
    if (actif && ecranCourant() === 'jeu' && !document.querySelector('dialog[open]')) ui.voileBouton.focus({ preventScroll: true });
  }
  function leverVoile() {
    ui.voile.hidden = true;
    ui.grille.inert = false;
    ui.commandes.inert = false;
    ui.bPause.hidden = false;
    ui.grille.classList.remove('sdk-grille--masquee');
  }

  function pause(auto = false) {
    if (!jouable()) return;
    figerTemps();
    partie.pause = true;
    voile('En pause', auto ? 'Le chrono s’est arrêté quand tu as quitté l’onglet.' : 'Le chrono est arrêté et la grille cachée.', 'Reprendre');
    if (!partie.invite) synchroniser(true);
  }
  async function reprendre() {
    if (!partie) return;
    if (partie.gele) { // grille ouverte ailleurs : reprise explicite depuis la version du serveur
      ui.voileBouton.disabled = true;
      const r = await demander('etat');
      ui.voileBouton.disabled = false;
      if (!actif || !partie || !partie.gele) return;
      if (!r.ok) { erreur(r.code); return; }
      const p = (r.parties || []).find((x) => x.gameId === partie.gameId);
      etat = { ...etat, charge: true, connecte: r.connecte === true, parties: r.parties || [], panne: false };
      if (!etat.connecte) { fermerPartie(); afficherDepart(false); granUI.toast('Tu n’es plus connecté : ta grille t’attend sur ton compte.', { type: 'info' }); return; }
      effacerBrouillon(partie.gameId);
      if (!p) { fermerPartie(); afficherDepart(false); granUI.toast('Cette grille est terminée ou abandonnée.', { type: 'info' }); return; }
      ouvrir(p);
      return;
    }
    partie.pause = false;
    leverVoile();
    demarrerTemps();
    if (!partie.invite) synchroniser(true);
    ui.cases[sel].focus({ preventScroll: true });
  }

  /* ---------- Sauvegarde ---------- */
  function marquerSauvegarde(mode) {
    const textes = {
      ok: 'Progression sauvegardée', attente: 'Sauvegarde…', hors: 'Hors ligne : tes derniers coups partiront dès que possible',
      invite: 'Partie invité : progression non gardée',
      refus: 'Sauvegarde refusée : quitte la grille puis reprends-la.',
    };
    ui.sauvegarde.textContent = textes[mode] || '';
    ui.sauvegarde.dataset.mode = mode;
  }
  function programmerSauvegarde() {
    if (!partie || partie.invite) return;
    partie.sale = true;
    partie.version += 1;
    ecrireBrouillon();
    marquerSauvegarde('attente');
    clearTimeout(minuterieSauve);
    minuterieSauve = setTimeout(() => synchroniser(), DELAI_SAUVE_MS);
  }

  // Une écriture à la fois : la révision change à chaque accusé. L'envoi garde sa partie, même si l'écran l'a quittée.
  function mettreEnFile(p, nom, extra) {
    enFile += 1;
    const r = chaine.then(() => ecrire(p, nom, extra));
    chaine = r.catch((e) => console.error(e)).then(() => {
      enFile -= 1;
      if (!enFile && partie && partie.rejouer) { partie.rejouer = false; synchroniser(); }
    });
    return r;
  }
  // `forcer` : part après les envois en attente. Sinon, un envoi déjà en route suffit et on renvoie l'état frais ensuite.
  async function synchroniser(forcer = false) {
    if (!partie || partie.invite || partie.finie || partie.gele) return;
    if (enFile && !forcer) { partie.rejouer = true; return; }
    clearTimeout(minuterieSauve);
    await mettreEnFile(partie, 'sauver');
  }

  async function ecrire(p, nom, extra = {}) {
    if (p.finie || p.gele) return { ok: false, code: 'annule' };
    const version = p.version;
    const op = uuid();
    const charge = {
      gameId: p.gameId, rev: p.rev, op, prevOps: p.prevOps.slice(), cells: p.cells.join(''), notes: p.notes.slice(),
      actif: partie === p && !p.pause && actif && !document.hidden, ...extra,
    };
    // Noté avant l'envoi : si l'accusé se perd (réseau, page fermée), l'opération reste reconnaissable.
    p.prevOps = p.prevOps.concat(op).slice(-8);
    if (p.sale) ecrireBrouillon(p);
    const r = await demander(nom, charge);
    r.envoye = charge.cells;
    const alEcran = partie === p;
    if (r.ok && r.fin) { terminer(p, r.fin, alEcran); return r; }
    if (r.ok) {
      p.rev = r.rev;
      p.prevOps = [];
      p.brouillon = false;
      p.mistakes = r.mistakes;
      p.elapsed = r.elapsed;
      if (p.depuis !== null) p.depuis = Date.now();
      if (r.partie) adopterIndices(p, r.partie);
      if (p.version === version) { p.sale = false; effacerBrouillon(p.gameId); } else ecrireBrouillon(p);
      majEtat(p);
      if (!alEcran) {
        // Même grille rouverte entre-temps : elle continue depuis cette révision.
        if (partie && partie.gameId === p.gameId && partie.rev < p.rev) {
          partie.rev = p.rev;
          partie.prevOps = [];
          adopterIndices(partie, { hinted: p.hinted, cells: p.cells });
        }
        if (actif && ecranCourant() === 'depart') peindreDepart();
        return r;
      }
      marquerSauvegarde(p.sale ? 'attente' : 'ok');
      peindreHud();
      peindreTemps();
      if (nom === 'sauver' && p.version === version && p.cells.every(Boolean) && !p.avertiPleine) {
        p.avertiPleine = true;
        dire('La grille est pleine, mais il reste au moins une erreur.');
      }
      return r;
    }
    // Jamais partie ou refusée avant écriture : cette opération ne sera pas dans la base.
    if (['horsligne', 'limite', 'occupe', 'invalide', 'indices'].includes(r.code)) p.prevOps = p.prevOps.filter((x) => x !== op);
    if (p.sale) ecrireBrouillon(p);
    if (!alEcran) return r;
    if (r.code === 'conflit') geler(p, r.partie);
    else if (r.code === 'introuvable') {
      retirerPartie(p.gameId);
      effacerBrouillon(p.gameId);
      fermerPartie();
      if (actif) { afficherDepart(); granUI.toast(message('introuvable'), { type: 'info' }); }
    } else if (r.code === 'connexion') { marquerSauvegarde('hors'); chargerEtat(); } else if (r.code === 'invalide') marquerSauvegarde('refus');
    else if (r.code !== 'indices') {
      marquerSauvegarde(r.code === 'limite' || r.code === 'occupe' ? 'attente' : 'hors');
      clearTimeout(minuterieSauve);
      if (!p.pause) minuterieSauve = setTimeout(() => synchroniser(), 6000);
    }
    return r;
  }

  // Indices accordés par le serveur et absents d'ici (réponse perdue, ou réponse à « Indice »).
  function adopterIndices(p, serveur) {
    for (const i of serveur.hinted) {
      if (p.hinted.includes(i)) continue;
      p.hinted.push(i);
      poser(p, i, Number(serveur.cells[i]));
      p.version += 1; // notes voisines nettoyées : à renvoyer
      p.sale = true;
    }
    if (partie === p) peindre();
  }

  function majEtat(p) {
    etat.parties = etat.parties.map((x) => (x.gameId === p.gameId
      ? { ...x, rev: p.rev, cells: p.cells.join(''), notes: p.notes.slice(), elapsed: p.depuis === null ? p.elapsed : tempsAffiche(), mistakes: p.mistakes, hinted: p.hinted.slice() } : x));
  }

  function geler(p, serveur) {
    if (serveur) remplacerPartie(serveur);
    figerTemps();
    p.gele = true;
    arreterMinuteries();
    effacerBrouillon(p.gameId);
    if (p.brouillon && serveur) { // brouillon périmé relu à l'ouverture : la version du serveur est la bonne
      ouvrir(serveur);
      granUI.toast('Ta grille avait avancé ailleurs : version la plus récente chargée.', { type: 'info' });
      return;
    }
    voile('Grille ouverte ailleurs', 'Cette grille a avancé dans un autre onglet ou sur un autre appareil.', 'Reprendre ici');
  }

  /* ---------- Saisie ---------- */
  function dire(t) { ui.message.textContent = t; }

  function choisir(i, focus = false) {
    sel = i;
    peindre();
    if (focus) ui.cases[i].focus({ preventScroll: true });
  }

  function photo() {
    partie.historique.push({ cells: partie.cells.slice(), notes: partie.notes.slice(), sel });
    if (partie.historique.length > 200) partie.historique.shift();
  }
  function apresCoup() {
    partie.avertiPleine = false;
    dire('');
    peindre();
    if (partie.invite) { finInvite(); return; }
    programmerSauvegarde();
    if (partie.cells.every(Boolean) && !doublons().size) synchroniser(true); // grille pleine : fin possible, on n'attend pas
  }

  function saisir(v) {
    if (!jouable()) return;
    if (fixe(sel)) { granUI.shake(ui.cases[sel]); return; }
    if (modeNotes) {
      if (partie.cells[sel]) return;
      photo();
      partie.notes[sel] ^= 1 << (v - 1);
      apresCoup();
      return;
    }
    if (partie.cells[sel] === v) { effacer(); return; }
    photo();
    poser(partie, sel, v);
    ui.annonce.textContent = `${v} posé, ligne ${ligneDe(sel) + 1}, colonne ${colDe(sel) + 1}${doublons().has(sel) ? ', en double' : ''}.`;
    apresCoup();
  }
  function poser(p, i, v) {
    p.cells[i] = v;
    p.notes[i] = 0;
    p.fautes.delete(i);
    const bit = 1 << (v - 1);
    for (const j of VOISINS[i]) p.notes[j] &= ~bit; // les notes devenues impossibles disparaissent
  }
  function effacer() {
    if (!jouable() || fixe(sel) || (!partie.cells[sel] && !partie.notes[sel])) return;
    photo();
    partie.cells[sel] = 0;
    partie.notes[sel] = 0;
    partie.fautes.delete(sel);
    ui.annonce.textContent = 'Case effacée.';
    apresCoup();
  }
  function annuler() {
    if (!jouable() || !partie.historique.length) return;
    const h = partie.historique.pop();
    // Une case donnée par un indice entre-temps reste en place.
    partie.cells = h.cells.map((v, i) => (fixe(i) ? partie.cells[i] : v));
    partie.notes = h.notes.map((n, i) => (fixe(i) ? 0 : n));
    partie.fautes.clear();
    sel = h.sel;
    ui.annonce.textContent = 'Coup annulé.';
    apresCoup();
  }
  function basculerNotes() {
    modeNotes = !modeNotes;
    ui.bNotes.setAttribute('aria-pressed', String(modeNotes));
    ui.grille.classList.toggle('sdk-grille--notes', modeNotes);
    ui.annonce.textContent = modeNotes ? 'Mode notes activé.' : 'Mode notes désactivé.';
  }

  // aria-disabled plutôt que disabled : le bouton garde le focus.
  async function occupe(fn) {
    occupation = true;
    peindreHud();
    try { await fn(); } finally { occupation = false; if (partie) peindreHud(); }
  }

  function verifier() {
    if (!jouable() || occupation) return;
    occupe(async () => {
      const p = partie;
      if (p.invite) { montrerFautes(p.cells.map((v, i) => (v && String(v) !== p.solution[i] ? i : -1)).filter((i) => i >= 0), p.cells.join('')); return; }
      clearTimeout(minuterieSauve);
      const r = await mettreEnFile(p, 'verifier');
      if (partie !== p || p.finie) return;
      if (r.ok) montrerFautes(r.faux || [], r.envoye); // plateau de l'envoi : il a pu changer depuis
      else if (ERREURS[r.code]) erreur(r.code);
    });
  }
  function montrerFautes(faux, avant) {
    const p = partie;
    if (p.invite) {
      faux.forEach((i) => p.vues.add(i * 10 + p.cells[i])); // même règle que le serveur : un couple (case, chiffre) compte une fois
      p.mistakes = p.vues.size;
    }
    p.fautes = new Set(faux.filter((i) => String(p.cells[i]) === avant[i]));
    const t = faux.length ? `${pluriel(faux.length, 'chiffre')} faux.` : p.cells.some((v) => v) ? 'Aucune erreur pour l’instant.' : 'Rien à vérifier.';
    dire(t);
    peindre();
  }

  function indice() {
    if (!jouable() || occupation) return;
    if (partie.hinted.length >= partie.indicesMax) { erreur('indices'); return; }
    if (fixe(sel)) { dire('Choisis une case vide, puis demande un indice.'); return; }
    occupe(async () => {
      const p = partie;
      const cible = sel;
      if (p.invite) {
        poser(p, cible, Number(p.solution[cible]));
        p.hinted.push(cible);
        peindre();
        annoncerIndice(p, cible);
        finInvite();
        return;
      }
      clearTimeout(minuterieSauve);
      const r = await mettreEnFile(p, 'indice', { cell: cible });
      if (partie !== p || p.finie) return;
      if (r.ok && p.hinted.includes(cible)) { annoncerIndice(p, cible); if (p.sale) programmerSauvegarde(); } else if (!r.ok && ERREURS[r.code]) erreur(r.code);
    });
  }
  function annoncerIndice(p, i) {
    ui.annonce.textContent = `Indice : ${p.cells[i]} en ligne ${ligneDe(i) + 1}, colonne ${colDe(i) + 1}.`;
    dire('');
  }

  /* ---------- Fin ---------- */
  function finInvite() {
    const p = partie;
    if (p.finie || texte() !== p.solution) return;
    figerTemps();
    terminer(p, { difficulte: p.difficulte, score: null, elapsed: p.elapsed, mistakes: p.mistakes, indices: p.hinted.length }, true);
  }

  function terminer(p, fin, afficher) {
    if (p.finie) return;
    p.finie = true;
    if (p.gameId) { retirerPartie(p.gameId); effacerBrouillon(p.gameId); }
    if (partie === p) arreterMinuteries();
    if (!p.gameId || !comptees.has(p.gameId)) granStats.enregistrer('sudoku', { score: p.invite ? 0 : fin.score, gagne: true, manches: 1, meta: { difficulte: p.difficulte }, serveur: false });
    if (p.gameId) comptees.add(p.gameId);
    if (!afficher || !actif) { if (actif && ecranCourant() === 'depart') peindreDepart(); return; }
    leverVoile();
    ui.finTitre.textContent = 'Grille résolue';
    ui.finScore.hidden = p.invite;
    if (!p.invite) { ui.finScore.replaceChildren(el('span', { class: 'sdk-fin__nombre' }, '0'), ' points'); granUI.countUp(ui.finScore.firstChild, fin.score); }
    const ligne = (dt, dd) => el('div', {}, el('dt', {}, dt), el('dd', {}, dd));
    ui.finDetails.replaceChildren(ligne('Difficulté', NOM[fin.difficulte]), ligne('Temps', duree(fin.elapsed)), ligne('Erreurs', String(fin.mistakes)), ligne('Indices', String(fin.indices)));
    ui.finNote.textContent = p.invite ? 'Connecte-toi pour garder tes prochaines grilles et entrer au classement.'
      : fin.record ? 'Ce temps compte pour ton meilleur chrono.'
        : 'Pour entrer au meilleur chrono : aucun indice et 3 erreurs au plus.';
    ui.finActions.replaceChildren(
      bouton('key--principal', 'Nouvelle grille', (e) => nouvelle(p.difficulte, null, e.currentTarget)),
      p.invite && !uidCourant() ? bouton('key--secondaire', 'Créer un compte', () => granAccount.open('signup')) : bouton('key--secondaire', 'Voir le classement', () => ouvrirClassement()),
      bouton('key--fantome', 'Changer de niveau', () => afficherDepart()));
    granRouter.setLeaveGuard(null);
    montrer('fin');
  }

  async function quitter() {
    const p = partie;
    if (!p) { afficherDepart(); return; }
    if (p.invite) {
      if (!(await gardeInvite())) return;
      granRouter.setLeaveGuard(null);
    } else if (!p.gele && !p.finie) {
      figerTemps();
      p.pause = true; // « actif: false » côté serveur
      majEtat(p);
      await Promise.race([synchroniser(true), new Promise((r) => setTimeout(r, 1500))]);
      if (partie !== p || p.finie) return; // la grille s'est terminée ou a disparu pendant l'envoi
    }
    leverVoile();
    fermerPartie();
    afficherDepart();
  }

  /* ---------- Rendu ---------- */
  function doublons() {
    const d = new Set();
    for (let i = 0; i < 81; i++) {
      const v = partie.cells[i];
      if (v && VOISINS[i].some((j) => partie.cells[j] === v)) d.add(i);
    }
    return d;
  }
  function peindreHud() {
    ui.fautes.textContent = String(partie.mistakes);
    const reste = partie.indicesMax - partie.hinted.length;
    ui.indices.textContent = String(reste);
    ui.bIndice.textContent = `Indice (${reste})`;
    ui.bIndice.setAttribute('aria-disabled', String(reste <= 0 || occupation));
    ui.bVerifier.setAttribute('aria-disabled', String(occupation));
    ui.bAnnuler.disabled = !partie.historique.length;
  }
  function peindre() {
    if (!partie) return;
    const d = doublons();
    const valeur = partie.cells[sel];
    const voisins = new Set(VOISINS[sel]);
    ui.cases.forEach((c, i) => {
      const v = partie.cells[i];
      const donne = partie.puzzle[i] !== '0';
      const ind = partie.hinted.includes(i);
      const faute = partie.fautes.has(i);
      c.firstChild.textContent = v || '';
      const notes = v ? 0 : partie.notes[i];
      c.lastChild.hidden = !notes;
      if (notes) [...c.lastChild.children].forEach((n, k) => { n.textContent = notes & (1 << k) ? k + 1 : ''; n.classList.toggle('sdk-note--meme', !!valeur && k + 1 === valeur); });
      c.classList.toggle('sdk-case--donnee', donne);
      c.classList.toggle('sdk-case--indice', ind);
      c.classList.toggle('sdk-case--faute', faute);
      c.classList.toggle('sdk-case--double', d.has(i) && !donne);
      c.classList.toggle('sdk-case--double-donnee', d.has(i) && donne);
      c.classList.toggle('sdk-case--choisie', i === sel);
      c.classList.toggle('sdk-case--voisine', voisins.has(i));
      c.classList.toggle('sdk-case--meme', !!v && v === valeur && i !== sel);
      c.tabIndex = i === sel ? 0 : -1;
      c.setAttribute('aria-selected', String(i === sel));
      c.setAttribute('aria-readonly', String(donne || ind));
      const listeNotes = notes ? `, notes ${Array.from({ length: 9 }, (_, k) => k + 1).filter((k) => notes & (1 << (k - 1))).join(' ')}` : '';
      c.setAttribute('aria-label', `Ligne ${ligneDe(i) + 1}, colonne ${colDe(i) + 1}, ${v || 'vide'}${donne ? ', donnée' : ind ? ', indice' : ''}${faute ? ', faux' : ''}${d.has(i) ? ', en double' : ''}${listeNotes}`);
    });
    ui.touches.forEach((b, k) => {
      const reste = 9 - partie.cells.filter((v) => v === k + 1).length;
      b.lastChild.textContent = reste > 0 ? String(reste) : '✓';
      b.classList.toggle('sdk-touche--finie', reste <= 0);
      b.setAttribute('aria-label', reste > 0 ? `${k + 1}, reste ${reste}` : `${k + 1}, complet`);
    });
    peindreHud();
    peindreTemps();
  }

  /* ---------- Classement ---------- */
  function ouvrirClassement() {
    montrer('classement');
    chargerClassement('global', 0);
  }
  async function chargerClassement(filtre, page) {
    const seq = ++vueClassement.seq;
    vueClassement.filtre = filtre;
    vueClassement.page = page;
    ui.filtres.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filtre === filtre)));
    ui.tableau.setAttribute('aria-busy', 'true');
    if (!ui.tableau.querySelector('table')) ui.tableau.replaceChildren(el('p', { class: 'sdk-vide' }, 'Chargement du classement…'));
    const r = await demander('classement', { filtre, page });
    if (seq !== vueClassement.seq || !actif) return;
    ui.tableau.removeAttribute('aria-busy');
    ui.pages.replaceChildren();
    if (!r.ok) {
      ui.moi.textContent = '';
      ui.tableau.replaceChildren(el('p', { class: 'sdk-vide' }, ['limite', 'reseau', 'horsligne'].includes(r.code) ? message(r.code) : 'Le classement est indisponible pour le moment.'),
        bouton('key--secondaire key--compact', 'Réessayer', () => chargerClassement(filtre, page)));
      return;
    }
    peindreClassement(r, filtre, page);
  }

  const rangTexte = (n) => (n === 1 ? '1er' : `${n}e`);
  function peindreClassement(r, filtre, page) {
    const moi = r.moi;
    ui.moi.textContent = moi ? `Tu es ${rangTexte(moi.rang)} sur ${nbNombre(r.total)} avec ${pluriel(moi.points, 'point')}.`
      : etat.connecte ? 'Tu n’es pas encore classé ici : pose ton premier chiffre.'
        : 'Connecte-toi et joue une grille pour entrer au classement.';
    if (!r.lignes.length) {
      ui.tableau.replaceChildren(el('p', { class: 'sdk-vide' }, page ? 'Cette page est vide.' : 'Personne n’a encore joué ici. La première place est libre.'));
    } else {
      const th = (t, cls) => el('th', { scope: 'col', class: cls || null }, t);
      const temps = filtre === 'global' ? NIVEAUX.map((n) => n.id) : [filtre];
      ui.tableau.replaceChildren(el('div', { class: 'sdk-defile', tabindex: '0', role: 'region', 'aria-label': 'Tableau du classement' }, el('table', {},
        el('thead', {}, el('tr', {}, th('Rang'), th('Joueur', 'sdk-col-joueur'), th('Points'), th('Grilles'),
          temps.map((t) => th(filtre === 'global' ? `Chrono ${NOM[t].toLowerCase()}` : 'Meilleur chrono', 'sdk-col-temps')))),
        el('tbody', {}, r.lignes.map((l) => {
          const mienne = !!moi && moi.pseudo === l.pseudo;
          return el('tr', { class: mienne ? 'sdk-ligne--moi' : null },
            el('td', {}, el('span', { class: `sdk-rang${l.rang <= 3 && l.points ? ` sdk-rang--${l.rang}` : ''}` }, String(l.rang))),
            el('th', { scope: 'row', class: 'sdk-col-joueur' }, l.pseudo, mienne ? el('span', { class: 'sdk-toi' }, 'toi') : null),
            el('td', { class: 'sdk-points' }, nbNombre(l.points)),
            el('td', {}, nbNombre(l.finies)),
            temps.map((t) => el('td', { class: 'sdk-col-temps' }, l.temps[t] == null ? el('span', { class: 'sdk-rien' }, 'aucun') : duree(l.temps[t]))));
        })))));
    }
    const pages = Math.max(1, Math.ceil(r.total / r.parPage));
    if (pages > 1) {
      ui.pages.replaceChildren(
        bouton('key--secondaire key--compact', 'Précédent', () => chargerClassement(filtre, page - 1), { disabled: page <= 0 }),
        el('span', {}, `Page ${page + 1} sur ${pages}`),
        bouton('key--secondaire key--compact', 'Suivant', () => chargerClassement(filtre, page + 1), { disabled: page >= pages - 1 }));
      if (moi && Math.floor((moi.pos - 1) / r.parPage) !== page) {
        ui.pages.append(bouton('key--fantome key--compact', 'Ma place', () => chargerClassement(filtre, Math.floor((moi.pos - 1) / r.parPage))));
      }
    }
  }

  /* ---------- Clavier ---------- */
  function onKey(e) {
    if (!partie || ecranCourant() !== 'jeu' || e.altKey || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); annuler(); }
      return;
    }
    if (!jouable()) return;
    const deplacements = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 };
    if (Object.hasOwn(deplacements, e.key)) {
      e.preventDefault();
      const r = ligneDe(sel); const c = colDe(sel);
      if (e.key === 'ArrowUp') choisir(((r + 8) % 9) * 9 + c, true);
      else if (e.key === 'ArrowDown') choisir(((r + 1) % 9) * 9 + c, true);
      else if (e.key === 'ArrowLeft') choisir(r * 9 + (c + 8) % 9, true);
      else choisir(r * 9 + (c + 1) % 9, true);
      return;
    }
    // Chiffre : e.key (pavé numérique, QWERTY) ou rangée du haut d'un clavier AZERTY (e.code, sans Maj).
    if (e.repeat) return;
    const m = /^[1-9]$/.test(e.key) ? e.key : (/^Digit([1-9])$/.exec(e.code) || [])[1];
    if (m) { e.preventDefault(); saisir(Number(m)); return; }
    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') { e.preventDefault(); effacer(); } else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); basculerNotes(); } else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); pause(); }
  }

  /* ---------- Cycle de vie ---------- */
  function onVisibilite() {
    if (document.hidden) pause(true);
  }
  function onPageHide() {
    if (!partie || partie.invite || partie.finie || partie.gele) return;
    partie.pause = true; // envoi de dernière minute ; le brouillon couvre un échec
    figerTemps();
    if (partie.sale) ecrireBrouillon();
    synchroniser(true);
    voile('En pause', 'Le chrono est arrêté et la grille cachée.', 'Reprendre');
  }
  // Reconnexion (réseau, changement de compte) : l'identité du socket a pu changer.
  async function onConnect() {
    if (!actif) return;
    await chargerEtat();
    if (partie && !partie.invite && partie.sale) synchroniser();
  }
  function onSession() {
    const uid = uidCourant();
    if (uid === uidVu) return; // simple rafraîchissement du jeton
    const avant = uidVu;
    uidVu = uid;
    reconnexionTentee = false;
    if (!actif) return;
    if (partie && partie.invite && !partie.finie && uid && !avant) granUI.toast('Les grilles commencées en invité ne sont pas sauvegardées. Ta prochaine le sera.', { type: 'info', duree: 8000 });
    if (uid && etat.charge && !etat.connecte) chargerEtat(); // session connue après coup, sans nouvelle poignée de main
    else peindreDepart();
  }
  granAuth.onChange(onSession);

  granRouter.register('sudoku', {
    enter() {
      racine = document.querySelector('[data-vue="sudoku"] [data-montage]');
      if (!racine) return;
      if (!racine.querySelector('.sdk')) construire();
      actif = true;
      jeton += 1;
      uidVu = uidCourant();
      reconnexionTentee = false;
      etat = { charge: false, connecte: false, parties: [], panne: false };
      fermerPartie();
      leverVoile();
      document.addEventListener('keydown', onKey);
      document.addEventListener('visibilitychange', onVisibilite);
      window.addEventListener('pagehide', onPageHide);
      socket.on('connect', onConnect);
      afficherDepart(socket.connected);
      if (!socket.connected) setTimeout(() => { if (actif && !etat.charge) chargerEtat(); }, 20000);
    },
    leave() {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibilite);
      window.removeEventListener('pagehide', onPageHide);
      socket.off('connect', onConnect);
      if (ui.dialogue && ui.dialogue.open) ui.dialogue.close();
      let fini = Promise.resolve();
      if (partie && !partie.invite && !partie.finie && !partie.gele) {
        figerTemps();
        partie.pause = true;
        fini = synchroniser(true);
      }
      actif = false;
      jeton += 1;
      etatSeq += 1;
      vueClassement.seq += 1;
      fermerPartie(); // l'envoi en file garde sa propre référence
      Promise.race([fini, new Promise((r) => setTimeout(r, 1000))]).then(() => granAuth.flushReconnect());
    },
  });
})();
