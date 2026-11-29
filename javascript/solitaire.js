// Solitaire (Klondike, solo) : interface. Les règles sont dans solitaire-logique.js (granSolitaire). Chargé par la route.
// 52 cartes persistantes placées par translation (jamais recréées) : glisser, toucher puis toucher, double-clic ou clavier.
// Une partie est gardée dans le localStorage ; elle compte une seule fois (victoire, ou abandon si elle a commencé).
(() => {
  const { el } = granUI;
  const G = granSolitaire;
  const CLE = 'granGames:solitaire:partie';
  const CLE_COMPTEES = 'granGames:solitaire:comptees'; // parties déjà enregistrées (évite un doublon après rechargement ou dans deux onglets)
  const MAX_COMPTEES = 50;
  const MAX_HISTORIQUE = 500;
  const RATIO = 1.4;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const FORMES = [
    'M12 2C17 8 22 11 22 15.5A4.6 4.6 0 0 1 13.2 17.2L15 22H9L10.8 17.2A4.6 4.6 0 0 1 2 15.5C2 11 7 8 12 2Z',
    'M12 21.5C5 15.5 2 11.5 2 7.6A5.1 5.1 0 0 1 12 6A5.1 5.1 0 0 1 22 7.6C22 11.5 19 15.5 12 21.5Z',
    'M12 1L21 12L12 23L3 12Z',
    'M12 1.5A5 5 0 0 1 15.9 9.6A5 5 0 1 1 13.2 16.6L15 22H9L10.8 16.6A5 5 0 1 1 8.1 9.6A5 5 0 0 1 12 1.5Z',
  ];
  const FIGURES = { 10: 'M1 20Q20 27 39 20L34 13Q33 2 20 2Q7 2 6 13Z', 11: 'M1 24V13Q20 -7 39 13V24ZM20 -3A3 3 0 1 0 20 -9A3 3 0 1 0 20 -3Z', 12: 'M0 24V3L10 13L20 -3L30 13L40 3V24Z' };
  const COINS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'V', 'D', 'R'];
  const paire = (y) => [[30, y], [70, y]];
  const bords = [...paire(40), ...paire(100)];
  const quatre = [...bords, ...paire(60), ...paire(80)];
  const POINTS = {
    1: [[50, 40], [50, 100]], 2: [[50, 40], [50, 70], [50, 100]], 3: bords, 4: [...bords, [50, 70]], 5: [...bords, ...paire(70)],
    6: [...bords, ...paire(70), [50, 55]], 7: [...bords, ...paire(70), [50, 55], [50, 85]], 8: [...quatre, [50, 70]], 9: [...quatre, [50, 50], [50, 90]],
  };
  const TIRAGES = [
    { n: 1, nom: 'Tirage 1', aide: 'Une carte à la fois. La version la plus accessible.', points: 'Recycler la défausse coûte 100 points.' },
    { n: 3, nom: 'Tirage 3', aide: 'Trois cartes à la fois, seule celle du dessus se joue.', points: 'Trois recyclages gratuits, puis 20 points chacun.' },
  ];
  const REGLES = [
    'Le but : monter les quatre couleurs sur les fondations, de l’As au Roi.',
    'Dans les colonnes, on pose une carte sur une carte juste au-dessus en valeur et de teinte opposée (un 7 rouge sur un 8 noir).',
    'Une carte visible se déplace avec toutes celles qui la couvrent.',
    'Une colonne vide n’accepte qu’un Roi, seul ou avec sa suite.',
    'La carte cachée qui se retrouve au-dessus de sa colonne se retourne.',
    'Le talon se tire autant de fois que tu veux : la défausse est retournée sans être mélangée.',
    'La dernière carte d’une fondation peut redescendre dans une colonne, pour 15 points.',
    'Points : 10 par carte montée, 5 par carte retournée, 5 de la défausse vers une colonne.',
    'Comme avec un vrai paquet, certaines donnes n’ont pas de solution.',
  ];

  let racine = null;
  let ui = {};
  let actif = false; // la vue est affichée
  let partie = null; // { id, etat, historique, temps, commencee, finie }
  let sel = null; // source choisie au toucher ou au clavier
  let curseur = { zone: 'talon', i: 0, j: 0 };
  let glisse = null;
  let dernierTap = { c: -1, t: 0 };
  let auto = null; // fin automatique en cours
  let attenteFin = null;
  let horloge = null;
  let rangerZ = null;
  let observateur = null;
  let m = { l: 80, h: 112, pas: 94, x0: 0, y1: 130, haut: 0 }; // mesures du plateau
  let lieux = []; // carte -> position { zone, i, j, cachee }
  let cartes = []; // carte -> bouton
  let emplacements = {}; // 'talon', 'defausse', 'fondation0'…, 'colonne0'… -> bouton

  const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
  const duree = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const bouton = (cls, contenu, fn, attrs = {}) => el('button', { type: 'button', class: `key ${cls}`, onclick: fn, ...attrs }, contenu);
  const texte = (n, t) => { if (n.textContent !== t) n.textContent = t; };

  /* ---------- Sauvegarde ---------- */
  let sansStockage = false; // localStorage indisponible : la partie ne vit qu'en mémoire
  function comptees() {
    try {
      const t = JSON.parse(localStorage.getItem(CLE_COMPTEES));
      return Array.isArray(t) ? t.filter((x) => typeof x === 'string').slice(-MAX_COMPTEES) : [];
    } catch { return []; }
  }
  function lire() {
    try {
      const o = JSON.parse(localStorage.getItem(CLE));
      const etat = o && G.restaurer(o.etat);
      if (!etat || G.gagne(etat) || typeof o.id !== 'string' || comptees().includes(o.id)) return null;
      return { id: o.id.slice(0, 40), etat, historique: [], temps: Number.isInteger(o.temps) && o.temps >= 0 ? Math.min(o.temps, 359999) : 0, commencee: o.commencee === true, finie: false };
    } catch { return null; }
  }
  // Partie gardée. Toujours relue : un autre onglet a pu avancer, la finir ou en ouvrir une autre.
  function relire() {
    if (!sansStockage || !partie || partie.finie) partie = lire();
  }
  // Seul l'onglet où la partie est à l'écran écrit.
  function sauver() {
    if (!enJeu()) return;
    try {
      if (comptees().includes(partie.id)) return; // comptée dans un autre onglet
      localStorage.setItem(CLE, JSON.stringify({ id: partie.id, etat: partie.etat, temps: partie.temps, commencee: partie.commencee }));
    } catch { sansStockage = true; }
  }
  function oublier(id) {
    try {
      const o = JSON.parse(localStorage.getItem(CLE));
      if (o && o.id === id) localStorage.removeItem(CLE); // jamais la partie d'un autre onglet
    } catch { /* stockage indisponible */ }
  }

  // Marqueur écrit avant l'enregistrement : jamais deux résultats pour la même partie.
  function compter(p, gagnee) {
    if (p.finie) return;
    p.finie = true;
    const deja = comptees();
    if (deja.includes(p.id)) return;
    try { localStorage.setItem(CLE_COMPTEES, JSON.stringify([...deja, p.id].slice(-MAX_COMPTEES))); } catch { /* stockage indisponible */ }
    oublier(p.id);
    granStats.enregistrer('solitaire', { score: p.etat.score, gagne: gagnee, manches: 1, meta: { tirage: p.etat.tirage, coups: p.etat.coups, temps: p.temps } });
  }

  /* ---------- Markup ---------- */
  function svg(tag, attrs, ...enfants) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...enfants);
    return n;
  }
  const forme = (c, x, y, t, retourne) => svg('path', { d: FORMES[c], transform: `translate(${x} ${y})${retourne ? ' rotate(180)' : ''} scale(${t / 24}) translate(-12 -12)` });
  function face(carte) {
    const c = G.couleur(carte);
    const r = G.rang(carte);
    const coin = () => svg('g', {}, svg('text', { x: 7, y: 25, class: 'sol-coin' }, COINS[r]), forme(c, r === 9 ? 45 : 34, 17, 16));
    const grand = svg('g', { class: 'sol-face--grand' }, coin(), svg('g', { transform: 'rotate(180 50 70)' }, coin()));
    if (r === 0) grand.append(forme(c, 50, 70, 52));
    else if (r >= 10) {
      grand.append(
        svg('rect', { x: 20, y: 34, width: 60, height: 72, rx: 4, class: 'sol-cadre' }),
        svg('path', { d: FIGURES[r], transform: 'translate(34 46) scale(.8)', class: 'sol-coiffe' }),
        svg('text', { x: 50, y: 99, class: 'sol-figure' }, COINS[r]));
    } else POINTS[r].forEach(([x, y]) => grand.append(forme(c, x, y, 19, y > 70)));
    const petit = svg('g', { class: 'sol-face--petit' }, svg('text', { x: 8, y: 46, class: r === 9 ? 'sol-coin-petit sol-coin-petit--dix' : 'sol-coin-petit' }, COINS[r]), forme(c, 78, 28, 30), forme(c, 50, 96, 62));
    return svg('svg', { viewBox: '0 0 100 140', 'aria-hidden': 'true', class: 'sol-face' }, grand, petit);
  }

  function construire() {
    ui = {};
    // Départ
    ui.reprise = el('div', { class: 'sol-carton sol-reprise', hidden: true });
    ui.record = el('p', { class: 'sol-accroche' });
    ui.depart = el('section', { class: 'sol-ecran', 'data-ecran': 'depart', 'aria-labelledby': 'sol-titre' },
      el('div', { class: 'sol-entete' },
        el('h1', { class: 'sol-titre', id: 'sol-titre' }, 'Solitaire'),
        el('p', { class: 'sol-accroche' }, 'Le vrai, avec un paquet de 52 cartes. Sept colonnes, quatre fondations, et toi.'),
        ui.record),
      ui.reprise,
      el('div', { class: 'sol-tirages' }, TIRAGES.map((t) => el('div', { class: 'sol-carton' },
        el('h2', { class: 'sol-carton__nom' }, t.nom),
        el('p', {}, t.aide),
        el('p', { class: 'sol-carton__note' }, t.points),
        bouton('key--principal', 'Distribuer', () => demarrer(t.n), { 'aria-label': `Distribuer, ${t.nom.toLowerCase()}` })))),
      el('details', { class: 'sol-regles' },
        el('summary', {}, 'Règles et commandes'),
        el('ul', {}, REGLES.map((r) => el('li', {}, r))),
        el('p', {}, 'Souris ou doigt : glisse une carte, ou touche-la puis touche sa destination. Un double-clic l’envoie sur sa fondation.'),
        el('p', {}, 'Clavier, sur le plateau : flèches pour se déplacer, Entrée pour prendre et poser, T pour tirer, F pour monter sur la fondation, Échap pour lâcher, Ctrl+Z pour annuler.')));

    // Jeu
    ui.temps = el('span', { class: 'sol-hud__val' });
    ui.coups = el('span', { class: 'sol-hud__val' });
    ui.score = el('span', { class: 'sol-hud__val' });
    const hud = (lib, val) => el('div', { class: 'sol-hud__bloc' }, el('span', { class: 'sol-hud__lib' }, lib), val);
    ui.bAnnuler = bouton('key--secondaire key--compact', 'Annuler', annuler);
    ui.bIndice = bouton('key--secondaire key--compact', 'Indice', montrerIndice);
    ui.bFinir = bouton('key--principal key--compact', 'Terminer', finirSeul, { hidden: true });
    ui.plateau = el('div', { class: 'sol-plateau', role: 'group', 'aria-label': 'Plateau de jeu' });
    emplacements = {};
    const emplacement = (cle, zone, i, marque) => {
      const b = el('button', { type: 'button', class: `sol-place sol-place--${zone}`, 'data-zone': zone, 'data-i': i, tabindex: '-1' }, marque);
      emplacements[cle] = b;
      ui.plateau.append(b);
    };
    emplacement('talon', 'talon', 0, el('span', { class: 'sol-place__signe', 'aria-hidden': 'true' }, '↻'));
    emplacement('defausse', 'defausse', 0, null);
    for (let i = 0; i < 4; i += 1) emplacement(`fondation${i}`, 'fondation', i, svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'sol-place__forme' }, svg('path', { d: FORMES[i] })));
    for (let i = 0; i < 7; i += 1) emplacement(`colonne${i}`, 'colonne', i, null);
    cartes = Array.from({ length: 52 }, (_, c) => {
      const b = el('button', { type: 'button', class: `sol-carte${G.rouge(c) ? ' sol-carte--rouge' : ''}`, 'data-c': c, tabindex: '-1' }, face(c), el('span', { class: 'sol-dos', 'aria-hidden': 'true' }));
      ui.plateau.append(b);
      return b;
    });
    ui.annonce = el('p', { class: 'sr-only', 'aria-live': 'polite' });
    ui.jeu = el('section', { class: 'sol-ecran sol-jeu', 'data-ecran': 'jeu', 'aria-labelledby': 'sol-jeu-titre', hidden: true },
      ui.jeuTitre = el('h2', { class: 'sr-only', id: 'sol-jeu-titre' }, 'Partie en cours'),
      el('div', { class: 'sol-barre' },
        el('div', { class: 'sol-hud' }, hud('Temps', ui.temps), hud('Coups', ui.coups), hud('Score', ui.score)),
        el('div', { class: 'sol-actions', role: 'group', 'aria-label': 'Outils' },
          ui.bFinir, ui.bAnnuler, ui.bIndice,
          ui.bNouvelle = bouton('key--fantome key--compact', 'Nouvelle donne', () => demarrer(partie.etat.tirage)),
          ui.bQuitter = bouton('key--fantome key--compact', 'Quitter', quitter))),
      ui.plateau, ui.annonce);

    // Fin
    ui.finScore = el('p', { class: 'sol-fin__score' });
    ui.finDetails = el('p', { class: 'sol-accroche' });
    ui.finNote = el('p', { class: 'sol-fin__note', hidden: true }, 'Nouveau record !');
    const fin = el('section', { class: 'sol-ecran sol-fin', 'data-ecran': 'fin', 'aria-labelledby': 'sol-fin-titre', hidden: true },
      el('h2', { class: 'sol-titre', id: 'sol-fin-titre' }, 'Gagné !'),
      ui.finScore, ui.finNote, ui.finDetails,
      el('div', { class: 'sol-actions' },
        bouton('key--principal', 'Nouvelle donne', () => demarrer(partie.etat.tirage)),
        bouton('key--fantome', 'Changer de tirage', quitter)));

    // Confirmation d'abandon
    ui.dialogue = el('dialog', { class: 'fenetre sur-papier', 'aria-labelledby': 'sol-dlg-titre' },
      el('div', { class: 'fenetre__corps' },
        el('h2', { class: 'sol-dialogue__titre', id: 'sol-dlg-titre' }, 'Abandonner la partie ?'),
        el('p', {}, 'Elle sera comptée comme perdue dans tes statistiques.'),
        el('div', { class: 'sol-actions' },
          bouton('key--secondaire', 'Continuer ma partie', () => { ui.dlgValeur = false; granUI.closeDialog(ui.dialogue); }),
          bouton('key--danger', 'Abandonner', () => { ui.dlgValeur = true; granUI.closeDialog(ui.dialogue); }))));
    ui.dialogue.addEventListener('close', () => { const r = ui.dlgReponse; ui.dlgReponse = null; if (r) r(ui.dlgValeur === true); });

    racine.replaceChildren(el('div', { class: 'sol' }, ui.depart, ui.jeu, fin, ui.dialogue));
    ui.plateau.addEventListener('pointerdown', onPointerDown);
    ui.plateau.addEventListener('pointermove', onPointerMove);
    ui.plateau.addEventListener('click', (e) => { if (e.detail === 0) { const p = positionDe(e.target); if (p) activer(p); } }); // lecteurs d'écran
    ui.plateau.addEventListener('keydown', onKeyPlateau);
    ui.plateau.addEventListener('keyup', (e) => { if (e.key === ' ') e.preventDefault(); });
    ui.plateau.addEventListener('focusin', (e) => { const p = positionDe(e.target); if (p && !memePosition(p, curseur)) { curseur = p; peindreFocus(); } });
  }

  function montrer(nom) {
    racine.querySelectorAll('[data-ecran]').forEach((s) => { s.hidden = s.dataset.ecran !== nom; });
    granUI.focusScreen(racine.querySelector(`[data-ecran="${nom}"]`));
    window.scrollTo(0, 0);
  }
  const enJeu = () => actif && partie && !partie.finie && !ui.jeu.hidden;
  const annoncer = (t) => { ui.annonce.textContent = ''; ui.annonce.textContent = t; };

  /* ---------- Écrans ---------- */
  function quitter() {
    arreterTout();
    sauver();
    afficherDepart();
  }
  function afficherDepart() {
    arreterTout();
    relire();
    ui.reprise.hidden = !partie || !partie.commencee;
    if (!ui.reprise.hidden) {
      ui.reprise.replaceChildren(
        el('p', {}, el('strong', {}, 'Ta partie t’attend. '), `Tirage ${partie.etat.tirage}, ${pluriel(partie.etat.coups, 'coup')}, ${pluriel(partie.etat.score, 'point')}, ${duree(partie.temps)}.`),
        bouton('key--principal', 'Reprendre', reprendre));
    }
    const s = granStats.local('solitaire');
    texte(ui.record, s.parties ? `${pluriel(s.victoires, 'victoire')} sur ${pluriel(s.parties, 'partie')}, meilleur score ${s.meilleur}.` : '');
    montrer('depart');
  }

  function confirmer() {
    return new Promise((resolve) => { ui.dlgValeur = false; ui.dlgReponse = resolve; granUI.openDialog(ui.dialogue); });
  }

  let demande = false;
  async function demarrer(tirage) {
    if (demande || auto || attenteFin) return;
    if (!enJeu()) relire();
    if (partie && partie.commencee && !partie.finie) {
      demande = true;
      const ok = await confirmer();
      demande = false;
      if (!ok || !actif) return;
      compter(partie, false);
    }
    partie = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, etat: G.nouvelle({ tirage }), historique: [], temps: 0, commencee: false, finie: false };
    ouvrir(true);
    sauver();
  }
  function reprendre() {
    relire();
    if (partie) ouvrir(false); else afficherDepart();
  }

  function ouvrir(donne) {
    arreterTout();
    sel = null;
    curseur = { zone: 'talon', i: 0, j: 0 };
    texte(ui.jeuTitre, `Partie en cours, tirage ${partie.etat.tirage}`);
    montrer('jeu');
    mesurer();
    if (donne && !granUI.reducedMotion()) distribuer(); else peindre(true);
    horloge = setInterval(battre, 1000);
    ui.plateau.focus();
    focaliser();
    annoncer('Cartes distribuées.');
  }

  // Donne animée : toutes les cartes partent du talon.
  function distribuer() {
    ui.plateau.classList.add('sol-plateau--fige');
    cartes.forEach((b) => { b.style.transform = `translate(${m.x0}px, 0px)`; });
    peindreFaces();
    void ui.plateau.offsetWidth;
    ui.plateau.classList.remove('sol-plateau--fige');
    let k = 0;
    for (let r = 0; r < 7; r += 1) {
      for (let i = r; i < 7; i += 1) {
        const c = partie.etat.colonnes[i];
        const carte = [...c.cachees, ...c.visibles][r];
        cartes[carte].style.transitionDelay = `${k * 20}ms`;
        k += 1;
      }
    }
    peindre();
    setTimeout(() => cartes.forEach((b) => { b.style.transitionDelay = ''; }), k * 20 + 250);
  }

  function battre() {
    if (!enJeu() || document.hidden || !partie.commencee || ui.dialogue.open) return;
    partie.temps += 1;
    texte(ui.temps, duree(partie.temps));
    if (partie.temps % 15 === 0) sauver();
  }

  function arreterTout() {
    lacher();
    clearInterval(auto); auto = null;
    clearTimeout(attenteFin); attenteFin = null;
    clearInterval(horloge); horloge = null;
  }

  function gagner() {
    const p = partie;
    const avant = granStats.local('solitaire').meilleur;
    compter(p, true);
    arreterTout();
    sel = null;
    ui.plateau.classList.add('sol-plateau--gagne');
    annoncer('Gagné ! Les quatre fondations sont complètes.');
    attenteFin = setTimeout(() => {
      attenteFin = null;
      if (!actif || partie !== p) return;
      ui.finNote.hidden = p.etat.score <= avant;
      texte(ui.finDetails, `Tirage ${p.etat.tirage}, ${pluriel(p.etat.coups, 'coup')} en ${duree(p.temps)}.`);
      montrer('fin');
      granUI.countUp(ui.finScore, p.etat.score, { format: (n) => pluriel(n, 'point') });
    }, granUI.reducedMotion() ? 300 : 1500);
  }

  /* ---------- Coups ---------- */
  function appliquer(n) {
    partie.historique.push(partie.etat);
    if (partie.historique.length > MAX_HISTORIQUE) partie.historique.shift();
    partie.etat = n;
    partie.commencee = true;
    sel = null;
    peindre();
    if (G.gagne(n)) gagner(); else sauver();
  }
  function tirer() {
    const recycle = !partie.etat.talon.length;
    const n = G.piocher(partie.etat);
    if (!n) { annoncer('Le talon est vide.'); return; }
    appliquer(n);
    annoncer(recycle ? 'Défausse retournée dans le talon.' : `${G.nom(n.defausse[n.defausse.length - 1])} sur la défausse.`);
  }
  function jouer(source, dest) {
    const n = G.deplacer(partie.etat, source, dest);
    if (!n) return false;
    const carte = G.prise(partie.etat, source)[0];
    appliquer(n);
    if (!partie.finie) annoncer(`${G.nom(carte)} ${dest.zone === 'fondation' ? 'sur sa fondation' : `sur la colonne ${dest.i + 1}`}.`);
    return true;
  }
  function refuser(source, message) {
    const prises = source && G.prise(partie.etat, source);
    if (prises) prises.forEach((c) => granUI.shake(cartes[c].firstElementChild));
    annoncer(message);
  }
  function versFondation(source) {
    if (!jouer(source, { zone: 'fondation' })) { sel = null; peindre(); refuser(source, 'Cette carte ne peut pas encore monter sur sa fondation.'); }
  }
  function annuler() {
    if (!enJeu() || auto || !partie.historique.length) return;
    lacher();
    partie.etat = partie.historique.pop();
    sel = null;
    peindre();
    sauver();
    annoncer('Coup annulé.');
  }
  function montrerIndice() {
    if (!enJeu() || auto) return;
    const x = G.indice(partie.etat);
    if (!x) { granUI.toast('Aucun coup évident. Tu peux redescendre une carte des fondations, annuler ou redistribuer.', { type: 'info' }); return; }
    sel = null;
    peindre();
    const cibles = x.piocher ? [emplacements.talon, ...partie.etat.talon.slice(-1).map((c) => cartes[c])] : G.prise(partie.etat, x.source).map((c) => cartes[c]);
    if (x.dest) cibles.push(x.dest.zone === 'fondation' ? elementDe({ zone: 'fondation', i: G.couleur(G.prise(partie.etat, x.source)[0]) }) : elementDe({ zone: 'colonne', i: x.dest.i, j: partie.etat.colonnes[x.dest.i].visibles.length - 1 }));
    cibles.forEach((b) => { b.classList.remove('sol--indice'); void b.offsetWidth; b.classList.add('sol--indice'); });
    setTimeout(() => cibles.forEach((b) => b.classList.remove('sol--indice')), 1800);
    annoncer(x.piocher ? 'Indice : tire au talon.' : `Indice : ${G.nom(G.prise(partie.etat, x.source)[0])} ${x.dest.zone === 'fondation' ? 'sur sa fondation' : `sur la colonne ${x.dest.i + 1}`}.`);
  }
  function finirSeul() {
    if (!enJeu() || auto || !G.finissable(partie.etat)) return;
    auto = setInterval(() => {
      const n = enJeu() ? G.etapeFin(partie.etat) : null;
      if (n) appliquer(n); else { clearInterval(auto); auto = null; peindre(); }
    }, granUI.reducedMotion() ? 20 : 110);
    peindre();
  }

  /* ---------- Positions ---------- */
  const memePosition = (a, b) => a.zone === b.zone && (a.i || 0) === (b.i || 0) && (a.zone !== 'colonne' || a.j === b.j);
  function positionDe(cible) {
    const n = cible instanceof Element ? cible.closest('[data-c], [data-zone]') : null;
    if (!n) return null;
    if (n.dataset.c !== undefined) return lieux[Number(n.dataset.c)] || null;
    const zone = n.dataset.zone;
    const i = Number(n.dataset.i);
    return { zone, i, j: zone === 'colonne' ? partie.etat.colonnes[i].visibles.length - 1 : 0 };
  }
  function elementDe(p) {
    const e = partie.etat;
    const t = p.zone === 'defausse' ? e.defausse : p.zone === 'fondation' ? e.fondations[p.i] : null;
    if (t && t.length) return cartes[t[t.length - 1]];
    if (p.zone === 'colonne' && e.colonnes[p.i].visibles.length) return cartes[e.colonnes[p.i].visibles[Math.max(0, p.j)]];
    return emplacements[p.zone === 'talon' || p.zone === 'defausse' ? p.zone : `${p.zone}${p.i}`];
  }
  const destinationDe = (p) => (p.zone === 'fondation' ? { zone: 'fondation' } : p.zone === 'colonne' ? { zone: 'colonne', i: p.i } : null);

  /* Toucher, Entrée : tirer, prendre, ou poser ce qui est pris. */
  function activer(p) {
    if (!enJeu() || auto) return;
    if (p.zone === 'talon') { tirer(); return; }
    const source = { zone: p.zone, i: p.i, j: p.j };
    if (sel && memePosition(sel, source)) { sel = null; peindre(); annoncer('Carte lâchée.'); return; }
    const dest = destinationDe(p);
    if (sel && dest && jouer(sel, dest)) return;
    const prises = G.prise(partie.etat, source);
    if (sel && !prises) { const s = sel; sel = null; peindre(); refuser(s, 'Coup interdit.'); return; }
    sel = prises ? source : null;
    peindre();
    if (prises) annoncer(`${G.nom(prises[0])}${prises.length > 1 ? ` et ${pluriel(prises.length - 1, 'carte')}` : ''}, choisis une destination.`);
  }

  /* ---------- Souris et doigt ---------- */
  function onPointerDown(e) {
    if (e.button !== 0 || !e.isPrimary || !enJeu() || auto || glisse) return;
    const p = positionDe(e.target);
    if (!p) return;
    const source = { zone: p.zone, i: p.i, j: p.j };
    const b = e.target.closest('[data-c]');
    const prises = b && p.zone !== 'talon' ? G.prise(partie.etat, source) : null;
    glisse = { id: e.pointerId, p, source, prises, carte: b ? Number(b.dataset.c) : -1, x: e.clientX, y: e.clientY, dx: 0, dy: 0, actif: false };
  }
  function onPointerMove(e) {
    if (!glisse || e.pointerId !== glisse.id) return;
    if (!e.buttons) { lacher(); return; } // relâché hors de la fenêtre
    if (!glisse.prises) return;
    glisse.dx = e.clientX - glisse.x;
    glisse.dy = e.clientY - glisse.y;
    if (!glisse.actif) {
      if (Math.hypot(glisse.dx, glisse.dy) < 6) return;
      glisse.actif = true;
      sel = null;
      try { ui.plateau.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
      peindre();
      marquerCibles(glisse.source);
      glisse.depart = glisse.prises.map((c) => ({ x: Number(cartes[c].dataset.x), y: Number(cartes[c].dataset.y) }));
      glisse.prises.forEach((c, k) => { cartes[c].classList.add('sol-carte--glisse'); cartes[c].style.zIndex = 500 + k; });
    }
    glisse.prises.forEach((c, k) => { cartes[c].style.transform = `translate(${glisse.depart[k].x + glisse.dx}px, ${glisse.depart[k].y + glisse.dy}px)`; });
  }
  function onPointerUp(e) {
    if (!glisse || e.pointerId !== glisse.id) return;
    const g = glisse;
    if (g.actif) {
      const dest = sousLaCarte(g);
      lacher(!!dest);
      if (dest) jouer(g.source, dest);
      return;
    }
    glisse = null;
    if (!ui.plateau.contains(e.target)) return; // relâché ailleurs : ni tirage, ni sélection
    const t = Date.now();
    if (g.prises && dernierTap.c === g.carte && t - dernierTap.t < 400) { dernierTap = { c: -1, t: 0 }; versFondation(g.source); return; }
    const avant = partie.etat;
    activer(g.p);
    dernierTap = partie.etat === avant ? { c: g.carte, t } : { c: -1, t: 0 }; // un coup joué n'est pas le premier temps d'un double-clic
  }
  // Destination permise qui recouvre le plus la carte tenue.
  function sousLaCarte(g) {
    const x = g.depart[0].x + g.dx;
    const y = g.depart[0].y + g.dy;
    let mieux = null;
    let aire = 0;
    const essayer = (dest, px, py, hauteur) => {
      if (!G.permis(partie.etat, g.source, dest)) return;
      const a = Math.max(0, Math.min(x + m.l, px + m.l) - Math.max(x, px)) * Math.max(0, Math.min(y + m.h, py + hauteur) - Math.max(y, py));
      if (a > aire) { aire = a; mieux = dest; }
    };
    for (let i = 0; i < 4; i += 1) essayer({ zone: 'fondation' }, xCol(i + 3), 0, m.h);
    for (let i = 0; i < 7; i += 1) {
      const v = partie.etat.colonnes[i].visibles;
      const bas = v.length ? Number(cartes[v[v.length - 1]].dataset.y) : m.y1;
      essayer({ zone: 'colonne', i }, xCol(i), m.y1, bas - m.y1 + m.h);
    }
    return mieux;
  }
  // Fin du glisser : les cartes reviennent à leur place (sauf si un coup suit aussitôt).
  function lacher(coup = false) {
    const g = glisse;
    glisse = null;
    if (!g || !g.actif) return;
    try { ui.plateau.releasePointerCapture(g.id); } catch { /* déjà relâché */ }
    g.prises.forEach((c) => cartes[c].classList.remove('sol-carte--glisse'));
    if (!coup) peindre();
  }

  /* ---------- Clavier ---------- */
  const RANGEE = [{ zone: 'talon', i: 0 }, { zone: 'defausse', i: 0 }, null, { zone: 'fondation', i: 0 }, { zone: 'fondation', i: 1 }, { zone: 'fondation', i: 2 }, { zone: 'fondation', i: 3 }];
  const abscisse = (p) => (p.zone === 'talon' ? 0 : p.zone === 'defausse' ? 1 : p.zone === 'fondation' ? p.i + 3 : p.i);
  function bouger(dx, dy) {
    const x = abscisse(curseur);
    if (curseur.zone === 'colonne') {
      const v = partie.etat.colonnes[x].visibles.length;
      if (dx) { const i = Math.min(6, Math.max(0, x + dx)); return { zone: 'colonne', i, j: Math.max(0, partie.etat.colonnes[i].visibles.length - 1) }; }
      const j = curseur.j + dy;
      if (j >= 0 && j < v) return { ...curseur, j };
      return dy < 0 ? { ...(RANGEE[x] || RANGEE[1]), j: 0 } : curseur;
    }
    if (dy > 0) return { zone: 'colonne', i: x, j: 0 };
    if (dx) { for (let k = x + dx; k >= 0 && k < 7; k += dx) if (RANGEE[k]) return { ...RANGEE[k], j: 0 }; }
    return curseur;
  }
  const FLECHES = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  function onKeyPlateau(e) {
    if (!enJeu() || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (glisse) lacher(); // jamais de coup au clavier pendant qu'une carte est tenue
    if (FLECHES[e.key]) { curseur = bouger(...FLECHES[e.key]); focaliser(); }
    else if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) activer({ ...curseur }); }
    else if (k === 't') { if (!auto && !e.repeat) tirer(); }
    else if (k === 'f') { if (!auto && !e.repeat) versFondation(sel || { ...curseur }); }
    else if (k === 'i') montrerIndice();
    else if (e.key === 'Escape') { sel = null; peindre(); }
    else return;
    e.preventDefault();
  }
  function onKey(e) {
    if (!enJeu() || ui.dialogue.open || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && glisse) lacher();
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !(e.target instanceof Element && e.target.closest('input, textarea'))) { e.preventDefault(); annuler(); }
  }
  function peindreFocus() {
    const cible = elementDe(curseur);
    ui.plateau.querySelectorAll('[tabindex="0"]').forEach((n) => { if (n !== cible) n.tabIndex = -1; });
    cible.tabIndex = 0;
    return cible;
  }
  function focaliser() { peindreFocus().focus({ preventScroll: false }); }

  /* ---------- Affichage ---------- */
  const xCol = (i) => m.x0 + i * m.pas;
  function mesurer() {
    const W = ui.plateau.clientWidth;
    if (!W) return;
    const ecart = W < 480 ? 4 : W < 720 ? 8 : 14;
    const haut = ui.plateau.getBoundingClientRect().top + window.scrollY;
    const parHauteur = Math.max(44, Math.floor((window.innerHeight - haut - 16) / (3.6 * RATIO))); // téléphone couché : tout le plateau reste visible
    const l = Math.min(112, parHauteur, Math.floor((W - 6 * ecart) / 7));
    const h = Math.round(l * RATIO);
    const y1 = h + Math.max(14, ecart);
    m = { l, h, pas: l + ecart, x0: Math.max(0, Math.floor((W - 7 * l - 6 * ecart) / 2)), y1, haut: Math.max(h * 2.4, window.innerHeight - haut - y1 - 16) };
    ui.plateau.style.setProperty('--sol-l', `${l}px`);
    ui.plateau.style.setProperty('--sol-h', `${h}px`);
    ui.plateau.classList.toggle('sol-plateau--petit', l < 72);
    const poser = (cle, x, y) => { emplacements[cle].style.transform = `translate(${x}px, ${y}px)`; };
    poser('talon', xCol(0), 0);
    poser('defausse', xCol(1), 0);
    for (let i = 0; i < 4; i += 1) poser(`fondation${i}`, xCol(i + 3), 0);
    for (let i = 0; i < 7; i += 1) poser(`colonne${i}`, xCol(i), y1);
  }

  // Place de chaque carte : [carte, x, y, position]. L'ordre donne l'empilement.
  function placer() {
    const e = partie.etat;
    const t = [];
    e.talon.forEach((c) => t.push([c, xCol(0), 0, { zone: 'talon', i: 0, j: 0, cachee: true }]));
    const pas = m.l < 72 ? m.pas * 0.5 : m.l * 0.27; // la place vide à droite sert à l'éventail
    const debut = e.defausse.length - e.eventail;
    e.defausse.forEach((c, k) => t.push([c, xCol(1) + Math.max(0, k - debut) * pas, 0, { zone: 'defausse', i: 0, j: 0, couverte: k < e.defausse.length - 1 }]));
    e.fondations.forEach((f, i) => f.forEach((c, k) => t.push([c, xCol(i + 3), 0, { zone: 'fondation', i, j: 0, couverte: k < f.length - 1 }])));
    let bas = 0;
    const petit = m.l < 72;
    e.colonnes.forEach((col, i) => {
      let oc = m.h * (petit ? 0.1 : 0.13);
      let ov = m.h * (petit ? 0.36 : 0.26);
      const naturel = col.cachees.length * oc + Math.max(0, col.visibles.length - 1) * ov;
      const k = naturel > 0 ? Math.min(1, (m.haut - m.h) / naturel) : 1;
      oc = Math.max(oc * k, 4);
      ov = Math.max(ov * k, m.h * (petit ? 0.3 : 0.2)); // le coin de chaque carte reste lisible, quitte à faire défiler la page
      let y = m.y1;
      col.cachees.forEach((c) => { t.push([c, xCol(i), y, { zone: 'colonne', i, j: -1, cachee: true }]); y += oc; });
      col.visibles.forEach((c, j) => { t.push([c, xCol(i), y, { zone: 'colonne', i, j }]); if (j < col.visibles.length - 1) y += ov; });
      bas = Math.max(bas, y + m.h);
    });
    return { t, bas };
  }

  function etiquette(c, p) {
    if (p.zone === 'defausse') return `${G.nom(c)}, défausse`;
    if (p.zone === 'fondation') return `${G.nom(c)}, fondation`;
    const col = partie.etat.colonnes[p.i];
    const dessus = col.visibles.length - 1 - p.j;
    return `${G.nom(c)}, colonne ${p.i + 1}${dessus ? `, ${pluriel(dessus, 'carte')} dessus` : ''}${p.j === 0 && col.cachees.length ? `, ${pluriel(col.cachees.length, 'carte')} en dessous` : ''}`;
  }

  // Faces, étiquettes et accès (sans déplacer les cartes).
  function peindreFaces(t = placer().t) {
    t.forEach(([c, , , p]) => {
      lieux[c] = p;
      const b = cartes[c];
      const muette = !!(p.cachee || p.couverte);
      b.classList.toggle('sol-carte--dos', !!p.cachee);
      b.classList.toggle('sol-carte--muette', muette);
      if (muette) { b.setAttribute('aria-hidden', 'true'); b.removeAttribute('aria-label'); b.removeAttribute('aria-pressed'); } else {
        b.removeAttribute('aria-hidden');
        b.setAttribute('aria-label', etiquette(c, p));
        b.setAttribute('aria-pressed', 'false');
      }
    });
  }

  function peindre(sansAnimation = false) {
    const e = partie.etat;
    const avaitFocus = ui.plateau.contains(document.activeElement);
    const outil = [ui.bFinir, ui.bAnnuler, ui.bIndice, ui.bNouvelle].find((b) => b === document.activeElement);
    const { t, bas } = placer();
    ui.plateau.classList.toggle('sol-plateau--fige', sansAnimation);
    ui.plateau.classList.remove('sol-plateau--gagne');
    ui.plateau.style.height = `${Math.ceil(Math.max(bas, m.y1 + m.h * 2.4) + 8)}px`;
    peindreFaces(t);
    t.forEach(([c, px, py], z) => {
      const b = cartes[c];
      const x = Math.round(px); // entiers : le navigateur réécrit les décimales, la comparaison serait toujours fausse
      const y = Math.round(py);
      const tr = `translate(${x}px, ${y}px)`;
      const bouge = b.style.transform !== tr;
      b.dataset.x = x; b.dataset.y = y; b.dataset.z = z + 1;
      b.style.zIndex = bouge && !sansAnimation ? 100 + z : z + 1; // une carte en mouvement passe au-dessus des autres
      if (bouge) b.style.transform = tr;
      b.classList.remove('sol-carte--sel', 'sol--cible');
    });
    Object.values(emplacements).forEach((b) => b.classList.remove('sol--cible'));
    clearTimeout(rangerZ);
    rangerZ = setTimeout(() => { if (!glisse || !glisse.actif) cartes.forEach((b) => { b.style.zIndex = b.dataset.z; }); }, 900);

    // Emplacements : seuls les vides (et le talon) existent pour les lecteurs d'écran
    const place = (cle, nom, occupe) => {
      emplacements[cle].setAttribute('aria-label', nom);
      if (occupe) emplacements[cle].setAttribute('aria-hidden', 'true'); else emplacements[cle].removeAttribute('aria-hidden');
    };
    place('talon', e.talon.length ? `Talon, ${pluriel(e.talon.length, 'carte')}, tirer` : e.defausse.length ? 'Talon vide, retourner la défausse' : 'Talon vide', false);
    emplacements.talon.classList.toggle('sol-place--fini', !e.talon.length && !e.defausse.length);
    place('defausse', 'Défausse vide', e.defausse.length > 0);
    e.fondations.forEach((f, i) => place(`fondation${i}`, `Fondation de ${G.COULEURS[i]}, vide`, f.length > 0));
    e.colonnes.forEach((c, i) => place(`colonne${i}`, `Colonne ${i + 1}, vide`, c.visibles.length > 0));

    if (sel) {
      (G.prise(e, sel) || []).forEach((c) => { cartes[c].classList.add('sol-carte--sel'); cartes[c].setAttribute('aria-pressed', 'true'); });
      marquerCibles(sel);
    }
    texte(ui.temps, duree(partie.temps));
    texte(ui.coups, String(e.coups));
    texte(ui.score, String(e.score));
    ui.bAnnuler.disabled = !!auto || !partie.historique.length;
    ui.bIndice.disabled = !!auto;
    ui.bNouvelle.disabled = !!auto;
    ui.bFinir.hidden = !!auto || !G.finissable(e);

    // Le curseur suit la pile : jamais sur une carte qui n'est plus là.
    if (curseur.zone === 'colonne') curseur = { ...curseur, j: Math.max(0, Math.min(curseur.j, e.colonnes[curseur.i].visibles.length - 1)) };
    const cible = peindreFocus();
    const perdu = outil && (outil.disabled || outil.hidden); // l'outil utilisé vient de disparaître : retour au plateau
    if ((avaitFocus || perdu) && document.activeElement !== cible) cible.focus({ preventScroll: true });
  }

  function marquerCibles(source) {
    for (let i = 0; i < 7; i += 1) if (G.permis(partie.etat, source, { zone: 'colonne', i })) elementDe({ zone: 'colonne', i, j: partie.etat.colonnes[i].visibles.length - 1 }).classList.add('sol--cible');
    if (G.permis(partie.etat, source, { zone: 'fondation' })) elementDe({ zone: 'fondation', i: G.couleur(G.prise(partie.etat, source)[0]) }).classList.add('sol--cible');
  }

  function redimensionner() {
    if (!actif || !partie || ui.jeu.hidden || attenteFin) return;
    lacher();
    mesurer();
    peindre(true);
    void ui.plateau.offsetWidth;
    ui.plateau.classList.remove('sol-plateau--fige');
  }

  const onPageHide = () => sauver();
  const onPointerCancel = (e) => { if (glisse && e.pointerId === glisse.id) lacher(); };
  // Un autre onglet a joué ou fini : sa version fait foi.
  function onStorage(e) {
    if (e.key !== CLE && e.key !== CLE_COMPTEES) return;
    if (ui.dialogue.open) ui.dialogue.close();
    if (enJeu()) { granUI.toast('Ta partie continue dans un autre onglet.', { type: 'info' }); afficherDepart(); } else if (!ui.depart.hidden) afficherDepart();
  }
  const onVisibilite = () => { if (document.hidden) { lacher(); sauver(); } };

  granRouter.register('solitaire', {
    enter() {
      racine = document.querySelector('[data-vue="solitaire"] [data-montage]');
      if (!racine) return;
      if (!racine.querySelector('.sol')) construire();
      actif = true;
      document.addEventListener('keydown', onKey);
      document.addEventListener('visibilitychange', onVisibilite);
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('storage', onStorage);
      window.addEventListener('resize', redimensionner);
      if (!observateur && typeof ResizeObserver !== 'undefined') {
        let largeur = 0;
        observateur = new ResizeObserver(([x]) => { const w = Math.round(x.contentRect.width); if (w && w !== largeur) { largeur = w; redimensionner(); } });
        observateur.observe(ui.plateau);
      }
      afficherDepart();
    },
    leave() {
      arreterTout();
      sauver();
      actif = false;
      if (ui.dialogue && ui.dialogue.open) ui.dialogue.close();
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibilite);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('resize', redimensionner);
      granAuth.flushReconnect();
    },
  });
})();
