// Puzzle : écrans, partie solo (sauvegarde locale) et salle coopérative (protocole pz:, ADR 0003 et 0007).
// Chargé par la route, après puzzle-logique.js (règles) et puzzle-plateau.js (canvas).
// À plusieurs, le serveur décide : un dépôt local n'est qu'un aperçu jusqu'à pz:drop. Tout texte de joueur passe par granUI.el / textContent.
(() => {
  const P = 'pz';
  const G = granPuzzle;
  const { el } = granUI;
  const GRACE_MS = 120000;
  const VOL_MS = 15000; // mêmes délais que HOLD_MS et HOLD_MAX côté serveur
  const VOL_MAX_MS = VOL_MS * 6;
  const ENVOI_MS = 125; // 8 positions par seconde, pièce tenue et curseur confondus
  const ACK_MS = 5000;
  const CLE_PARTIE = 'granGames:puzzle:partie';
  const CLE_RECORDS = 'granGames:puzzle:records';
  const CLE_CHOIX = 'granGames:puzzle:choix';
  const CLE_COOP = 'granGames:puzzle:coop:'; // + graine, image, taille : copie locale d'un puzzle à plusieurs
  const MAX_COOP = 5;
  const VEILLE_MS = 180000; // trou d'horloge : l'ordinateur dormait, ce temps ne compte pas
  const COPIE_MS = 4000;
  const MAX_ENVOI = 190 * 1024; // le serveur coupe la connexion au-delà de 200 Ko
  const COULEURS = ['#F2B630', '#F28AA6', '#8FD14F', '#7FB2FF', '#FF9A5C', '#C9A2F2', '#5FD6C4', '#EFE8CC'];

  let racine = null;
  let statut = null;
  let vue = null;
  let dlg = null;
  let dlgResultat = false;
  let dlgResolve = null;
  let S = null;
  let montage = 0; // ticket d'ouverture du plateau, jamais remis à zéro
  let tardif = null; // réponse d'entrée attendue alors qu'on a quitté la vue
  let entree = null;
  let choix = { image: G.IMAGES[0].id, taille: 'petit' };

  const nouvelEtat = () => ({
    ecran: null, username: '', busyTimer: 0, demande: false,
    // salle
    code: null, you: null, hostId: null, players: [], names: {}, rangs: {}, st: null, rev: 0, auto: false, replaced: false, tenus: new Map(),
    geste: null, envoi: 0, envoiTimer: 0, enAttente: null, curseur: null, curseurNeuf: false, syncAt: 0, syncTimer: 0, syncEnVol: false,
    // partie
    etat: null, plateau: null, ui: {}, temps: 0, depuis: 0, tic: 0, sauveTimer: 0, sauveEchec: false, agrandi: false,
    copieTimer: 0, aCharger: null, douteux: false, ticVu: 0,
  });

  /* ---------- Utilitaires ---------- */
  const multi = () => !!S.code;
  const enPartieMulti = () => multi() && S.st && S.st.phase === 'play';
  const estHote = () => !!S.you && S.hostId === S.you;
  const nomDe = (pid) => S.names[pid] || 'Un joueur';
  const couleurDe = (pid) => COULEURS[(S.rangs[pid] || 0) % COULEURS.length];
  const bouton = (cls, texte, onClick, attrs = {}) => el('button', { class: `key ${cls}`, type: 'button', onclick: onClick, ...attrs }, texte);
  const retourAccueil = () => granRouter.navigate('/');
  const clearBusy = () => { clearTimeout(S.busyTimer); S.busyTimer = 0; };
  const lire = (cle) => { try { return JSON.parse(localStorage.getItem(cle)); } catch { return null; } };
  const ecrire = (cle, v) => { try { localStorage.setItem(cle, JSON.stringify(v)); return true; } catch { return false; /* stockage indisponible ou plein */ } };
  const effacer = (cle) => { try { localStorage.removeItem(cle); } catch { /* stockage indisponible */ } };
  const urlImage = (id) => `images/puzzle/${id}.jpg`;
  const urlVignette = (id) => `images/puzzle/vignettes/${id}.jpg`;
  const nbPieces = (image, taille) => { const p = G.plan(image, taille); return p ? p.n : 0; };
  function duree(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
    return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
  }
  function records() { const r = lire(CLE_RECORDS); return r && typeof r === 'object' && !Array.isArray(r) ? r : {}; }
  const recordDe = (image, taille) => { const v = records()[`${image}|${taille}`]; return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null; };

  function monter(node, focus = true) {
    node.classList.add('ecran');
    if (focus) granUI.showScreen(vue, node);
    else vue.replaceChildren(node);
  }
  function annoncer(texte) {
    const n = S.ui.annonce;
    if (!n) return;
    n.textContent = '';
    requestAnimationFrame(() => { n.textContent = texte; });
  }
  function chargerImage(id) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`image introuvable : ${id}`));
      img.src = urlImage(id);
    });
  }

  /* ---------- Fenêtre de confirmation ---------- */
  function construireDialogue() {
    const fermer = (ok) => { dlgResultat = ok; granUI.closeDialog(dlg); };
    const titre = el('h2', { class: 'fenetre__titre', id: 'pz-garde-titre' });
    const texte = el('p');
    const oui = bouton('key--secondaire', '', () => fermer(true));
    const non = bouton('key--principal', '', () => fermer(false));
    dlg = el('dialog', { class: 'fenetre', 'aria-labelledby': 'pz-garde-titre' },
      el('div', { class: 'fenetre__tete' }, titre),
      el('div', { class: 'fenetre__corps' }, texte, el('div', { class: 'pz-actions' }, non, oui)));
    dlg.demander = (t, msg, libelleNon, libelleOui) => {
      if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(false); }
      titre.textContent = t; texte.textContent = msg; non.textContent = libelleNon; oui.textContent = libelleOui;
      return new Promise((resolve) => { dlgResolve = resolve; dlgResultat = false; granUI.openDialog(dlg); });
    };
    dlg.addEventListener('close', () => { if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(dlgResultat); } });
  }
  const garde = () => dlg.demander('Quitter le puzzle ?', 'Tu pourras revenir dans la salle pendant 2 minutes. Une copie du puzzle reste dans ton navigateur : tu pourras aussi le reprendre plus tard dans une nouvelle salle.', 'Rester', 'Quitter');
  function majGarde() { granRouter.setLeaveGuard(enPartieMulti() ? garde : null); }

  /* ---------- Choix de l'image et de la taille ---------- */
  function selecteur({ valeur, onChange, fige = false, salle = false }) {
    const images = G.IMAGES.map((i) => {
      const input = el('input', { type: 'radio', name: 'pz-image', value: i.id, class: 'pz-image__radio', disabled: fige });
      input.addEventListener('change', () => { if (input.checked) changer({ image: i.id }); });
      const carte = el('label', { class: 'pz-image' }, input,
        el('img', { class: 'pz-image__vue', src: urlVignette(i.id), alt: '', loading: 'lazy', width: 420, height: Math.round((420 * i.h) / i.w) }),
        el('span', { class: 'pz-image__nom' }, i.nom));
      return { id: i.id, input, carte };
    });
    const tailles = G.TAILLES.map((t) => {
      const input = el('input', { type: 'radio', name: 'pz-taille', value: t.id, class: 'pz-taille__radio', disabled: fige });
      input.addEventListener('change', () => { if (input.checked) changer({ taille: t.id }); });
      const n = el('span', { class: 'pz-taille__n' });
      return { id: t.id, input, n, carte: el('label', { class: 'pz-taille' }, input, el('span', { class: 'pz-taille__nom' }, t.nom), n) };
    });
    const record = el('p', { class: 'pz-aide', 'aria-live': 'polite' });
    const conseil = el('p', { class: 'pz-aide', 'aria-live': 'polite' });
    let v = { ...valeur };
    function changer(x) { v = { ...v, ...x }; peindre(); onChange({ ...v }); }
    function peindre() {
      images.forEach((i) => { i.input.checked = i.id === v.image; });
      tailles.forEach((t) => { t.input.checked = t.id === v.taille; t.n.textContent = `${nbPieces(v.image, t.id)} pièces`; });
      const r = recordDe(v.image, v.taille);
      conseil.textContent = nbPieces(v.image, v.taille) < 900 ? '' : `Un puzzle de plusieurs séances, plus confortable sur un grand écran.${salle ? ' Chaque joueur en garde une copie dans son navigateur, pour le reprendre un autre jour.' : ''}`;
      record.textContent = r ? `Ton meilleur temps en solo sur ce puzzle : ${duree(r * 1000)}.` : '';
    }
    peindre();
    const noeud = el('div', { class: 'pz-selecteur' },
      el('fieldset', { class: 'pz-groupe' }, el('legend', { class: 'pz-sous-titre' }, 'L’image'), el('div', { class: 'pz-images' }, images.map((i) => i.carte))),
      el('fieldset', { class: 'pz-groupe' }, el('legend', { class: 'pz-sous-titre' }, 'La taille'), el('div', { class: 'pz-tailles' }, tailles.map((t) => t.carte)), conseil, record));
    return { noeud, maj(x) { v = { image: x.image, taille: x.taille }; peindre(); } };
  }

  /* ---------- Menu ---------- */
  function afficherMenu({ focus = true, message = '' } = {}) {
    fermerPlateau();
    S.ecran = 'menu';
    const salle = granReprise.get(P);
    const save = lireSauvegarde();
    const blocs = [];
    if (salle) {
      blocs.push(el('section', { class: 'pz-carton pz-reprise' },
        el('p', {}, 'Ton puzzle à plusieurs t’attend dans la salle ', el('strong', {}, salle.code), '.'),
        bouton('key--sombre', 'Reprendre la salle', () => afficherEntree(null, { focus: true }))));
    }
    if (save) {
      const fait = Math.floor((100 * save.etat.joints) / save.etat.plan.n);
      blocs.push(el('section', { class: 'pz-carton pz-reprise' },
        el('p', {}, el('strong', {}, G.image(save.etat.plan.image).nom), `, ${save.etat.plan.n} pièces, fait à ${fait} %.`),
        bouton('key--sombre', 'Reprendre mon puzzle', () => lancerSolo(save))));
    }
    const coop = salle ? null : lireCopies()[0];
    if (coop) {
      blocs.push(el('section', { class: 'pz-carton pz-reprise' },
        el('p', {}, 'À plusieurs : ', el('strong', {}, G.image(coop.etat.plan.image).nom), `, ${resumeCopie(coop)}.`),
        bouton('key--sombre', 'Rouvrir une salle', () => { afficherEntree(null, { focus: true, aCharger: coop.cle }); })));
    }
    const sel = selecteur({ valeur: choix, onChange: (v) => { choix = v; ecrire(CLE_CHOIX, v); } });
    async function seul() {
      if (lireSauvegarde() && !(await dlg.demander('Commencer un autre puzzle ?', 'Ton puzzle en cours sera effacé.', 'Annuler', 'Commencer'))) return;
      lancerSolo(null);
    }
    monter(el('div', { class: 'pz-ecran' },
      el('header', { class: 'pz-entete' },
        el('h1', { class: 'pz-titre' }, 'Puzzle'),
        el('p', { class: 'pz-accroche' }, 'Choisis une image, choisis le nombre de pièces. Seul à ton rythme, ou à plusieurs sur la même table.')),
      message ? el('p', { class: 'pz-erreur', role: 'alert' }, message) : null,
      blocs,
      sel.noeud,
      el('div', { class: 'pz-actions pz-depart' },
        bouton('key--principal', 'Jouer seul', seul),
        bouton('key--secondaire', 'Jouer à plusieurs', () => afficherEntree(null, { focus: true })))), focus);
  }

  /* ---------- Plateau commun ---------- */
  function fermerPlateau() {
    if (!S) return;
    montage += 1; // un chargement d'image encore en cours n'ouvrira plus rien
    clearInterval(S.tic); S.tic = 0; S.ticVu = 0;
    clearTimeout(S.envoiTimer); S.envoiTimer = 0;
    if (S.plateau) { S.plateau.detruire(); S.plateau = null; }
    document.body.classList.remove('pz-plein');
    S.agrandi = false;
    S.geste = null; S.enAttente = null; S.curseur = null; S.curseurNeuf = false;
    S.ui = {};
  }

  // Écran de jeu ; rend faux si on a quitté l'écran pendant le chargement de l'image.
  async function ouvrirPlateau() {
    fermerPlateau();
    const ticket = montage;
    const { plan } = S.etat;
    S.ecran = 'jeu';
    const progres = el('span', { class: 'pz-aide', 'aria-hidden': 'true' });
    monter(el('div', { class: 'pz-ecran' }, el('p', { class: 'pz-aide', role: 'status' }, 'Découpe des pièces…'), progres), false);
    let img; let decoupe;
    try {
      img = await chargerImage(plan.image);
      if (!S || montage !== ticket) return false;
      decoupe = await granPuzzlePlateau.decouper({
        etat: S.etat, image: img,
        onProgres: (n) => { progres.textContent = `${n} %`; },
        continuer: () => !!S && montage === ticket,
      });
    } catch (err) { // image introuvable, ou plus assez de mémoire pour les planches
      console.error(err);
      if (!S || montage !== ticket) return false;
      if (multi()) {
        monter(el('div', { class: 'pz-ecran' },
          el('h1', { class: 'pz-titre pz-titre--salon' }, 'Le puzzle n’a pas pu s’ouvrir'),
          el('p', { class: 'pz-aide' }, 'L’image n’a pas pu être chargée ou découpée.'),
          el('div', { class: 'pz-actions' }, bouton('key--principal', 'Réessayer', ouvrirTable),
            estHote() ? bouton('key--secondaire', 'Changer de puzzle', sortirDuJeu) : null, bouton('key--fantome', 'Quitter la salle', quitterSalle))));
        return false;
      }
      afficherMenu({ message: 'Le puzzle n’a pas pu s’ouvrir. Réessaie, ou choisis une taille plus petite.' });
      return false;
    }
    if (!decoupe || !S || montage !== ticket) return false;

    const u = S.ui;
    const bascule = (texte, fn, actif = false, attrs = {}) => {
      const b = bouton('key--secondaire key--compact pz-outil', texte, () => {
        const v = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', String(v));
        fn(v, b);
      }, { 'aria-pressed': String(actif), ...attrs });
      return b;
    };
    u.annonce = el('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
    u.temps = el('span', { class: 'pz-hud__val' }, '0:00');
    u.compte = el('span', { class: 'pz-hud__val' });
    u.jauge = el('span', { class: 'pz-jauge__plein' });
    u.joueurs = el('ul', { class: 'pz-joueurs', 'aria-label': 'Joueurs', hidden: !multi() });
    u.modele = el('figure', { class: `pz-modele${plan.H > plan.W ? ' pz-modele--portrait' : ''}`, hidden: true }, el('img', { src: urlImage(plan.image), alt: `Modèle : ${G.image(plan.image).nom}` }));
    u.toile = el('div', { class: 'pz-toile' });
    u.fin = el('section', { class: 'pz-fin', hidden: true, 'aria-labelledby': 'pz-fin-titre' });
    u.ranger = bouton('key--secondaire key--compact pz-outil', 'Ranger', ranger, { title: 'Étaler les pièces seules autour du cadre' });
    u.sortie = bouton('key--fantome key--compact', '', sortirDuJeu);
    const outils = u.outils = el('div', { class: 'pz-outils', role: 'group', 'aria-label': 'Outils' },
      bascule('Modèle', (v) => { u.modele.hidden = !v; }, false, { title: 'Afficher l’image terminée' }),
      bascule('Fantôme', (v) => S.plateau.setFantome(v), false, { title: 'Afficher l’image en transparence dans le cadre' }),
      bascule('Bords', (v) => S.plateau.setBords(v), false, { title: 'Ne montrer que les pièces du bord' }),
      u.ranger,
      el('span', { class: 'pz-zoom' },
        bouton('key--secondaire key--icone pz-outil', '−', () => S.plateau.zoomer(0.75), { 'aria-label': 'Dézoomer' }),
        bouton('key--secondaire key--icone pz-outil', '+', () => S.plateau.zoomer(1.33), { 'aria-label': 'Zoomer' }),
        bouton('key--secondaire key--compact pz-outil', 'Cadrer', () => S.plateau.cadrer(), { title: 'Voir toute la table' })),
      bascule('Agrandir', (v, b) => { S.agrandi = v; document.body.classList.toggle('pz-plein', v); b.textContent = v ? 'Réduire' : 'Agrandir'; b.removeAttribute('aria-pressed'); if (v) b.setAttribute('aria-pressed', 'true'); }));
    const jeu = el('div', { class: 'pz-jeu' },
      el('h1', { class: 'sr-only' }, `Puzzle : ${G.image(plan.image).nom}, ${plan.n} pièces`),
      u.annonce,
      el('div', { class: 'pz-barre' },
        el('div', { class: 'pz-hud' },
          el('span', { class: 'pz-hud__bloc' }, el('span', { class: 'pz-hud__lib' }, 'Temps'), u.temps),
          el('span', { class: 'pz-hud__bloc' }, el('span', { class: 'pz-hud__lib' }, 'Emboîtées'), u.compte),
          el('span', { class: 'pz-jauge', 'aria-hidden': 'true' }, u.jauge)),
        u.joueurs, u.sortie),
      outils, u.fin,
      el('div', { class: 'pz-table' }, u.toile, u.modele),
      el('p', { class: 'pz-aide pz-aide--clavier', id: 'pz-clavier' },
        'Glisse une pièce pour la poser, glisse le fond pour te déplacer, molette ou deux doigts pour zoomer. Au clavier : N et P choisissent une pièce, les flèches la déplacent, Entrée la pose, + et − zooment.'));
    monter(jeu, false);
    S.plateau = granPuzzlePlateau.creer({
      conteneur: u.toile, etat: S.etat, image: img, decoupe,
      libelle: `Plateau du puzzle ${G.image(plan.image).nom}`,
      nomDe, couleurDe,
      tenusIds: () => [...S.tenus.keys()],
      tenuPar: (id) => { const t = S.tenus.get(id); return t ? t.pid : null; },
      peutJouer, onPrise, onBouge, onDepot, onAnnonce: annoncer, onCurseur,
    });
    S.plateau.canvas.focus({ preventScroll: true });
    S.tic = setInterval(majTemps, 1000);
    majHud();
    majTemps();
    return true;
  }

  function majHud() {
    const u = S.ui;
    if (!u.compte || !S.etat) return;
    const { joints, plan } = S.etat;
    u.compte.textContent = `${joints} / ${plan.n}`;
    u.jauge.style.width = `${(100 * joints) / plan.n}%`;
    u.ranger.hidden = multi() && !estHote();
    u.sortie.textContent = !multi() ? 'Menu' : estHote() ? 'Changer de puzzle' : 'Quitter';
    if (multi()) {
      const contribs = (S.st && S.st.contribs) || {};
      u.joueurs.hidden = false;
      u.joueurs.replaceChildren(...S.players.map((p) => {
        const pastille = el('span', { class: 'pz-joueur__pastille', 'aria-hidden': 'true' });
        pastille.style.background = couleurDe(p.id);
        const n = (contribs[p.id] && contribs[p.id].n) || 0;
        return el('li', { class: `pz-joueur${p.connected === false ? ' pz-joueur--absent' : ''}` }, pastille,
          el('span', { class: 'pz-joueur__nom' }, p.id === S.you ? `${p.username} (toi)` : p.username),
          el('span', { class: 'pz-joueur__n' }, String(n), el('span', { class: 'sr-only' }, n > 1 ? ' pièces emboîtées' : ' pièce emboîtée')));
      }));
    }
  }
  function tempsEcoule() {
    if (!S.depuis) return S.temps;
    const now = Date.now();
    const fin = S.ticVu && now - S.ticVu > VEILLE_MS ? S.ticVu : now; // réveil : le compteur n'est pas encore recalé
    return S.temps + Math.max(0, fin - S.depuis);
  }
  function majTemps() {
    const now = Date.now();
    if (S.ticVu && S.depuis && now - S.ticVu > VEILLE_MS) S.depuis = Math.min(now, S.depuis + now - S.ticVu);
    S.ticVu = now;
    if (S.ui.temps) S.ui.temps.textContent = duree(tempsEcoule());
  }

  function peutJouer(id) {
    if (!S.etat || S.etat.fini) return false;
    if (!multi()) return true;
    if (!socket.connected || !enPartieMulti()) return false;
    const t = S.tenus.get(id);
    return !t || Date.now() - t.at >= VOL_MS || Date.now() - t.depuis >= VOL_MAX_MS;
  }
  function onPrise(id, piece) { if (multi()) envoyerPrise(id, piece); }
  function onBouge(id, dx, dy) { if (multi()) { S.enAttente = { id, dx, dy }; planifierEnvoi(); } } // en solo, on sauvegarde au dépôt
  // Notre main sur la table (coordonnées du monde), ou null hors du plateau : montrée aux autres joueurs.
  function onCurseur(pos) {
    if (!multi() || (!pos && !S.curseur)) return;
    S.curseur = pos ? { x: Math.round(pos.x * 10) / 10, y: Math.round(pos.y * 10) / 10 } : null;
    S.curseurNeuf = true;
    planifierEnvoi();
  }
  function onDepot(id, dx, dy) {
    if (multi()) { envoyerDepot(id, dx, dy); return; }
    const r = G.deposer(S.etat, id, dx, dy);
    if (!r) return;
    S.plateau.majGroupes();
    if (r.joints) annoncer(`Emboîté. ${S.etat.joints} sur ${S.etat.plan.n}.`);
    majHud();
    planifierSauvegarde();
    if (S.etat.fini) finSolo();
  }
  function ranger() {
    if (multi()) { socket.emit('pz:tidy', {}); return; }
    if (S.etat.fini) return;
    S.plateau.lacherTout();
    G.ranger(S.etat, Math.floor(Math.random() * G.MAX_GRAINE));
    S.plateau.majGroupes();
    planifierSauvegarde();
  }
  async function sortirDuJeu() {
    if (!multi()) { sauver(); pauser(); afficherMenu(); return; }
    if (!estHote()) { quitterSalle(); return; }
    if (S.st.phase === 'play' && !(await dlg.demander('Changer de puzzle ?', 'La partie s’arrête pour toute la salle. Tu pourras la reprendre plus tard depuis le salon.', 'Continuer', 'Changer'))) return;
    if (!S || !S.code) return;
    copier();
    socket.emit('pz:lobby', {});
  }
  function panneauFin(titre, lignes, actions) {
    const u = S.ui;
    document.body.classList.remove('pz-plein');
    S.agrandi = false;
    u.modele.hidden = true;
    u.outils.hidden = true;
    u.fin.hidden = false;
    u.fin.replaceChildren(el('h2', { class: 'pz-fin__titre', id: 'pz-fin-titre', tabindex: -1 }, titre), ...lignes.filter(Boolean), el('div', { class: 'pz-actions' }, actions));
    u.fin.querySelector('h2').focus();
  }

  /* ---------- Solo ---------- */
  function lireSauvegarde() {
    const o = lire(CLE_PARTIE);
    const etat = G.restaurer(o);
    if (!etat || etat.fini) return null;
    return { etat, temps: typeof o.temps === 'number' && Number.isFinite(o.temps) && o.temps >= 0 ? Math.min(o.temps, 1e9) : 0 };
  }
  function sauver() {
    clearTimeout(S.sauveTimer); S.sauveTimer = 0;
    if (multi() || S.ecran !== 'jeu' || !S.etat || S.etat.fini) return;
    const ok = ecrire(CLE_PARTIE, { ...G.exporter(S.etat), temps: tempsEcoule(), maj: Date.now() }); // maj : prévient toujours les autres onglets
    if (!ok && !S.sauveEchec) { S.sauveEchec = true; granUI.toast('Ton navigateur refuse la sauvegarde : ce puzzle sera perdu si tu fermes la page.', { type: 'erreur' }); }
  }
  function planifierSauvegarde() { if (!S.sauveTimer) S.sauveTimer = setTimeout(sauver, 400); }
  function pauser() { S.temps = tempsEcoule(); S.depuis = 0; }
  async function lancerSolo(save) {
    S.tenus = new Map();
    S.etat = save ? save.etat : G.nouvelle(choix.image, choix.taille, Math.floor(Math.random() * G.MAX_GRAINE));
    S.temps = save ? save.temps : 0;
    S.depuis = 0;
    if (!(await ouvrirPlateau())) return;
    S.depuis = document.hidden ? 0 : Date.now();
    sauver();
  }
  function finSolo() {
    pauser();
    clearInterval(S.tic); S.tic = 0;
    clearTimeout(S.sauveTimer); S.sauveTimer = 0;
    effacer(CLE_PARTIE);
    const { plan } = S.etat;
    const secondes = Math.max(1, Math.floor(S.temps / 1000));
    const ancien = recordDe(plan.image, plan.taille);
    const record = !ancien || secondes < ancien;
    if (record) ecrire(CLE_RECORDS, { ...records(), [`${plan.image}|${plan.taille}`]: secondes });
    if (typeof granStats !== 'undefined') granStats.enregistrer('puzzle', { score: plan.n, gagne: true, manches: 1, meta: { image: plan.image, taille: plan.taille, temps: secondes } });
    majTemps();
    S.plateau.feter();
    panneauFin('Puzzle terminé',
      [el('p', {}, `${G.image(plan.image).nom}, ${plan.n} pièces en ${duree(secondes * 1000)}.`),
        el('p', { class: 'pz-fin__note' }, record ? (ancien ? `Nouveau record : tu étais à ${duree(ancien * 1000)}.` : 'Premier temps enregistré sur ce puzzle.') : `Ton record : ${duree(ancien * 1000)}.`)],
      [bouton('key--principal', 'Un autre puzzle', () => afficherMenu()), bouton('key--secondaire', 'Refaire celui-ci', () => { choix = { image: plan.image, taille: plan.taille }; lancerSolo(null); })]);
  }

  /* ---------- Salle : entrée ---------- */
  function allerEntree(code, opts) {
    const { username } = S;
    fermerPlateau();
    clearBusy();
    copier();
    clearTimeout(S.copieTimer);
    clearTimeout(S.syncTimer);
    S = nouvelEtat();
    S.username = username;
    granRouter.setLeaveGuard(null);
    statut.hidden = true;
    afficherEntree(code, opts);
  }
  function afficherEntree(code, { message = '', focus = false, aCharger = null } = {}) {
    fermerPlateau();
    S.ecran = 'entree';
    S.aCharger = aCharger;
    const holder = el('div');
    vue.replaceChildren(el('div', { class: 'pz-ecran' }, holder, el('div', { class: 'pz-actions pz-centre' }, bouton('key--fantome', 'Jouer seul', () => { entree = null; clearBusy(); afficherMenu(); }))));
    entree = granSalle.mount(holder, {
      prefix: P, titre: 'Puzzle à plusieurs', jeuLabel: 'Puzzle',
      intro: 'Une seule table, jusqu’à 8 joueurs. Chacun déplace ses pièces, tout le monde les voit bouger.',
      onCreate: (u) => { S.username = u; occuper(); socket.emit('pz:create', { username: u }); },
      onJoin: (c, u) => { S.aCharger = null; S.username = u; occuper(); socket.emit('pz:join', { code: c, username: u }); },
      onResume: (e) => { S.aCharger = null; S.username = e.username || S.username; occuper(); socket.emit('pz:resume', { code: e.code, token: e.token }); },
      onForget: () => {},
    });
    if (code) entree.setCode(code);
    if (message) entree.showError('general', message);
    if (focus) entree.focus();
  }
  // Entrée acceptée trop tard (le joueur est reparti) : on libère la place ; une reprise reste possible plus tard.
  function rendrePlace(d) {
    if (d.resumed) {
      granReprise.save(P, { code: d.code, pid: d.you, token: d.token, username: '' }); // le jeton vient de changer
      socket.emit('pz:leave', {});
      if (d.state && d.state.phase === 'play') granReprise.touch(P, GRACE_MS); else granReprise.clear(P);
    } else socket.emit('pz:leave', { forfeit: true });
  }
  function oublierTardif() {
    if (!tardif) return;
    socket.off('pz:joined', tardif.joined);
    socket.off('pz:error', tardif.error);
    tardif = null;
  }
  function attendreTardif() {
    oublierTardif();
    tardif = { joined: (d) => { oublierTardif(); rendrePlace(d); }, error: () => oublierTardif() };
    socket.on('pz:joined', tardif.joined);
    socket.on('pz:error', tardif.error);
  }
  function occuper() {
    S.demande = true;
    entree.setBusy(true);
    clearBusy();
    S.busyTimer = setTimeout(() => { if (entree) { entree.setBusy(false); entree.showError('general', 'Le serveur ne répond pas. Réessaie dans un instant.'); } }, 10000);
  }
  function quitterSalle() { // le routeur demande confirmation en partie (garde)
    retourAccueil();
  }

  /* ---------- Salle : salon ---------- */
  async function copierLien() {
    const url = `${location.origin}${location.pathname}#/puzzle/${S.code}`;
    try { await navigator.clipboard.writeText(url); granUI.toast('Lien copié.', { type: 'succes' }); } catch { granUI.toast(url, { type: 'info', titre: 'Copie impossible :' }); }
  }
  function afficherSalon({ focus = true } = {}) {
    fermerPlateau();
    S.ecran = 'salon';
    S.etat = null;
    const u = S.ui;
    const hote = estHote();
    u.liste = el('ul', { class: 'pz-joueurs' });
    u.copies = el('section', { class: 'pz-copies', 'aria-labelledby': 'pz-copies-titre' });
    peindreCopies();
    u.sel = selecteur({ valeur: S.st.config, fige: !hote, salle: true, onChange: (v) => { choix = v; ecrire(CLE_CHOIX, v); socket.emit('pz:config', v); } });
    monter(el('div', { class: 'pz-ecran' },
      el('h1', { class: 'pz-titre pz-titre--salon' }, 'Puzzle à plusieurs'),
      el('div', { class: 'pz-code-bloc' },
        el('p', { class: 'pz-code-label' }, 'Code de la salle'),
        el('p', { class: 'pz-code', 'aria-label': `Code de la salle : ${S.code.split('').join(' ')}` }, S.code),
        bouton('key--secondaire key--compact', 'Copier le lien', copierLien)),
      el('section', { 'aria-labelledby': 'pz-autour' }, el('h2', { class: 'pz-sous-titre', id: 'pz-autour' }, 'Autour de la table'), u.liste),
      u.copies,
      u.sel.noeud,
      hote ? el('p', { class: 'pz-aide' }, 'Tu peux commencer seul : les autres arriveront en cours de route avec le code.')
        : el('p', { class: 'pz-aide', role: 'status' }, 'L’hôte choisit l’image et lance le puzzle.'),
      el('div', { class: 'pz-actions' },
        hote ? bouton('key--principal', 'Commencer le puzzle', () => socket.emit('pz:start', {})) : null,
        bouton('key--fantome', 'Quitter la salle', quitterSalle))), focus);
    majSalon();
  }
  // Puzzles commencés à plusieurs, gardés dans ce navigateur. Seul l'hôte peut en reprendre un.
  function peindreCopies() {
    const copies = lireCopies();
    S.ui.copies.hidden = !copies.length;
    S.ui.copies.replaceChildren(
      el('h2', { class: 'pz-sous-titre', id: 'pz-copies-titre', tabindex: -1 }, 'Reprendre un puzzle commencé'),
      el('p', { class: 'pz-aide pz-copies__aide' }, `Gardés dans ce navigateur (${MAX_COOP} au plus). Chaque joueur a sa copie : celui dont la copie est la plus avancée crée la salle et la reprend.`),
      el('ul', { class: 'pz-copies__liste' }, copies.map((c) => {
        const { nom } = G.image(c.etat.plan.image);
        return el('li', { class: 'pz-copie' },
          el('img', { class: 'pz-copie__vue', src: urlVignette(c.etat.plan.image), alt: '', width: 96, height: 54 }),
          el('p', { class: 'pz-copie__texte' }, el('strong', {}, nom), `, ${resumeCopie(c)}`),
          el('div', { class: 'pz-copie__actions' },
            estHote() ? bouton('key--principal key--compact', 'Reprendre', () => reprendreCopie(c.cle), { 'aria-label': `Reprendre ${nom}` }) : null,
            bouton('key--fantome key--compact', 'Effacer', async () => {
              if (!(await dlg.demander('Effacer ce puzzle ?', `${nom} sera effacé de ton navigateur. Les copies des autres joueurs ne changent pas.`, 'Garder', 'Effacer'))) return;
              effacer(c.cle);
              if (S && S.ecran === 'salon' && S.ui.copies) { peindreCopies(); const h = S.ui.copies.querySelector('h2'); if (!S.ui.copies.hidden) h.focus(); }
            }, { 'aria-label': `Effacer ${nom}` })));
      })));
  }
  function majSalon() {
    const u = S.ui;
    if (S.ecran !== 'salon') return;
    u.sel.maj(S.st.config);
    u.liste.replaceChildren(...S.players.map((p) => {
      const pastille = el('span', { class: 'pz-joueur__pastille', 'aria-hidden': 'true' });
      pastille.style.background = couleurDe(p.id);
      return el('li', { class: `pz-joueur${p.connected === false ? ' pz-joueur--absent' : ''}` }, pastille, el('span', { class: 'pz-joueur__nom' }, p.username),
        p.id === S.hostId ? el('span', { class: 'badge badge--hote' }, 'Hôte') : null,
        p.id === S.you ? el('span', { class: 'badge badge--moi' }, 'Toi') : null,
        p.connected === false ? el('span', { class: 'badge badge--absent' }, 'hors ligne') : null);
    }));
  }

  /* ---------- Salle : gestes ---------- */
  function demanderSync() {
    if (!multi() || S.syncTimer) return;
    // Un seul état complet à la fois (100 Ko à 5000 pièces) : sans réponse, on ne redemande qu'après 15 s.
    const attente = Math.max(0, (S.syncEnVol ? 15000 : 2500) - (Date.now() - S.syncAt));
    S.syncTimer = setTimeout(() => {
      S.syncTimer = 0;
      if (!multi()) return;
      S.syncAt = Date.now();
      S.syncEnVol = true;
      socket.emit('pz:sync', {});
      demanderSync(); // relance dans 15 s si le serveur n'a pas répondu (annulée par l'état reçu)
    }, attente);
  }
  // Un geste = { id, piece, fini } : la prise peut être refusée, ou tomber sur un groupe qui vient de changer d'identifiant.
  function envoyerPrise(id, piece) {
    const geste = { id, piece, fini: false };
    const { code } = S;
    S.geste = geste;
    socket.timeout(ACK_MS).emit('pz:grab', { piece }, (err, r) => {
      if (!S || S.code !== code || !S.etat) return;
      if (!err && r && r.ok && r.id === id) {
        if (geste.perdu) libererServeur(id); // geste abandonné avant la réponse : le serveur tient encore la pièce pour nous
        return;
      }
      if (!err && r && r.ok) libererServeur(r.id);
      else if (!err && r && r.by && !geste.fini) granUI.toast(`${nomDe(r.by)} tient déjà cette pièce.`, { type: 'info', duree: 2000 });
      geste.perdu = true;
      if (err && !(S.geste && S.geste !== geste && S.geste.id === id)) libererServeur(id); // réponse perdue : le serveur a peut-être accepté
      const prise = S.plateau && S.plateau.prise();
      if (S.geste === geste && prise && prise.id === id) { S.geste = null; S.enAttente = null; S.plateau.annuler(true); }
      if (err || !r || !r.by) demanderSync();
    });
  }
  function libererServeur(id) {
    const g = S.etat.groupes.get(id);
    if (g) socket.emit('pz:drop', { id, dx: g.dx, dy: g.dy });
  }
  // Un seul envoi par intervalle : la pièce tenue emporte le curseur avec elle, sinon le curseur part seul.
  function planifierEnvoi() {
    if (S.envoiTimer) return;
    S.envoiTimer = setTimeout(() => {
      S.envoiTimer = 0;
      const m = S.enAttente;
      const c = S.curseurNeuf ? S.curseur : undefined;
      S.enAttente = null;
      S.curseurNeuf = false;
      if (!multi() || !socket.connected || !enPartieMulti()) return;
      S.envoi = Date.now();
      // Positions absolues : une perdue est sans conséquence (volatile). La disparition du curseur, elle, doit arriver.
      const prise = S.plateau && S.plateau.prise();
      const main = S.curseur && prise && !prise.clavier ? S.curseur : null; // au clavier, la souris n'a rien à voir avec la pièce
      if (m) socket.volatile.emit('pz:move', main ? { ...m, ...main } : m);
      if (c === null) socket.emit('pz:cursor', {}); // rare : un message de plus passe dans la rafale permise
      else if (c && !m) socket.volatile.emit('pz:cursor', c);
      else if (c && !main) { S.curseurNeuf = true; planifierEnvoi(); } // jamais deux envois par intervalle (anti-flood à 15/s)
    }, Math.max(0, ENVOI_MS - (Date.now() - S.envoi)));
  }
  function envoyerDepot(id, dx, dy) {
    if (S.geste) S.geste.fini = true;
    S.geste = null;
    S.enAttente = null;
    const { code } = S;
    if (!socket.connected) return; // le serveur a déjà lâché la pièce, la reprise renverra l'état
    socket.timeout(ACK_MS).emit('pz:drop', { id, dx, dy }, (err, r) => {
      if (S && S.code === code && (err || !r || !r.ok)) demanderSync();
    });
  }
  function perdreGeste() {
    if (S.geste) S.geste.perdu = true;
    S.geste = null; S.enAttente = null;
    if (S.plateau) S.plateau.annuler(false);
  }
  // La pièce tenue ici a disparu sous la main (emboîtée par un autre joueur).
  function verifierPrise() {
    const prise = S.plateau && S.plateau.prise();
    if (!prise) return;
    const g = S.etat.groupes.get(prise.id);
    if (!g || g.fixe) perdreGeste();
  }
  // Révision attendue : un trou signifie un message perdu.
  function suivreRev(rev) {
    if (rev === S.rev + 1) { S.rev = rev; return true; }
    if (rev <= S.rev) return false; // déjà compris dans l'état reçu
    demanderSync();
    return false;
  }

  /* ---------- Salle : copies locales (reprise un autre jour) ---------- */
  // Assemblages par pseudo, séance en cours et séances d'avant une reprise.
  function comptes() {
    const m = new Map();
    [...S.st.anciens, ...Object.values(S.st.contribs)].forEach((c) => m.set(c.username, (m.get(c.username) || 0) + c.n));
    return [...m].map(([username, n]) => ({ username, n })).sort((a, b) => b.n - a.n);
  }
  // Image et taille dans la clé : une partie d'une autre salle avec la même graine ne touche jamais cette copie.
  const cleCopie = (etat) => `${CLE_COOP}${etat.graine}-${etat.plan.image}-${etat.plan.taille}`;
  function lireCopie(cle) {
    const o = lire(cle);
    const etat = o && G.restaurer(o);
    if (!etat || etat.fini || cleCopie(etat) !== cle) return null;
    return {
      cle, etat,
      temps: Number.isFinite(o.temps) && o.temps > 0 ? o.temps : 0,
      maj: Number.isFinite(o.maj) ? o.maj : 0,
      contribs: Array.isArray(o.contribs) ? o.contribs : [],
    };
  }
  function clesCopies() {
    try { return Object.keys(localStorage).filter((k) => k.startsWith(CLE_COOP)); } catch { return []; }
  }
  // Copies lisibles, de la plus récente à la plus ancienne.
  function lireCopies() {
    return clesCopies().map((k) => lireCopie(k)).filter(Boolean).sort((a, b) => b.maj - a.maj);
  }
  function resumeCopie(c) {
    const { joints, plan } = c.etat;
    const quand = c.maj ? new Date(c.maj).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '';
    return `${joints} pièces emboîtées sur ${plan.n}${quand ? `, le ${quand}` : ''}`;
  }
  function planifierCopie() { if (!S.copieTimer) S.copieTimer = setTimeout(copier, COPIE_MS); }
  function copier() {
    clearTimeout(S.copieTimer); S.copieTimer = 0;
    if (!enPartieMulti() || !S.etat || S.etat.fini || S.douteux || !S.etat.joints) return;
    const joue = !!S.st.contribs[S.you] || estHote();
    const cle = cleCopie(S.etat);
    const avant = lireCopie(cle);
    if (avant && avant.etat.joints > S.etat.joints) return; // une copie plus avancée (autre séance) : on la garde
    // Simple visiteur : il peut garder une première copie, jamais toucher à celles qu'il a déjà.
    if (!joue && (avant || !Object.keys(S.st.contribs).length || lireCopies().length >= MAX_COOP)) return;
    const ok = ecrire(cle, { ...G.exporter(S.etat), temps: tempsEcoule(), maj: Date.now(), contribs: comptes() });
    if (!ok) {
      if (!S.sauveEchec) granUI.toast('Ton navigateur refuse la sauvegarde : compte sur la copie des autres joueurs.', { type: 'erreur' });
      S.sauveEchec = true;
      return;
    }
    if (!avant) faireDeLaPlace(cle);
  }
  // Au-delà de MAX_COOP copies, la moins avancée des autres part ; une petite partie ne chasse jamais un grand puzzle.
  function faireDeLaPlace(cle) {
    const copies = lireCopies();
    if (copies.length <= MAX_COOP) return;
    const grand = (c) => c.etat.plan.n > G.PETIT;
    const moi = copies.find((c) => c.cle === cle);
    const autres = copies.filter((c) => c.cle !== cle && (grand(moi) || !grand(c))).sort((a, b) => a.etat.joints - b.etat.joints);
    if (!autres.length) { effacer(cle); return; }
    effacer(autres[0].cle);
    if (grand(autres[0])) granUI.toast(`Trop de puzzles gardés : la copie la moins avancée (${G.image(autres[0].etat.plan.image).nom}) a été effacée.`, { type: 'info', duree: 8000 });
  }
  function reprendreCopie(cle) {
    const c = lireCopie(cle);
    if (!c) { granUI.toast('Cette sauvegarde n’existe plus.', { type: 'erreur' }); if (S.ecran === 'salon') peindreCopies(); return; }
    const envoi = { puzzle: G.exporter(c.etat), elapsedMs: c.temps, contribs: c.contribs };
    if (JSON.stringify(envoi).length > MAX_ENVOI) { granUI.toast('Cette sauvegarde est trop lourde pour être envoyée.', { type: 'erreur' }); return; }
    socket.timeout(ACK_MS * 2).emit('pz:load', envoi, (err) => { if (err && S && S.ecran === 'salon') granUI.toast('Le serveur ne répond pas. Réessaie dans un instant.', { type: 'erreur' }); });
  }

  /* ---------- Salle : état ---------- */
  async function appliquerEtat(st, { focus = true } = {}) {
    const avant = S.st ? S.st.phase : null;
    if (st.phase === 'lobby') copier(); // l'hôte arrête la partie (ou le serveur la ferme) : dernière copie
    S.syncEnVol = false;
    S.douteux = false;
    S.ticVu = 0;
    clearTimeout(S.syncTimer); S.syncTimer = 0; // cet état répond à toute demande en attente
    S.st = st;
    S.rev = Number.isInteger(st.rev) ? st.rev : 0;
    if (!st.contribs) st.contribs = {};
    if (!Array.isArray(st.anciens)) st.anciens = [];
    majGarde();
    if (st.phase === 'lobby' || !st.puzzle) {
      S.tenus = new Map();
      if (S.ecran === 'salon') majSalon(); else afficherSalon({ focus });
      return;
    }
    const etat = G.restaurer(st.puzzle);
    if (!etat) { granUI.toast('Ce puzzle n’existe plus dans ta version du site. Recharge la page.', { type: 'erreur' }); return; }
    S.tenus = new Map((st.held || []).filter(([, pid]) => pid !== S.you).map(([id, pid]) => [id, { pid, at: Date.now(), depuis: Date.now() }]));
    S.temps = Number.isFinite(st.elapsedMs) ? st.elapsedMs : 0;
    S.depuis = st.phase === 'play' ? Date.now() : 0;
    if (st.phase === 'done' && st.contribs[S.you]) effacer(cleCopie(etat));
    const meme = S.ecran === 'jeu' && S.etat && S.etat.graine === etat.graine && S.etat.plan.image === etat.plan.image && S.etat.plan.taille === etat.plan.taille;
    if (meme && !S.plateau) { S.etat = etat; planifierCopie(); return; } // l'image charge encore : ouvrirPlateau prendra cet état
    if (meme) {
      // Geste en cours : on garde la pièce sous la main si elle existe toujours.
      const prise = S.plateau.prise();
      const tenue = prise && S.etat.groupes.get(prise.id);
      const nouvelle = prise && etat.groupes.get(prise.id);
      if (tenue && nouvelle && !nouvelle.fixe && nouvelle.pieces.length === tenue.pieces.length) { nouvelle.dx = tenue.dx; nouvelle.dy = tenue.dy; }
      S.etat = etat;
      verifierPrise();
      S.plateau.setEtat(etat);
      majHud(); majTemps();
      planifierCopie();
      if (st.phase === 'done') finMulti(avant === 'play');
      return;
    }
    S.etat = etat;
    planifierCopie();
    await ouvrirTable();
  }
  async function ouvrirTable() {
    if (!(await ouvrirPlateau())) return;
    S.plateau.setEtat(S.etat); // un état a pu arriver pendant le chargement de l'image
    majHud();
    if (S.st.phase === 'done') finMulti(false);
  }
  function finMulti(vientDeFinir) {
    const { plan } = S.etat;
    perdreGeste();
    clearInterval(S.tic); S.tic = 0;
    majTemps();
    S.plateau.feter();
    S.plateau.oublierCurseurs(); // plus rien à montrer sur l'image terminée
    const contribs = Object.values(S.st.contribs).sort((a, b) => b.n - a.n);
    const avant = S.st.anciens.map((c) => `${c.username} ${c.n}`).join(', ');
    const hote = estHote();
    panneauFin('Puzzle terminé',
      [el('p', {}, `${G.image(plan.image).nom}, ${plan.n} pièces en ${duree(S.temps)}.`),
        el('ul', { class: 'pz-fin__contribs' }, contribs.map((c) => el('li', {}, el('span', {}, c.username), el('span', {}, `${c.n} pièce${c.n > 1 ? 's' : ''}`)))),
        avant ? el('p', { class: 'pz-fin__note' }, `Avant la reprise, d’après la sauvegarde : ${avant}.`) : null],
      hote ? [bouton('key--principal', 'Un autre puzzle', () => socket.emit('pz:lobby', {})), bouton('key--secondaire', 'Quitter la salle', quitterSalle)]
        : [el('p', { class: 'pz-fin__note', role: 'status' }, 'L’hôte peut lancer un autre puzzle.'), bouton('key--secondaire', 'Quitter la salle', quitterSalle)]);
    if (vientDeFinir) annoncer('Puzzle terminé.');
  }

  function setJoueurs(players) {
    S.players = Array.isArray(players) ? players : [];
    S.rangs = {};
    S.players.forEach((p, i) => { S.names[p.id] = p.username; S.rangs[p.id] = i; });
  }
  function afficherRemplace() {
    fermerPlateau();
    S.code = null; S.replaced = true; S.ecran = null;
    granRouter.setLeaveGuard(null);
    monter(el('div', { class: 'pz-ecran' },
      el('h1', { class: 'pz-titre pz-titre--salon' }, 'Puzzle repris dans un autre onglet'),
      el('p', { class: 'pz-aide' }, 'Ta place à la table est maintenant occupée par un autre onglet. Tu peux fermer celui-ci.'),
      el('div', { class: 'pz-actions' }, bouton('key--principal', 'Retour à l’accueil', retourAccueil))));
  }

  /* ---------- Écouteurs socket ---------- */
  const enJeuMulti = () => multi() && S.etat && S.st && S.st.phase === 'play';
  const surSocket = {
    'pz:joined': (d) => {
      if (S.ecran !== 'entree' && !S.code) { S.demande = false; rendrePlace(d); return; } // arrivée tardive : le joueur est reparti au menu
      clearBusy();
      S.demande = false;
      const neuf = !d.resumed;
      S.code = d.code; S.you = d.you; S.hostId = d.hostId; S.replaced = false;
      setJoueurs(d.players);
      const moi = S.players.find((p) => p.id === d.you);
      if (moi) S.username = moi.username;
      granReprise.save(P, { code: d.code, pid: d.you, token: d.token, username: S.username });
      statut.hidden = true;
      entree = null;
      if (d.resumed && S.auto) granUI.toast(`Tu es de retour dans la salle ${d.code}`, { type: 'succes' });
      S.auto = false;
      perdreGeste();
      const { aCharger } = S;
      S.aCharger = null;
      appliquerEtat(d.state || { phase: 'lobby', config: choix, contribs: {}, rev: 0 });
      // Nouvelle salle : on part du puzzle choisi au menu.
      if (neuf && aCharger !== null && estHote() && S.st.phase === 'lobby') reprendreCopie(aCharger);
      else if (neuf && estHote() && S.players.length === 1 && S.st.phase === 'lobby' && (S.st.config.image !== choix.image || S.st.config.taille !== choix.taille)) socket.emit('pz:config', choix);
    },
    'pz:room': (d) => {
      if (!S.code) return;
      const hoteAvant = S.hostId;
      S.hostId = d.hostId; setJoueurs(d.players);
      if (S.plateau) S.plateau.garderCurseurs(new Set(S.players.filter((p) => p.connected !== false).map((p) => p.id)));
      if (!S.st) return;
      const bascule = hoteAvant !== S.hostId && (hoteAvant === S.you || S.hostId === S.you);
      if (S.ecran === 'salon') { if (bascule) afficherSalon({ focus: false }); else majSalon(); } else if (S.ecran === 'jeu') {
        majHud();
        if (S.plateau) S.plateau.peindre();
        if (bascule && S.st.phase === 'done' && S.plateau) finMulti(false);
      }
    },
    'pz:state': (st) => { if (S.code && st && typeof st === 'object') appliquerEtat(st); },
    'pz:grab': (d) => {
      if (!enJeuMulti() || !S.etat.groupes.has(d.id)) return;
      const prise = S.plateau && S.plateau.prise();
      if (prise && prise.id === d.id && d.pid !== S.you) { if (S.geste) S.geste.perdu = true; S.geste = null; S.enAttente = null; S.plateau.annuler(true); }
      S.tenus.set(d.id, { pid: d.pid, at: Date.now(), depuis: Date.now() });
      if (S.plateau) S.plateau.devant(d.id);
    },
    'pz:move': (d) => {
      if (!enJeuMulti()) return;
      const g = S.etat.groupes.get(d.id);
      const t = S.tenus.get(d.id);
      if (!g || g.fixe || !t) return;
      t.at = Date.now();
      const x0 = g.dx; const y0 = g.dy;
      g.dx = d.dx; g.dy = d.dy;
      if (!S.plateau) return;
      S.plateau.glisser(d.id, x0, y0, d.dx, d.dy);
      if (Number.isFinite(d.x) && Number.isFinite(d.y)) S.plateau.curseur(t.pid, d.x, d.y);
    },
    'pz:cursor': (d) => {
      if (!enJeuMulti() || !S.plateau || !d || d.pid === S.you || !S.names[d.pid]) return;
      if (Number.isFinite(d.x) && Number.isFinite(d.y)) S.plateau.curseur(d.pid, d.x, d.y);
      else S.plateau.curseur(d.pid, null);
    },
    'pz:release': (d) => {
      if (!enJeuMulti()) return;
      S.tenus.delete(d.id);
      const g = S.etat.groupes.get(d.id);
      const prise = S.plateau && S.plateau.prise();
      if (d.pid === S.you && prise && prise.id === d.id) perdreGeste(); // reprise à notre place par un autre joueur
      if (suivreRev(d.rev) && g && !g.fixe) { g.dx = d.dx; g.dy = d.dy; }
      if (S.plateau) S.plateau.peindre();
    },
    'pz:drop': (d) => {
      if (!enJeuMulti()) return;
      if (!suivreRev(d.rev)) return;
      if (!G.appliquer(S.etat, d)) { S.douteux = true; demanderSync(); return; }
      S.tenus.delete(d.id);
      (d.absorbes || []).forEach((id) => S.tenus.delete(id));
      if (d.joints) S.st.contribs[d.pid] = { username: nomDe(d.pid), n: d.n };
      planifierCopie();
      verifierPrise();
      if (S.etat.joints !== d.total) { S.douteux = true; demanderSync(); }
      if (S.etat.fini && S.st.contribs[S.you]) effacer(cleCopie(S.etat));
      if (S.plateau) S.plateau.majGroupes();
      if (d.joints && d.pid === S.you) annoncer(`Emboîté. ${S.etat.joints} sur ${S.etat.plan.n}.`);
      majHud();
    },
    'pz:replaced': () => { if (S.code) afficherRemplace(); },
    'pz:error': (e) => {
      const code = e && e.code;
      const msg = (e && e.message) || 'Une erreur est survenue.';
      clearBusy();
      S.demande = false;
      if (code === 'resume_failed') {
        granReprise.clear(P);
        if (!S.code && S.ecran !== 'entree') return; // réponse tardive : on ne dérange pas la partie solo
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
      if (S.ecran === 'salon') majSalon(); // un choix refusé revient à celui du serveur
      granUI.toast(msg, { type: 'erreur' });
    },
    connect: () => {
      statut.hidden = true;
      if (!S.code || S.replaced) return;
      const e = granReprise.get(P);
      if (e) { S.auto = true; socket.emit('pz:resume', { code: e.code, token: e.token }); } else allerEntree(null, { message: 'Ta place dans la salle a expiré.', focus: true });
    },
    disconnect: () => {
      if (!S.code) return;
      copier();
      pauser(); // le temps reprend avec l'état du serveur
      if (enPartieMulti()) granReprise.touch(P, GRACE_MS);
      perdreGeste();
      S.tenus = new Map();
      S.curseur = null;
      if (S.plateau) { S.plateau.oublierCurseurs(); S.plateau.peindre(); }
      statut.textContent = 'Connexion perdue. Reconnexion en cours…';
      statut.hidden = false;
    },
  };
  const surPagehide = () => { if (!S) return; if (enPartieMulti()) { copier(); granReprise.touch(P, GRACE_MS); } else sauver(); };
  const surVisibilite = () => {
    if (!S || multi() || S.ecran !== 'jeu' || !S.plateau || S.etat.fini) return;
    if (document.hidden) { pauser(); sauver(); } else if (!S.depuis) S.depuis = Date.now();
  };
  // Même partie solo ouverte dans un autre onglet : sa version fait foi (sinon elle compterait deux fois).
  const surStockage = (e) => {
    if (e.key !== CLE_PARTIE || !S || multi() || S.ecran !== 'jeu' || !S.etat || S.etat.fini) return;
    clearTimeout(S.sauveTimer); S.sauveTimer = 0;
    granUI.toast('Ton puzzle continue dans un autre onglet.', { type: 'info' });
    afficherMenu();
  };
  const surEchap = (e) => {
    if (e.key !== 'Escape' || !S || !S.agrandi || (dlg && dlg.open)) return;
    const b = [...racine.querySelectorAll('.pz-outil')].find((x) => x.textContent === 'Réduire');
    if (b) b.click();
  };

  let attache = false;
  function attacher() {
    if (attache) return;
    attache = true;
    Object.entries(surSocket).forEach(([ev, fn]) => socket.on(ev, fn));
    window.addEventListener('pagehide', surPagehide);
    document.addEventListener('visibilitychange', surVisibilite);
    document.addEventListener('keydown', surEchap);
    window.addEventListener('storage', surStockage);
  }
  function detacher() {
    if (!attache) return;
    attache = false;
    Object.entries(surSocket).forEach(([ev, fn]) => socket.off(ev, fn));
    window.removeEventListener('pagehide', surPagehide);
    document.removeEventListener('visibilitychange', surVisibilite);
    document.removeEventListener('keydown', surEchap);
    window.removeEventListener('storage', surStockage);
  }

  /* ---------- Routeur ---------- */
  granRouter.register('puzzle', {
    enter(params) {
      const point = document.querySelector('[data-vue="puzzle"] [data-montage]');
      if (!point) return;
      racine = point;
      S = nouvelEtat();
      const c = lire(CLE_CHOIX);
      if (c && G.plan(c.image, c.taille)) choix = { image: c.image, taille: c.taille };
      statut = el('p', { class: 'pz-statut', role: 'status', hidden: true });
      vue = el('div', { class: 'pz' });
      construireDialogue();
      racine.replaceChildren(statut, vue, dlg);
      oublierTardif();
      attacher();
      if (params && params.code) afficherEntree(params.code); else afficherMenu({ focus: false });
    },
    leave() {
      detacher();
      if (!S) return;
      clearBusy();
      clearTimeout(S.syncTimer);
      sauver();
      copier();
      clearTimeout(S.copieTimer);
      if (!S.code && S.demande) attendreTardif();
      if (S.code && !S.replaced) {
        const enCours = enPartieMulti();
        socket.emit('pz:leave', {});
        if (enCours) granReprise.touch(P, GRACE_MS); else granReprise.clear(P);
      }
      if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(false); }
      if (dlg && dlg.open) dlg.close();
      granRouter.setLeaveGuard(null);
      fermerPlateau();
      S = nouvelEtat();
      entree = null;
      granAuth.flushReconnect();
    },
  });
})();
