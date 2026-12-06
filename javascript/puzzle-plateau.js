// Puzzle : plateau de jeu (globale granPuzzlePlateau). Un canvas, des pièces pré-dessinées, zoom et déplacement, souris, doigts et clavier.
// Jusqu'à 5000 pièces : découpe par tranches dans de grandes planches, et un calque de fond redessiné seulement s'il change.
// Ne connaît ni le réseau ni la sauvegarde : il prévient par onPrise / onBouge / onDepot, et puzzle.js décide.
// Chargé par la route, après puzzle-logique.js.
const granPuzzlePlateau = (() => {
  const G = granPuzzle;
  const BORD_AUTO = 40; // px : près du bord de l'écran, la vue suit la pièce tenue
  const PLANCHE = 2048; // px, côté d'une planche de pièces
  const pointeurFin = () => matchMedia('(pointer: fine)').matches;
  // Mains des autres joueurs : 8 positions par seconde, affichées avec RETARD de décalage et interpolées entre deux.
  const RETARD = 150; // ms, un peu plus que l'intervalle d'envoi (125 ms) pour absorber les irrégularités du réseau
  const REPRISE = 125; // ms : après un arrêt, le mouvement repart d'où il s'était arrêté au lieu de sauter
  const MAX_TRACE = 16;

  /* ---------- Trajectoires ---------- */
  // Trace = [{ t, x, y }] par ordre d'arrivée.
  function noter(trace, x, y) {
    const t = performance.now();
    const der = trace[trace.length - 1];
    if (der && t - der.t > REPRISE * 2) trace.push({ t: t - REPRISE, x: der.x, y: der.y });
    trace.push({ t, x, y });
    if (trace.length > MAX_TRACE) trace.splice(0, trace.length - MAX_TRACE);
  }
  // Position au temps `rt` (le passé déjà affiché est oublié). `fini` : plus rien ne bougera sans nouveau message.
  function lireTrace(trace, rt) {
    while (trace.length > 1 && trace[1].t <= rt) trace.shift();
    const [a, b] = trace;
    if (!b || rt <= a.t) return { x: a.x, y: a.y, fini: !b };
    const f = (rt - a.t) / (b.t - a.t);
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, fini: false };
  }

  /* ---------- Découpe ---------- */
  // Points d'un bord intérieur, de (x0, y0) à (x1, y1) : [départ, puis c1, c2, arrivée pour chaque courbe]. Partagés par les deux voisines.
  function courbe(x0, y0, x1, y1, t, cote) {
    const L = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / L; const uy = (y1 - y0) / L;
    const pt = (u, v) => [x0 + ux * u * L - uy * v * t.sens * cote, y0 + uy * u * L + ux * v * t.sens * cote];
    const { c, t: h, d } = t;
    const n = 0.085;
    return [
      pt(0, 0),
      pt(c * 0.55, d), pt(c - n + 0.05, -0.035), pt(c - n, h * 0.3),
      pt(c - n - 0.075, h * 0.6), pt(c - 0.115, h), pt(c, h),
      pt(c + 0.115, h), pt(c + n + 0.075, h * 0.6), pt(c + n, h * 0.3),
      pt(c + n - 0.05, -0.035), pt(1 - (1 - c) * 0.55, d), pt(1, 0),
    ];
  }
  // Contour fermé de la pièce i, dans le repère de la pièce (origine = son coin haut gauche).
  function contour(p, tn, i) {
    const c = i % p.cols; const r = Math.floor(i / p.cols);
    const { cw, ch } = p;
    const cote = Math.min(cw, ch);
    const droit = (a, b) => [a, b];
    const haut = r > 0 ? courbe(0, 0, cw, 0, tn.h[(r - 1) * p.cols + c], cote) : droit([0, 0], [cw, 0]);
    const bas = r < p.rows - 1 ? courbe(0, ch, cw, ch, tn.h[r * p.cols + c], cote) : droit([0, ch], [cw, ch]);
    const gauche = c > 0 ? courbe(0, 0, 0, ch, tn.v[r * (p.cols - 1) + c - 1], cote) : droit([0, 0], [0, ch]);
    const droite = c < p.cols - 1 ? courbe(cw, 0, cw, ch, tn.v[r * (p.cols - 1) + c], cote) : droit([cw, 0], [cw, ch]);
    const chemin = new Path2D();
    chemin.moveTo(0, 0);
    for (const pts of [haut, droite, bas.slice().reverse(), gauche.slice().reverse()]) {
      if (pts.length === 2) chemin.lineTo(pts[1][0], pts[1][1]);
      else for (let k = 1; k < pts.length; k += 3) chemin.bezierCurveTo(...pts[k], ...pts[k + 1], ...pts[k + 2]);
    }
    chemin.closePath();
    return chemin;
  }

  // Dessine toutes les pièces dans des planches, par tranches de 12 ms pour ne pas figer la page.
  // Rend { chemins, planches, cases, marge, k }, ou null si continuer() devient faux.
  async function decouper({ etat, image, onProgres = () => {}, continuer = () => true }) {
    const p = etat.plan;
    const tn = G.tenons(p, etat.graine);
    const cote = Math.min(p.cw, p.ch);
    const marge = cote * 0.28;
    // Pixels par unité : assez fin pour les petites pièces, sans dépasser un budget de mémoire (4 octets par pixel).
    const budget = pointeurFin() ? 8e6 : 6e6;
    const kMax = Math.sqrt(budget / (p.n * (p.cw + 2 * marge) * (p.ch + 2 * marge)));
    const k = Math.min(kMax, Math.max(Math.min(2, (window.devicePixelRatio || 1) * 1.3), 60 / cote));
    const l = Math.ceil((p.cw + 2 * marge) * k);
    const h = Math.ceil((p.ch + 2 * marge) * k);
    const parLigne = Math.max(1, Math.floor(PLANCHE / (l + 2)));
    const parPlanche = parLigne * Math.max(1, Math.floor(PLANCHE / (h + 2)));
    const chemins = []; const cases = []; const planches = [];
    const trait = Math.min(1, cote / 45); // traits et relief suivent la taille des pièces
    let c = null;
    let pause = performance.now();
    for (let i = 0; i < p.n; i += 1) {
      const rang = i % parPlanche;
      if (rang === 0) {
        const reste = Math.min(parPlanche, p.n - i);
        const feuille = document.createElement('canvas');
        feuille.width = Math.min(reste, parLigne) * (l + 2);
        feuille.height = Math.ceil(reste / parLigne) * (h + 2);
        planches.push(feuille);
        c = feuille.getContext('2d');
        if (!c) planches.forEach((f) => { f.width = 0; }); // rend la mémoire avant d'abandonner
        if (!c) throw new Error('plus de mémoire pour découper le puzzle');
        c.imageSmoothingQuality = 'high';
      }
      const x = (rang % parLigne) * (l + 2) + 1;
      const y = Math.floor(rang / parLigne) * (h + 2) + 1;
      const chemin = contour(p, tn, i);
      const pos = G.place(p, i);
      c.setTransform(k, 0, 0, k, x + marge * k, y + marge * k);
      c.save();
      c.clip(chemin);
      // Seule la zone utile de l'image : sinon chaque pièce redessine l'image entière.
      const zx = Math.max(0, pos.x - marge); const zy = Math.max(0, pos.y - marge);
      const zl = Math.min(p.W, pos.x + p.cw + marge) - zx; const zh = Math.min(p.H, pos.y + p.ch + marge) - zy;
      const e = image.naturalWidth / p.W; const f = image.naturalHeight / p.H;
      c.drawImage(image, zx * e, zy * f, zl * e, zh * f, zx - pos.x, zy - pos.y, zl, zh);
      // Relief : arête claire en haut à gauche, sombre en bas à droite (le trait est coupé par le contour).
      c.lineWidth = Math.max(1.6, marge * 0.14) * trait;
      c.translate(0.8 * trait, 0.8 * trait); c.strokeStyle = 'rgba(255,255,255,.35)'; c.stroke(chemin);
      c.translate(-1.6 * trait, -1.6 * trait); c.strokeStyle = 'rgba(0,0,0,.35)'; c.stroke(chemin);
      c.restore();
      c.lineWidth = 0.9 * trait;
      c.strokeStyle = 'rgba(0,0,0,.55)';
      c.stroke(chemin);
      chemins.push(chemin);
      cases.push(x, y);
      if (performance.now() - pause > 12) {
        onProgres(Math.floor((100 * i) / p.n));
        await new Promise((ok) => { setTimeout(ok, 0); });
        if (!continuer()) { planches.forEach((f) => { f.width = 0; }); return null; }
        pause = performance.now();
      }
    }
    return { chemins, cases, planches, parPlanche, marge, l: l / k, h: h / k, pl: l, ph: h };
  }

  function creer({ conteneur, etat, image, decoupe, libelle, nomDe = () => '', couleurDe = () => '#F2B630', tenuPar = () => null, tenusIds = () => [], peutJouer = () => true, onPrise = () => {}, onBouge = () => {}, onDepot = () => {}, onAnnonce = () => {}, onCurseur = () => {} }) {
    const canvas = granUI.el('canvas', { class: 'pz-canvas', tabindex: 0, role: 'application', 'aria-label': libelle, 'aria-describedby': 'pz-clavier' });
    conteneur.append(canvas);
    const ctx = canvas.getContext('2d');
    let e = etat;
    const p = e.plan;
    const { chemins, cases, planches, parPlanche, marge } = decoupe;
    const couche = document.createElement('canvas'); // tout sauf les pièces tenues
    const fondCtx = couche.getContext('2d');
    let coucheBonne = false;
    let ordre = []; // ids de groupes, du fond vers le dessus
    let vue = { s: 1, x: 0, y: 0 }; // écran = monde * s + (x, y), en px CSS
    let largeur = 0; let hauteur = 0; let dpr = 1;
    let fantome = false;
    let bords = false;
    let prise = null; // { id, pointeur, clavier, mx, my, dx0, dy0 }
    let choix = null; // pièce choisie au clavier
    let fete = 0; // début du fondu final
    let image0 = 0; // requestAnimationFrame en cours
    let detruit = false;
    const pointeurs = new Map(); // id -> { x, y }
    let pincement = null;
    let fond = null; // pointeur qui déplace la vue
    const curseurs = new Map(); // pid -> trace de la main d'un autre joueur
    const glisses = new Map(); // id de groupe tenu par un autre -> trace de son décalage

    /* ----- Ordre de dessin ----- */
    // Fixés au fond, gros groupes ensuite, pièces seules dessus ; l'ordre connu est gardé.
    function reordonner() {
      const rang = new Map(ordre.map((id, i) => [id, i]));
      const poids = (id) => { const g = e.groupes.get(id); return g.fixe ? -1e6 : 0; };
      ordre = [...e.groupes.keys()].sort((a, b) => poids(a) - poids(b) || (rang.has(a) ? rang.get(a) : -1) - (rang.has(b) ? rang.get(b) : -1) || e.groupes.get(b).pieces.length - e.groupes.get(a).pieces.length);
    }
    const devant = (id) => { ordre = ordre.filter((o) => o !== id && e.groupes.has(o)); ordre.push(id); };
    const cache = (g) => bords && !g.fixe && !g.pieces.some((i) => G.bord(p, i));

    /* ----- Vue ----- */
    const minS = () => Math.min(largeur / p.table.w, hauteur / p.table.h) * 0.92;
    const maxS = () => Math.max(minS() * 2, Math.min(5, (Math.min(largeur, hauteur) * 0.55) / Math.min(p.cw, p.ch)));
    function brider() {
      vue.s = Math.min(maxS(), Math.max(minS(), vue.s));
      const t = p.table;
      const axe = (taille, t0, tl, v) => {
        const w = tl * vue.s;
        const jeu = Math.min(taille * 0.25, 120);
        if (w <= taille) return (taille - w) / 2 - t0 * vue.s; // tout tient : centré
        return Math.min(jeu - t0 * vue.s, Math.max(taille - jeu - (t0 + tl) * vue.s, v));
      };
      vue.x = axe(largeur, t.x, t.w, vue.x);
      vue.y = axe(hauteur, t.y, t.h, vue.y);
    }
    function cadrer() {
      vue.s = minS();
      brider();
      peindre();
      resignaler();
    }
    function zoomer(f, x = largeur / 2, y = hauteur / 2) {
      const avant = vue.s;
      vue.s = Math.min(maxS(), Math.max(minS(), vue.s * f));
      const r = vue.s / avant;
      vue.x = x - (x - vue.x) * r;
      vue.y = y - (y - vue.y) * r;
      brider();
      peindre();
      resignaler();
    }
    const monde = (x, y) => ({ x: (x - vue.x) / vue.s, y: (y - vue.y) / vue.s });
    function mesurer() {
      const r = conteneur.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const premier = !largeur;
      const centre = monde(largeur / 2, hauteur / 2);
      const etaitCadre = premier || vue.s <= minS() * 1.02;
      largeur = r.width; hauteur = r.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(largeur * dpr);
      canvas.height = Math.round(hauteur * dpr);
      couche.width = canvas.width; couche.height = canvas.height;
      if (etaitCadre) { cadrer(); return; }
      vue.x = largeur / 2 - centre.x * vue.s;
      vue.y = hauteur / 2 - centre.y * vue.s;
      brider();
      peindre();
    }

    /* ----- Dessin ----- */
    function peindre() { coucheBonne = false; peindreTenues(); }
    // Seules des pièces tenues ont bougé : le calque de fond reste valable.
    function peindreTenues() { if (!image0 && !detruit) image0 = requestAnimationFrame(dessiner); }
    // Partie visible du monde, pour ne pas dessiner le reste.
    function visible() {
      const a = monde(0, 0); const b = monde(largeur, hauteur);
      return { x0: a.x - p.cw - marge, y0: a.y - p.ch - marge, x1: b.x + marge, y1: b.y + marge };
    }
    function dessinerGroupe(c, g, v) {
      for (const i of g.pieces) {
        const x = (i % p.cols) * p.cw + g.dx; const y = Math.floor(i / p.cols) * p.ch + g.dy;
        if (x < v.x0 || x > v.x1 || y < v.y0 || y > v.y1) continue;
        c.drawImage(planches[Math.floor(i / parPlanche)], cases[2 * i], cases[2 * i + 1], decoupe.pl, decoupe.ph, x - marge, y - marge, decoupe.l, decoupe.h);
      }
    }
    // Groupes tenus, du fond vers le dessus (ids connus de puzzle.js, plus le nôtre).
    function tenuesIds() {
      const ids = tenusIds().filter((id) => !prise || id !== prise.id);
      if (prise) ids.push(prise.id);
      return ids;
    }
    function cerner(g, couleur, epais, v) {
      ctx.strokeStyle = couleur;
      ctx.lineWidth = epais / vue.s;
      for (const i of g.pieces) {
        const h = G.place(p, i);
        if (h.x + g.dx < v.x0 || h.x + g.dx > v.x1 || h.y + g.dy < v.y0 || h.y + g.dy > v.y1) continue;
        ctx.save();
        ctx.translate(h.x + g.dx, h.y + g.dy);
        ctx.stroke(chemins[i]);
        ctx.restore();
      }
    }
    const tenue = (id) => (prise && prise.id === id) || !!tenuPar(id);
    function dessinerCouche(v) {
      const c = fondCtx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, couche.width, couche.height);
      c.setTransform(dpr * vue.s, 0, 0, dpr * vue.s, dpr * vue.x, dpr * vue.y);
      c.imageSmoothingQuality = p.n > 1500 ? 'medium' : 'high';
      const t = p.table;
      c.fillStyle = 'rgba(255,255,255,.045)';
      c.fillRect(t.x, t.y, t.w, t.h);
      c.fillStyle = 'rgba(0,0,0,.34)';
      c.fillRect(0, 0, p.W, p.H);
      if (fantome) { c.globalAlpha = 0.28; c.drawImage(image, 0, 0, p.W, p.H); c.globalAlpha = 1; }
      c.strokeStyle = 'rgba(239,232,204,.75)';
      c.lineWidth = 2 / vue.s;
      c.strokeRect(-1 / vue.s, -1 / vue.s, p.W + 2 / vue.s, p.H + 2 / vue.s);
      for (const id of ordre) {
        const g = e.groupes.get(id);
        if (g && !cache(g) && !tenue(id)) dessinerGroupe(c, g, v);
      }
      coucheBonne = true;
    }
    function dessiner() {
      image0 = 0;
      if (detruit || !largeur) return;
      const v = visible();
      if (!coucheBonne) dessinerCouche(v);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(couche, 0, 0);
      ctx.setTransform(dpr * vue.s, 0, 0, dpr * vue.s, dpr * vue.x, dpr * vue.y);
      ctx.imageSmoothingQuality = 'high';
      if (choix !== null && !prise) { const g = e.groupes.get(e.groupeDe[choix]); if (g && !g.fixe) cerner(g, '#F2B630', 3, v); }
      const rt = performance.now() - RETARD;
      let anime = false;
      for (const id of tenuesIds()) {
        const vrai = e.groupes.get(id);
        if (!vrai || cache(vrai)) continue;
        const pid = tenuPar(id);
        const mien = prise && prise.id === id;
        let g = vrai;
        const trace = !mien && pid && glisses.get(id);
        const der = trace && trace[trace.length - 1];
        // La trace ne vaut que si elle mène à la position connue (sinon un dépôt ou un état l'a remplacée).
        if (der && der.x === vrai.dx && der.y === vrai.dy) {
          const q = lireTrace(trace, rt);
          if (!q.fini) { anime = true; g = Object.assign(Object.create(vrai), { dx: q.x, dy: q.y }); }
        } else if (trace) glisses.delete(id);
        ctx.save();
        if (g.pieces.length <= 40) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * dpr; ctx.shadowOffsetY = 7 * dpr; }
        dessinerGroupe(ctx, g, v);
        ctx.restore();
        if (!mien && pid) {
          cerner(g, couleurDe(pid), 3, v);
          etiquette(g, nomDe(pid), couleurDe(pid));
        } else if (prise && prise.clavier) cerner(g, '#F2B630', 3, v);
      }
      for (const [pid, trace] of curseurs) {
        const q = lireTrace(trace, rt);
        if (!q.fini) anime = true;
        const tient = tenusIds().some((id) => tenuPar(id) === pid); // son nom est déjà sur la pièce
        mainDe(q.x, q.y, couleurDe(pid), tient ? '' : nomDe(pid), v);
      }
      if (anime) peindreTenues();
      if (fete) {
        const a = granUI.reducedMotion() ? 1 : Math.min(1, (performance.now() - fete) / 1400);
        ctx.globalAlpha = a;
        ctx.drawImage(image, 0, 0, p.W, p.H);
        ctx.globalAlpha = 1;
        if (a < 1) peindreTenues();
      }
    }
    // Flèche de souris à la taille de l'écran, quel que soit le zoom, et pseudo à côté.
    function mainDe(x, y, couleur, nom, v) {
      if (x < v.x0 || x > v.x1 + p.cw || y < v.y0 || y > v.y1 + p.ch) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1 / vue.s, 1 / vue.s);
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(0, 17); ctx.lineTo(4.5, 13); ctx.lineTo(7.5, 19.5); ctx.lineTo(10.5, 18.2); ctx.lineTo(7.6, 11.8); ctx.lineTo(13, 11.6);
      ctx.closePath();
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 4 * dpr; ctx.shadowOffsetY = 1.5 * dpr;
      ctx.fillStyle = couleur;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#1B1D16';
      ctx.stroke();
      if (nom) {
        ctx.font = '600 12px "Bricolage Grotesque", sans-serif';
        const w = ctx.measureText(nom).width + 10;
        ctx.fillStyle = couleur;
        ctx.fillRect(12, 18, w, 18);
        ctx.fillStyle = '#1B1D16';
        ctx.textBaseline = 'middle';
        ctx.fillText(nom, 17, 27.5);
      }
      ctx.restore();
    }
    function etiquette(g, nom, couleur) {
      const b = G.boite(p, g);
      ctx.save();
      ctx.translate((b.x0 + b.x1) / 2 + g.dx, b.y0 + g.dy - marge);
      ctx.scale(1 / vue.s, 1 / vue.s);
      ctx.font = '600 13px "Bricolage Grotesque", sans-serif';
      const w = ctx.measureText(nom).width + 12;
      ctx.fillStyle = couleur;
      ctx.fillRect(-w / 2, -22, w, 20);
      ctx.fillStyle = '#1B1D16';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(nom, 0, -12);
      ctx.restore();
    }

    /* ----- Prise et dépôt ----- */
    function viser(x, y, doigt) {
      const m = monde(x, y);
      const l = { x: p.cw, y: p.ch };
      let repli = null;
      for (let k = ordre.length - 1; k >= 0; k -= 1) {
        const g = e.groupes.get(ordre[k]);
        if (!g || g.fixe || cache(g)) continue;
        for (const i of g.pieces) {
          const px = m.x - (i % p.cols) * p.cw - g.dx; const py = m.y - Math.floor(i / p.cols) * p.ch - g.dy;
          if (px < -marge || py < -marge || px > l.x + marge || py > l.y + marge) continue;
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          const dedans = ctx.isPointInPath(chemins[i], px, py);
          ctx.restore();
          if (dedans) return i;
          const ecart = Math.hypot(px - l.x / 2, py - l.y / 2) * vue.s;
          if (doigt && ecart < 24 && (!repli || ecart < repli.ecart)) repli = { i, ecart };
        }
      }
      return repli ? repli.i : null;
    }
    function prendre(piece, infos) {
      const id = e.groupeDe[piece];
      const g = e.groupes.get(id);
      if (!g || g.fixe || prise || !peutJouer(id)) return false;
      prise = { id, piece, dx0: g.dx, dy0: g.dy, ...infos };
      devant(id);
      onPrise(id, piece);
      peindre();
      return true;
    }
    function bouger(dx, dy) {
      if (!G.deplacer(e, prise.id, dx, dy)) return;
      const g = e.groupes.get(prise.id);
      onBouge(prise.id, g.dx, g.dy);
      peindreTenues();
    }
    function poser() {
      if (!prise) return;
      const { id } = prise;
      const g = e.groupes.get(id);
      prise = null;
      if (g) onDepot(id, g.dx, g.dy);
      peindre();
    }
    // Abandon du geste (prise refusée, pièce emboîtée par quelqu'un d'autre). `remettre` : revient au point de départ.
    function annuler(remettre) {
      if (!prise) return;
      const g = e.groupes.get(prise.id);
      if (remettre && g && !g.fixe) { g.dx = prise.dx0; g.dy = prise.dy0; }
      prise = null;
      peindre();
    }

    /* ----- Souris et doigts ----- */
    const local = (ev) => { const r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
    let survol = null; // dernier point du pointeur principal, en px : la main se déplace aussi quand la vue bouge
    const signaler = (pt) => { survol = pt; onCurseur(monde(pt.x, pt.y)); };
    function partir() { if (survol) { survol = null; onCurseur(null); } }
    function resignaler() { if (survol) signaler(survol); } // la vue a bougé sous la souris immobile
    function suivre(pt) {
      const m = monde(pt.x, pt.y);
      bouger(prise.dx0 + m.x - prise.mx, prise.dy0 + m.y - prise.my);
    }
    let autoId = 0;
    function autoDefiler() {
      autoId = 0;
      if (!prise || prise.clavier) return;
      const pt = pointeurs.get(prise.pointeur);
      if (!pt) return;
      const pousse = (v, max) => (v < BORD_AUTO ? BORD_AUTO - v : v > max - BORD_AUTO ? max - BORD_AUTO - v : 0);
      const ox = pousse(pt.x, largeur); const oy = pousse(pt.y, hauteur);
      if (!ox && !oy) return;
      const x = vue.x; const y = vue.y;
      vue.x += Math.max(-28, Math.min(28, ox * 0.7)); vue.y += Math.max(-28, Math.min(28, oy * 0.7));
      brider();
      if (vue.x === x && vue.y === y) return;
      peindre();
      suivre(pt);
      signaler(pt);
      autoId = requestAnimationFrame(autoDefiler);
    }
    function surAppui(ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0 && ev.button !== 1) return;
      if (prise && prise.clavier) poser();
      canvas.focus({ preventScroll: true });
      choix = null;
      const pt = local(ev);
      pointeurs.set(ev.pointerId, pt);
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* pointeur déjà relâché */ }
      ev.preventDefault();
      if (pointeurs.size === 2) { // deux doigts : zoom
        poser();
        const [a, b] = [...pointeurs.values()];
        pincement = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return;
      }
      if (pointeurs.size > 2) return;
      const piece = ev.button === 1 ? null : viser(pt.x, pt.y, ev.pointerType !== 'mouse');
      if (piece !== null) {
        const m = monde(pt.x, pt.y);
        prendre(piece, { pointeur: ev.pointerId, mx: m.x, my: m.y });
      }
      fond = piece === null ? ev.pointerId : null; // un geste annulé ne se change pas en défilement
      curseur(piece);
    }
    function surMouvement(ev) {
      const pt = local(ev);
      if (ev.isPrimary && !pincement) signaler(pt);
      const avant = pointeurs.get(ev.pointerId);
      if (!avant) { curseur(viser(pt.x, pt.y, false)); return; }
      pointeurs.set(ev.pointerId, pt);
      if (pincement && pointeurs.size >= 2) {
        const [a, b] = [...pointeurs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const x = (a.x + b.x) / 2; const y = (a.y + b.y) / 2;
        vue.x += x - pincement.x; vue.y += y - pincement.y;
        const f = d / pincement.d;
        pincement = { d, x, y };
        zoomer(f, x, y);
        return;
      }
      if (prise && prise.pointeur === ev.pointerId) {
        suivre(pt);
        if (!autoId) autoId = requestAnimationFrame(autoDefiler);
        return;
      }
      if (pointeurs.size === 1 && !prise && fond === ev.pointerId) {
        vue.x += pt.x - avant.x; vue.y += pt.y - avant.y;
        brider();
        peindre();
        signaler(pt); // la main reste sous le doigt : sa place sur la table a changé avec la vue
      }
    }
    function surRelache(ev) {
      if (ev.pointerType === 'touch' && ev.isPrimary) partir(); // un doigt levé ne montre plus rien
      if (!pointeurs.delete(ev.pointerId)) return;
      if (pointeurs.size < 2) pincement = null;
      if (prise && prise.pointeur === ev.pointerId) poser();
      curseur(null);
    }
    function curseur(piece) { canvas.style.cursor = prise ? 'grabbing' : piece !== null ? 'grab' : pointeurs.size ? 'move' : 'default'; }
    function surMolette(ev) {
      ev.preventDefault();
      const pt = local(ev);
      const pas = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
      survol = pt;
      zoomer(Math.exp(-Math.max(-120, Math.min(120, pas)) * 0.0022), pt.x, pt.y);
      if (prise && !prise.clavier) { const q = pointeurs.get(prise.pointeur); if (q) suivre(q); }
    }

    /* ----- Clavier ----- */
    function decrire(g) {
      const n = g.pieces.length;
      return `${n > 1 ? `Groupe de ${n} pièces` : `Pièce ${G.bord(p, g.pieces[0]) ? 'de bord' : 'du milieu'}`}.`;
    }
    function montrer(g) { // la pièce choisie reste visible
      const b = G.boite(p, g);
      const x = ((b.x0 + b.x1) / 2 + g.dx) * vue.s + vue.x; const y = ((b.y0 + b.y1) / 2 + g.dy) * vue.s + vue.y;
      if (x < 40 || x > largeur - 40) vue.x += largeur / 2 - x;
      if (y < 40 || y > hauteur - 40) vue.y += hauteur / 2 - y;
      brider();
    }
    function choisir(sens) {
      if (prise) poser();
      const libres = ordre.filter((id) => { const g = e.groupes.get(id); return g && !g.fixe && !cache(g) && peutJouer(id); }).sort((a, b) => a - b);
      if (!libres.length) { choix = null; onAnnonce('Aucune pièce libre.'); return; }
      const k = choix === null ? -1 : libres.indexOf(e.groupeDe[choix]);
      const suivant = k === -1 ? (sens > 0 ? 0 : libres.length - 1) : (k + sens + libres.length) % libres.length;
      choix = libres[suivant];
      const g = e.groupes.get(choix);
      devant(choix);
      montrer(g);
      onAnnonce(`${decrire(g)} ${suivant + 1} sur ${libres.length}.`);
      peindre();
    }
    function surTouche(ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const fleches = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const k = ev.key;
      if (fleches[k]) {
        const [x, y] = fleches[k];
        if (prise && !prise.clavier) { ev.preventDefault(); return; }
        if (!prise && choix !== null && !prendre(choix, { clavier: true })) choix = null;
        if (prise) {
          const g = e.groupes.get(prise.id);
          const pas = Math.min(p.cw, p.ch) * (ev.shiftKey ? 0.1 : 0.5);
          bouger(g.dx + x * pas, g.dy + y * pas);
          montrer(g);
        } else { vue.x -= x * 60; vue.y -= y * 60; brider(); }
        peindre();
      } else if (k === 'n' || k === 'N' || k === 'PageDown') choisir(1);
      else if (k === 'p' || k === 'P' || k === 'PageUp') choisir(-1);
      else if (k === 'Enter' || k === ' ') { if (prise && prise.clavier) { choix = prise.piece; poser(); } else if (choix === null) choisir(1); else prendre(choix, { clavier: true }); }
      else if (k === 'Escape' && (prise || choix !== null)) { if (prise && prise.clavier) poser(); choix = null; peindre(); ev.stopPropagation(); }
      else if (k === '+' || k === '=') zoomer(1.25);
      else if (k === '-') zoomer(0.8);
      else if (k === '0') cadrer();
      else return;
      ev.preventDefault();
    }
    const surBlur = () => { if (prise && prise.clavier) poser(); };
    function lacherTout() { pointeurs.clear(); pincement = null; poser(); }
    const surVisibilite = () => { if (document.hidden) { lacherTout(); partir(); } };
    // Souris sortie du plateau (pendant un glisser, la capture garde le pointeur jusqu'au relâché).
    const surSortie = (ev) => { if (ev.isPrimary && !pointeurs.has(ev.pointerId)) partir(); };

    canvas.addEventListener('pointerdown', surAppui);
    canvas.addEventListener('pointermove', surMouvement);
    canvas.addEventListener('pointerup', surRelache);
    canvas.addEventListener('pointercancel', surRelache);
    canvas.addEventListener('lostpointercapture', surRelache);
    canvas.addEventListener('pointerleave', surSortie);
    canvas.addEventListener('wheel', surMolette, { passive: false });
    canvas.addEventListener('keydown', surTouche);
    canvas.addEventListener('blur', surBlur);
    canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
    document.addEventListener('visibilitychange', surVisibilite);
    const observateur = new ResizeObserver(mesurer);
    observateur.observe(conteneur);

    reordonner();
    mesurer();

    return {
      canvas, peindre, peindreTenues, cadrer, zoomer, annuler, lacherTout,
      prise: () => prise,
      // Main d'un autre joueur, en coordonnées du monde ; x null : elle a quitté le plateau.
      curseur(pid, x, y) {
        if (x === null || x === undefined) { if (curseurs.delete(pid)) peindreTenues(); return; }
        if (!curseurs.has(pid)) curseurs.set(pid, []);
        noter(curseurs.get(pid), x, y);
        peindreTenues();
      },
      garderCurseurs(pids) { for (const pid of curseurs.keys()) if (!pids.has(pid)) curseurs.delete(pid); peindreTenues(); },
      oublierCurseurs() { curseurs.clear(); glisses.clear(); peindreTenues(); },
      // Groupe tenu par un autre, passé de (x0, y0) à (dx, dy) (déjà écrit dans l'état) : affiché en douceur.
      glisser(id, x0, y0, dx, dy) {
        for (const k of glisses.keys()) if (k !== id && !tenuPar(k)) glisses.delete(k); // groupes lâchés depuis
        const trace = glisses.get(id);
        const der = trace && trace[trace.length - 1];
        // Trace d'un geste précédent (groupe lâché puis déplacé par un autre) : on repart de la position connue.
        if (!der || der.x !== x0 || der.y !== y0) glisses.set(id, [{ t: performance.now() - REPRISE, x: x0, y: y0 }]);
        noter(glisses.get(id), dx, dy);
        peindreTenues();
      },
      devant(id) { devant(id); peindre(); },
      majGroupes() { reordonner(); if (choix !== null && e.groupes.get(e.groupeDe[choix]).fixe) choix = null; peindre(); },
      setFantome(v) { fantome = v; peindre(); },
      setBords(v) { bords = v; choix = null; peindre(); },
      setEtat(nouveau) { // même puzzle (synchronisation) : la vue et la découpe restent
        e = nouveau;
        reordonner();
        if (choix !== null && e.groupes.get(e.groupeDe[choix]).fixe) choix = null;
        peindre();
      },
      feter() { if (!fete) {
        fete = performance.now(); bords = false;
        vue.s = Math.min(largeur / p.W, hauteur / p.H) * 0.94; // l'image terminée remplit la table
        vue.x = (largeur - p.W * vue.s) / 2; vue.y = (hauteur - p.H * vue.s) / 2;
        brider(); peindre();
      } },
      detruire() {
        detruit = true;
        cancelAnimationFrame(image0); cancelAnimationFrame(autoId);
        observateur.disconnect();
        document.removeEventListener('visibilitychange', surVisibilite);
        canvas.remove();
        planches.forEach((f) => { f.width = 0; }); // rend la mémoire tout de suite (iOS)
        couche.width = 0;
      },
    };
  }

  return { creer, decouper };
})();
