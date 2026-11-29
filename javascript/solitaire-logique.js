/* global module */
// Solitaire (Klondike) : règles pures (globale granSolitaire, ou module.exports sous Node pour les tests).
// Aucune dépendance au DOM. Un état n'est jamais modifié : chaque coup rend un nouvel état, ou null s'il est interdit.
//
// Carte : entier 0 à 51. Couleur = carte / 13 (0 pique, 1 cœur, 2 carreau, 3 trèfle), rang = carte % 13 (0 As, 12 Roi).
// Source : { zone: 'defausse' } | { zone: 'colonne', i, j } (j = rang dans les visibles) | { zone: 'fondation', i }
// Destination : { zone: 'colonne', i } | { zone: 'fondation' } (la fondation est celle de la couleur de la carte)
const granSolitaire = (() => {
  const AS = 0;
  const ROI = 12;
  const COULEURS = ['pique', 'cœur', 'carreau', 'trèfle'];
  const RANGS = ['As', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'Valet', 'Dame', 'Roi'];
  const POINTS = { fondation: 10, defausseColonne: 5, retournement: 5, retourFondation: -15 };

  const couleur = (c) => Math.floor(c / 13);
  const rang = (c) => c % 13;
  const rouge = (c) => couleur(c) === 1 || couleur(c) === 2;
  const nom = (c) => `${RANGS[rang(c)]} de ${COULEURS[couleur(c)]}`;
  const dernier = (t) => t[t.length - 1];
  // Dans un tableau : b se pose sur a (rang juste en dessous, couleurs alternées).
  const suite = (a, b) => rang(b) === rang(a) - 1 && rouge(a) !== rouge(b);

  function melanger(rnd) {
    const t = Array.from({ length: 52 }, (_, i) => i);
    for (let i = 51; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [t[i], t[j]] = [t[j], t[i]];
    }
    return t;
  }

  /* Donne : 7 colonnes de 1 à 7 cartes (la dernière visible), les 24 autres au talon. */
  function nouvelle({ tirage = 1, rnd = Math.random } = {}) {
    const paquet = melanger(rnd);
    const colonnes = [];
    for (let i = 0; i < 7; i += 1) {
      const cartes = paquet.splice(0, i + 1);
      colonnes.push({ cachees: cartes.slice(0, i), visibles: cartes.slice(i) });
    }
    return { tirage: tirage === 3 ? 3 : 1, talon: paquet, defausse: [], eventail: 0, fondations: [[], [], [], []], colonnes, score: 0, coups: 0, recyclages: 0 };
  }

  const copie = (e) => ({
    ...e,
    talon: e.talon.slice(),
    defausse: e.defausse.slice(),
    fondations: e.fondations.map((f) => f.slice()),
    colonnes: e.colonnes.map((c) => ({ cachees: c.cachees.slice(), visibles: c.visibles.slice() })),
  });
  const noter = (e, points) => { e.score = Math.max(0, e.score + points); };

  /* Talon : tire 1 ou 3 cartes. Talon vide : la défausse est retournée sans être mélangée, autant de fois qu'on veut.
     Barème classique : chaque recyclage coûte 100 points en tirage 1 ; en tirage 3, 20 points à partir du 4e. */
  function piocher(e) {
    if (!e.talon.length && !e.defausse.length) return null;
    const n = copie(e);
    if (n.talon.length) {
      const k = Math.min(n.tirage, n.talon.length);
      for (let i = 0; i < k; i += 1) n.defausse.push(n.talon.pop());
      n.eventail = k;
    } else {
      n.talon = n.defausse.reverse();
      n.defausse = [];
      n.eventail = 0;
      n.recyclages += 1;
      if (n.tirage === 1) noter(n, -100);
      else if (n.recyclages > 3) noter(n, -20);
    }
    n.coups += 1;
    return n;
  }

  /* Cartes prises par cette source (la première est celle qui sera posée), ou null si la prise est interdite. */
  function prise(e, s) {
    if (!s) return null;
    if (s.zone === 'defausse') return e.defausse.length ? [dernier(e.defausse)] : null;
    if (s.zone === 'fondation') return e.fondations[s.i] && e.fondations[s.i].length ? [dernier(e.fondations[s.i])] : null;
    if (s.zone === 'colonne') {
      const c = e.colonnes[s.i];
      return c && Number.isInteger(s.j) && s.j >= 0 && s.j < c.visibles.length ? c.visibles.slice(s.j) : null;
    }
    return null;
  }

  // Colonne vide : un Roi seulement. Fondation : As, puis la même couleur dans l'ordre.
  const accepteColonne = (c, carte) => (c.visibles.length ? suite(dernier(c.visibles), carte) : !c.cachees.length && rang(carte) === ROI);
  const accepteFondation = (e, carte) => rang(carte) === e.fondations[couleur(carte)].length;

  function permis(e, s, d) {
    const cartes = prise(e, s);
    if (!cartes || !d) return false;
    if (d.zone === 'fondation') return s.zone !== 'fondation' && cartes.length === 1 && accepteFondation(e, cartes[0]);
    if (d.zone !== 'colonne' || !e.colonnes[d.i]) return false;
    if (s.zone === 'colonne' && s.i === d.i) return false;
    return accepteColonne(e.colonnes[d.i], cartes[0]);
  }

  function deplacer(e, s, d) {
    if (!permis(e, s, d)) return null;
    const n = copie(e);
    const cartes = prise(n, s);
    if (s.zone === 'defausse') { n.defausse.pop(); n.eventail = n.defausse.length ? Math.max(1, n.eventail - 1) : 0; }
    else if (s.zone === 'fondation') n.fondations[s.i].pop();
    else n.colonnes[s.i].visibles.length = s.j;
    if (d.zone === 'fondation') { n.fondations[couleur(cartes[0])].push(cartes[0]); noter(n, POINTS.fondation); }
    else {
      n.colonnes[d.i].visibles.push(...cartes);
      if (s.zone === 'defausse') noter(n, POINTS.defausseColonne);
      if (s.zone === 'fondation') noter(n, POINTS.retourFondation);
    }
    if (s.zone === 'colonne') {
      const c = n.colonnes[s.i];
      if (!c.visibles.length && c.cachees.length) { c.visibles.push(c.cachees.pop()); noter(n, POINTS.retournement); }
    }
    n.coups += 1;
    return n;
  }

  const gagne = (e) => e.fondations.every((f) => f.length === 13);

  // Plus rien de caché nulle part : la fin est acquise, le jeu peut monter les cartes tout seul.
  const finissable = (e) => !gagne(e) && !e.talon.length && !e.defausse.length && e.colonnes.every((c) => !c.cachees.length);
  function etapeFin(e) {
    if (!finissable(e)) return null;
    for (let i = 0; i < 7; i += 1) {
      const n = deplacer(e, { zone: 'colonne', i, j: e.colonnes[i].visibles.length - 1 }, { zone: 'fondation' });
      if (n) return n;
    }
    return null;
  }

  const colonnePour = (e, s) => {
    for (let i = 0; i < 7; i += 1) if (permis(e, s, { zone: 'colonne', i })) return { zone: 'colonne', i };
    return null;
  };

  /* Un coup qui fait avancer la partie, ou null : { source, dest } ou { piocher: true }. */
  function indice(e) {
    const haut = (i) => ({ zone: 'colonne', i, j: e.colonnes[i].visibles.length - 1 });
    const defausse = { zone: 'defausse' };
    const fondation = { zone: 'fondation' };
    for (let i = 0; i < 7; i += 1) if (permis(e, haut(i), fondation)) return { source: haut(i), dest: fondation };
    if (permis(e, defausse, fondation)) return { source: defausse, dest: fondation };
    // Vider une colonne sans carte cachée ne sert que si un Roi attend une place.
    const roiEnAttente = [...e.talon, ...e.defausse].some((c) => rang(c) === ROI)
      || e.colonnes.some((c) => c.cachees.some((x) => rang(x) === ROI) || (c.cachees.length && rang(c.visibles[0]) === ROI));
    for (let i = 0; i < 7; i += 1) {
      const c = e.colonnes[i];
      if (!c.visibles.length) continue;
      const source = { zone: 'colonne', i, j: 0 };
      const dest = colonnePour(e, source);
      if (dest && (c.cachees.length || (rang(c.visibles[0]) !== ROI && roiEnAttente))) return { source, dest };
    }
    const dest = e.defausse.length ? colonnePour(e, defausse) : null;
    if (dest) return { source: defausse, dest };
    // Déplacer une partie de suite pour libérer une carte qui monte aussitôt.
    for (let i = 0; i < 7; i += 1) {
      const v = e.colonnes[i].visibles;
      for (let j = 1; j < v.length; j += 1) {
        const source = { zone: 'colonne', i, j };
        const d = accepteFondation(e, v[j - 1]) ? colonnePour(e, source) : null;
        if (d) return { source, dest: d };
      }
    }
    // Le talon : un tour complet suffit à voir toutes les cartes accessibles.
    let t = e;
    for (let k = 0; k < 60; k += 1) {
      t = piocher(t);
      if (!t) return null;
      if (t.defausse.length && (permis(t, defausse, fondation) || colonnePour(t, defausse))) return { piocher: true };
    }
    return null;
  }

  /* Relit une sauvegarde : renvoie un état propre, ou null si elle est incohérente (52 cartes, règles de chaque tas). */
  function restaurer(o) {
    if (!o || typeof o !== 'object' || (o.tirage !== 1 && o.tirage !== 3)) return null;
    const vues = new Set();
    const tas = (t) => Array.isArray(t) && t.length <= 52 && t.every((c) => Number.isInteger(c) && c >= 0 && c < 52 && !vues.has(c) && vues.add(c));
    const entier = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
    if (!tas(o.talon) || !tas(o.defausse)) return null;
    if (!Array.isArray(o.fondations) || o.fondations.length !== 4 || !Array.isArray(o.colonnes) || o.colonnes.length !== 7) return null;
    if (!o.fondations.every((f, i) => tas(f) && f.every((c, k) => c === i * 13 + k))) return null;
    for (const [i, c] of o.colonnes.entries()) {
      if (!c || !tas(c.cachees) || !tas(c.visibles) || c.cachees.length > i) return null;
      if (c.cachees.length && !c.visibles.length) return null;
      if (c.visibles.some((x, k) => k > 0 && !suite(c.visibles[k - 1], x))) return null;
    }
    if (vues.size !== 52 || !entier(o.score, 1e4) || !entier(o.coups, 1e6) || !entier(o.recyclages, 1e6)) return null;
    if (!entier(o.eventail, Math.min(o.tirage, o.defausse.length)) || (o.defausse.length && !o.eventail)) return null;
    return copie({ tirage: o.tirage, talon: o.talon, defausse: o.defausse, eventail: o.eventail, fondations: o.fondations, colonnes: o.colonnes, score: o.score, coups: o.coups, recyclages: o.recyclages });
  }

  return { AS, ROI, RANGS, COULEURS, couleur, rang, rouge, nom, nouvelle, piocher, prise, permis, deplacer, gagne, finissable, etapeFin, indice, restaurer };
})();
if (typeof module !== 'undefined') module.exports = granSolitaire;
