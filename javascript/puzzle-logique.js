/* global module */
// Puzzle : catalogue et règles pures (globale granPuzzle, ou module.exports sous Node).
// COPIE IDENTIQUE dans backend/lib/puzzle-logique.js (Render ne déploie que backend/) : un test compare les deux fichiers.
// Monde : l'image fait 1000 unités de large, son coin haut gauche est à (0, 0). Pas de rotation.
// Un groupe de pièces est rigide : position d'une pièce = sa place finale + décalage (dx, dy) de son groupe.
// Un groupe fixé au cadre a un décalage nul et ne bouge plus.
const granPuzzle = (() => {
  // Pour ajouter une image : fichier dans images/puzzle/<id>.jpg, vignette dans images/puzzle/vignettes/, et une ligne ici (w, h = pixels).
  const IMAGES = [
    { id: 'sieste', nom: 'Sieste au soleil', w: 735, h: 412 },
    { id: 'fenetre', nom: 'Trois chats à la fenêtre', w: 1178, h: 660 },
    { id: 'duel', nom: 'Le duel des couronnes', w: 735, h: 413 },
    { id: 'frigo', nom: 'Raid sur le frigo', w: 736, h: 417 },
    { id: 'patte', nom: 'Une patte dans la neige', w: 736, h: 414 },
    { id: 'jardin', nom: 'Le jardin oublié', w: 1732, h: 736 },
    { id: 'chateau', nom: 'Le château des collines', w: 1136, h: 640 },
  ];
  const TAILLES = [
    { id: 'mini', nom: 'Mini', vise: 24 },
    { id: 'petit', nom: 'Petit', vise: 50 },
    { id: 'moyen', nom: 'Moyen', vise: 100 },
    { id: 'grand', nom: 'Grand', vise: 150 },
    { id: 'geant', nom: 'Géant', vise: 300 },
  ];
  const LARGEUR = 1000;
  const TOLERANCE = 0.24; // part du plus petit côté d'une pièce
  const MARGE_X = 0.4; // table : place libre autour du cadre, en part de l'image
  const MARGE_Y = 0.55;
  const MAX_GRAINE = 2 ** 31;

  const image = (id) => IMAGES.find((i) => i.id === id) || null;
  const taille = (id) => TAILLES.find((t) => t.id === id) || null;
  const arrondi = (v) => Math.round(v * 100) / 100;
  const borne = (v, min, max) => Math.min(max, Math.max(min, v));

  // Grille dont le nombre de pièces est le plus proche de la cible, avec des pièces presque carrées.
  function grille(img, vise) {
    let best = null;
    for (let rows = 2; rows <= 40; rows += 1) {
      const cols = Math.max(2, Math.round((rows * img.w) / img.h));
      const ecart = Math.abs(cols * rows - vise);
      if (!best || ecart < best.ecart) best = { cols, rows, ecart };
    }
    return { cols: best.cols, rows: best.rows };
  }

  // Géométrie d'une partie, ou null si l'image ou la taille n'existe pas.
  function plan(imageId, tailleId) {
    const img = image(imageId);
    const t = taille(tailleId);
    if (!img || !t) return null;
    const { cols, rows } = grille(img, t.vise);
    const H = (LARGEUR * img.h) / img.w;
    const cw = LARGEUR / cols;
    const ch = H / rows;
    return {
      image: img.id, taille: t.id, cols, rows, n: cols * rows, W: LARGEUR, H, cw, ch,
      tol: Math.min(cw, ch) * TOLERANCE,
      table: { x: -LARGEUR * MARGE_X, y: -H * MARGE_Y, w: LARGEUR * (1 + 2 * MARGE_X), h: H * (1 + 2 * MARGE_Y) },
    };
  }

  // Générateur déterministe (mulberry32) : même graine, mêmes formes et même mélange chez tous.
  function hasard(graine) {
    let a = graine >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function melange(liste, rnd) {
    const a = liste.slice();
    for (let i = a.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  const place = (p, i) => ({ x: (i % p.cols) * p.cw, y: Math.floor(i / p.cols) * p.ch });
  const bord = (p, i) => i % p.cols === 0 || i % p.cols === p.cols - 1 || i < p.cols || i >= p.n - p.cols;
  function voisins(p, i) {
    const c = i % p.cols;
    const v = [];
    if (c > 0) v.push(i - 1);
    if (c < p.cols - 1) v.push(i + 1);
    if (i >= p.cols) v.push(i - p.cols);
    if (i < p.n - p.cols) v.push(i + p.cols);
    return v;
  }

  // Au moins `besoin` cases réparties sur la table, hors du cadre. Les rangées se resserrent jusqu'à ce que tout tienne.
  function cases(p, besoin) {
    const { table: t } = p;
    for (let pas = 1.6; ; pas *= 0.96) {
      const px = p.cw * pas;
      const py = p.ch * pas;
      const nx = Math.floor((t.w - p.cw) / px) + 1;
      const ny = Math.floor((t.h - p.ch) / py) + 1;
      const ox = t.x + (t.w - p.cw - (nx - 1) * px) / 2;
      const oy = t.y + (t.h - p.ch - (ny - 1) * py) / 2;
      const liste = [];
      for (let j = 0; j < ny; j += 1) {
        for (let i = 0; i < nx; i += 1) {
          const x = ox + i * px;
          const y = oy + j * py;
          const dedans = x + p.cw > -p.cw * 0.2 && x < p.W + p.cw * 0.2 && y + p.ch > -p.ch * 0.2 && y < p.H + p.ch * 0.2;
          if (!dedans) liste.push({ x, y });
        }
      }
      if (liste.length >= besoin || pas < 0.2) return liste;
    }
  }

  // Étend les pièces seules non prises (`pris` : groupes tenus par un joueur) autour du cadre.
  function ranger(e, graine, pris = null) {
    const p = e.plan;
    const rnd = hasard(graine);
    const seules = [];
    e.groupes.forEach((g, id) => { if (!g.fixe && g.pieces.length === 1 && !(pris && pris.has(id))) seules.push(g); });
    const libres = melange(cases(p, seules.length), rnd);
    melange(seules, rnd).forEach((g, k) => {
      const s = libres[k % libres.length];
      const h = place(p, g.pieces[0]);
      g.dx = arrondi(s.x + (rnd() - 0.5) * p.cw * 0.15 - h.x);
      g.dy = arrondi(s.y + (rnd() - 0.5) * p.ch * 0.15 - h.y);
      recadrer(p, g);
    });
  }

  // État : { plan, graine, groupeDe: [id par pièce], groupes: Map id -> { pieces, dx, dy, fixe }, joints, fini }
  // joints : nombre d'assemblages faits, de 0 à plan.n (chaque pièce finit par rejoindre le cadre).
  function nouvelle(imageId, tailleId, graine) {
    const p = plan(imageId, tailleId);
    if (!p || !Number.isInteger(graine) || graine < 0 || graine >= MAX_GRAINE) return null;
    const e = { plan: p, graine, groupeDe: [], groupes: new Map(), joints: 0, fini: false };
    for (let i = 0; i < p.n; i += 1) {
      e.groupeDe.push(i);
      e.groupes.set(i, { pieces: [i], dx: 0, dy: 0, fixe: false });
    }
    ranger(e, graine);
    return e;
  }

  // Boîte d'un groupe (places finales, sans décalage).
  function boite(p, pieces) {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const i of pieces) {
      const h = place(p, i);
      x0 = Math.min(x0, h.x); y0 = Math.min(y0, h.y);
      x1 = Math.max(x1, h.x + p.cw); y1 = Math.max(y1, h.y + p.ch);
    }
    return { x0, y0, x1, y1 };
  }
  // Le groupe reste entier sur la table.
  function recadrer(p, g) {
    const b = boite(p, g.pieces);
    const t = p.table;
    g.dx = arrondi(borne(g.dx, t.x - b.x0, t.x + t.w - b.x1));
    g.dy = arrondi(borne(g.dy, t.y - b.y0, t.y + t.h - b.y1));
  }

  function deplacer(e, id, dx, dy) {
    const g = e.groupes.get(id);
    if (!g || g.fixe || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    g.dx = dx; g.dy = dy;
    recadrer(e.plan, g);
    return true;
  }

  function fixer(e, id, g) {
    g.dx = 0; g.dy = 0; g.fixe = true;
    e.joints += 1;
    if (e.joints >= e.plan.n) e.fini = true;
  }
  // `b` rejoint `a`, qui donne sa position.
  function fusionner(e, idA, idB) {
    const a = e.groupes.get(idA);
    const b = e.groupes.get(idB);
    for (const i of b.pieces) { a.pieces.push(i); e.groupeDe[i] = idA; }
    e.groupes.delete(idB);
    e.joints += 1;
  }

  // Dépose un groupe : il se fixe au cadre, ou s'assemble avec ses voisins proches (`pris` : groupes tenus, intouchables).
  // Rend { id, absorbes: [ids], dx, dy, fixe, joints: nombre d'assemblages faits par ce dépôt }, ou null.
  function deposer(e, id, dx, dy, pris = null) {
    if (!deplacer(e, id, dx, dy)) return null;
    const p = e.plan;
    const g = e.groupes.get(id);
    const avant = e.joints;
    const absorbes = [];
    const proche = (a, b) => Math.hypot(a.dx - b.dx, a.dy - b.dy) <= p.tol;
    if (proche(g, { dx: 0, dy: 0 })) fixer(e, id, g);
    else {
      for (let encore = true; encore;) {
        encore = false;
        for (const i of g.pieces) {
          const autre = voisins(p, i).map((v) => e.groupeDe[v]).find((o) => o !== id && !(pris && pris.has(o)) && !e.groupes.get(o).fixe && proche(g, e.groupes.get(o)));
          if (autre === undefined) continue;
          const o = e.groupes.get(autre);
          g.dx = o.dx; g.dy = o.dy; // c'est la pièce posée qui s'aligne sur celle déjà là
          fusionner(e, id, autre);
          absorbes.push(autre);
          encore = true;
          break;
        }
      }
      recadrer(p, g);
      if (g.pieces.length === p.n || proche(g, { dx: 0, dy: 0 })) fixer(e, id, g); // puzzle complet hors du cadre : il s'y place
    }
    return { id, absorbes, dx: g.dx, dy: g.dy, fixe: g.fixe, joints: e.joints - avant };
  }

  // Rejoue chez un client le résultat d'un dépôt décidé par le serveur. Faux si l'état local ne correspond pas.
  function appliquer(e, r) {
    const g = r && e.groupes.get(r.id);
    if (!g || g.fixe || !Array.isArray(r.absorbes) || r.absorbes.some((a) => a === r.id || !e.groupes.has(a) || e.groupes.get(a).fixe)) return false;
    r.absorbes.forEach((a) => { if (e.groupes.has(a)) fusionner(e, r.id, a); });
    g.dx = r.dx; g.dy = r.dy;
    if (r.fixe) fixer(e, r.id, g);
    return true;
  }

  // Forme courte (sauvegarde locale, envoi par le serveur) : [[id, dx, dy, fixe ? 1 : 0, pieces], ...]
  const exporter = (e) => ({
    image: e.plan.image, taille: e.plan.taille, graine: e.graine,
    groupes: [...e.groupes].map(([id, g]) => [id, g.dx, g.dy, g.fixe ? 1 : 0, g.pieces.slice()]),
  });
  // Relit une forme courte ; null si quoi que ce soit cloche (chaque pièce doit apparaître une seule fois).
  function restaurer(o) {
    if (!o || typeof o !== 'object' || !Array.isArray(o.groupes)) return null;
    const p = plan(o.image, o.taille);
    if (!p || !Number.isInteger(o.graine) || o.graine < 0 || o.graine >= MAX_GRAINE) return null;
    const e = { plan: p, graine: o.graine, groupeDe: Array(p.n).fill(-1), groupes: new Map(), joints: 0, fini: false };
    for (const brut of o.groupes) {
      if (!Array.isArray(brut)) return null;
      const [id, dx, dy, fixe, pieces] = brut;
      if (!Array.isArray(pieces) || !pieces.length || !pieces.includes(id) || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
      for (const i of pieces) {
        if (!Number.isInteger(i) || i < 0 || i >= p.n || e.groupeDe[i] !== -1) return null;
        e.groupeDe[i] = id;
      }
      const g = { pieces: pieces.slice(), dx, dy, fixe: fixe === 1 };
      if (g.fixe) { g.dx = 0; g.dy = 0; } else recadrer(p, g);
      e.groupes.set(id, g);
      e.joints += pieces.length - 1 + (g.fixe ? 1 : 0);
    }
    if (e.groupeDe.includes(-1)) return null;
    e.fini = e.joints >= p.n;
    return e;
  }

  // Contours : 2 tableaux de tenons, un par bord intérieur (vertical : entre c et c+1 ; horizontal : entre r et r+1).
  // Un tenon = { sens: 1 ou -1, c: centre (part du côté), t: taille, d: léger décalage } ; déterministe par graine.
  function tenons(p, graine) {
    const rnd = hasard(graine ^ 0x5bd1e995);
    const un = () => ({ sens: rnd() < 0.5 ? 1 : -1, c: 0.5 + (rnd() - 0.5) * 0.14, t: 0.2 + rnd() * 0.045, d: (rnd() - 0.5) * 0.05 });
    return {
      v: Array.from({ length: p.rows * (p.cols - 1) }, un), // index r * (cols - 1) + c
      h: Array.from({ length: (p.rows - 1) * p.cols }, un), // index r * cols + c
    };
  }

  return {
    IMAGES, TAILLES, MAX_GRAINE, TOLERANCE,
    image, taille, grille, plan, hasard, place, bord, voisins, boite,
    nouvelle, ranger, deplacer, deposer, appliquer, exporter, restaurer, tenons,
  };
})();
if (typeof module !== 'undefined') module.exports = granPuzzle;
