// Puzzle : plateau de jeu (globale granPuzzlePlateau). Un canvas, des pièces pré-dessinées, zoom et déplacement, souris, doigts et clavier.
// Ne connaît ni le réseau ni la sauvegarde : il prévient par onPrise / onBouge / onDepot, et puzzle.js décide.
// Chargé par la route, après puzzle-logique.js.
const granPuzzlePlateau = (() => {
  const G = granPuzzle;
  const BORD_AUTO = 40; // px : près du bord de l'écran, la vue suit la pièce tenue
  const pointeurFin = () => matchMedia('(pointer: fine)').matches;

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

  function creer({ conteneur, etat, image, libelle, nomDe = () => '', couleurDe = () => '#F2B630', tenuPar = () => null, peutJouer = () => true, onPrise = () => {}, onBouge = () => {}, onDepot = () => {}, onAnnonce = () => {} }) {
    const canvas = granUI.el('canvas', { class: 'pz-canvas', tabindex: 0, role: 'application', 'aria-label': libelle, 'aria-describedby': 'pz-clavier' });
    conteneur.append(canvas);
    const ctx = canvas.getContext('2d');
    let e = etat;
    let p = e.plan;
    let chemins = [];
    let sprites = [];
    let marge = 0;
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

    /* ----- Préparation ----- */
    function preparer() {
      p = e.plan;
      const tn = G.tenons(p, e.graine);
      const k = Math.min(2, Math.max(1, (Math.min(window.devicePixelRatio || 1, 2) * (pointeurFin() ? 1.3 : 0.9)))); // pixels par unité
      marge = Math.min(p.cw, p.ch) * 0.28;
      chemins = []; sprites = [];
      for (let i = 0; i < p.n; i += 1) {
        const chemin = contour(p, tn, i);
        const s = document.createElement('canvas');
        s.width = Math.ceil((p.cw + 2 * marge) * k);
        s.height = Math.ceil((p.ch + 2 * marge) * k);
        const c = s.getContext('2d');
        c.imageSmoothingQuality = 'high';
        c.scale(k, k);
        c.translate(marge, marge);
        const h = G.place(p, i);
        c.save();
        c.clip(chemin);
        c.drawImage(image, -h.x, -h.y, p.W, p.H);
        // Relief : arête claire en haut à gauche, sombre en bas à droite (le trait est coupé par le contour).
        c.lineWidth = Math.max(1.6, marge * 0.14);
        c.translate(0.8, 0.8); c.strokeStyle = 'rgba(255,255,255,.35)'; c.stroke(chemin);
        c.translate(-1.6, -1.6); c.strokeStyle = 'rgba(0,0,0,.35)'; c.stroke(chemin);
        c.restore();
        c.lineWidth = 0.9;
        c.strokeStyle = 'rgba(0,0,0,.55)';
        c.stroke(chemin);
        chemins.push(chemin);
        sprites.push(s);
      }
      reordonner();
    }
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
    }
    function zoomer(f, x = largeur / 2, y = hauteur / 2) {
      const avant = vue.s;
      vue.s = Math.min(maxS(), Math.max(minS(), vue.s * f));
      const r = vue.s / avant;
      vue.x = x - (x - vue.x) * r;
      vue.y = y - (y - vue.y) * r;
      brider();
      peindre();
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
      if (etaitCadre) { cadrer(); return; }
      vue.x = largeur / 2 - centre.x * vue.s;
      vue.y = hauteur / 2 - centre.y * vue.s;
      brider();
      peindre();
    }

    /* ----- Dessin ----- */
    function peindre() { if (!image0 && !detruit) image0 = requestAnimationFrame(dessiner); }
    function dessinerGroupe(id, g) {
      const lot = g.pieces;
      for (const i of lot) {
        const h = G.place(p, i);
        ctx.drawImage(sprites[i], h.x + g.dx - marge, h.y + g.dy - marge, p.cw + 2 * marge, p.ch + 2 * marge);
      }
    }
    function cerner(g, couleur, epais) {
      ctx.strokeStyle = couleur;
      ctx.lineWidth = epais / vue.s;
      for (const i of g.pieces) {
        const h = G.place(p, i);
        ctx.save();
        ctx.translate(h.x + g.dx, h.y + g.dy);
        ctx.stroke(chemins[i]);
        ctx.restore();
      }
    }
    function dessiner() {
      image0 = 0;
      if (detruit || !largeur) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, largeur, hauteur);
      ctx.translate(vue.x, vue.y);
      ctx.scale(vue.s, vue.s);
      ctx.imageSmoothingQuality = 'high';
      const t = p.table;
      ctx.fillStyle = 'rgba(255,255,255,.045)';
      ctx.fillRect(t.x, t.y, t.w, t.h);
      ctx.fillStyle = 'rgba(0,0,0,.34)';
      ctx.fillRect(0, 0, p.W, p.H);
      if (fantome) { ctx.globalAlpha = 0.28; ctx.drawImage(image, 0, 0, p.W, p.H); ctx.globalAlpha = 1; }
      ctx.strokeStyle = 'rgba(239,232,204,.75)';
      ctx.lineWidth = 2 / vue.s;
      ctx.strokeRect(-1 / vue.s, -1 / vue.s, p.W + 2 / vue.s, p.H + 2 / vue.s);

      const dessus = [];
      for (const id of ordre) {
        const g = e.groupes.get(id);
        if (!g || cache(g)) continue;
        if ((prise && prise.id === id) || tenuPar(id)) { dessus.push([id, g]); continue; }
        dessinerGroupe(id, g);
      }
      if (choix !== null && !prise) { const g = e.groupes.get(e.groupeDe[choix]); if (g && !g.fixe) cerner(g, '#F2B630', 3); }
      for (const [id, g] of dessus) {
        const pid = tenuPar(id);
        const mien = prise && prise.id === id;
        ctx.save();
        if (g.pieces.length <= 40) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * dpr; ctx.shadowOffsetY = 7 * dpr; }
        dessinerGroupe(id, g);
        ctx.restore();
        if (!mien && pid) {
          cerner(g, couleurDe(pid), 3);
          etiquette(g, nomDe(pid), couleurDe(pid));
        } else if (prise && prise.clavier) cerner(g, '#F2B630', 3);
      }
      if (fete) {
        const a = granUI.reducedMotion() ? 1 : Math.min(1, (performance.now() - fete) / 1400);
        ctx.globalAlpha = a;
        ctx.drawImage(image, 0, 0, p.W, p.H);
        ctx.globalAlpha = 1;
        if (a < 1) peindre();
      }
    }
    function etiquette(g, nom, couleur) {
      const b = G.boite(p, g.pieces);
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
          const h = G.place(p, i);
          const px = m.x - h.x - g.dx; const py = m.y - h.y - g.dy;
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
      peindre();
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
      vue.x += Math.max(-12, Math.min(12, ox * 0.3)); vue.y += Math.max(-12, Math.min(12, oy * 0.3));
      brider();
      if (vue.x === x && vue.y === y) return;
      suivre(pt);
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
      }
    }
    function surRelache(ev) {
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
      zoomer(Math.exp(-Math.max(-120, Math.min(120, pas)) * 0.0022), pt.x, pt.y);
      if (prise && !prise.clavier) { const q = pointeurs.get(prise.pointeur); if (q) suivre(q); }
    }

    /* ----- Clavier ----- */
    function decrire(g) {
      const n = g.pieces.length;
      return `${n > 1 ? `Groupe de ${n} pièces` : `Pièce ${G.bord(p, g.pieces[0]) ? 'de bord' : 'du milieu'}`}.`;
    }
    function montrer(g) { // la pièce choisie reste visible
      const b = G.boite(p, g.pieces);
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
    const surVisibilite = () => { if (document.hidden) lacherTout(); };

    canvas.addEventListener('pointerdown', surAppui);
    canvas.addEventListener('pointermove', surMouvement);
    canvas.addEventListener('pointerup', surRelache);
    canvas.addEventListener('pointercancel', surRelache);
    canvas.addEventListener('lostpointercapture', surRelache);
    canvas.addEventListener('wheel', surMolette, { passive: false });
    canvas.addEventListener('keydown', surTouche);
    canvas.addEventListener('blur', surBlur);
    canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
    document.addEventListener('visibilitychange', surVisibilite);
    const observateur = new ResizeObserver(mesurer);
    observateur.observe(conteneur);

    preparer();
    mesurer();

    return {
      canvas, peindre, cadrer, zoomer, annuler, lacherTout,
      prise: () => prise,
      devant(id) { devant(id); peindre(); },
      majGroupes() { reordonner(); if (choix !== null && e.groupes.get(e.groupeDe[choix]).fixe) choix = null; peindre(); },
      setFantome(v) { fantome = v; peindre(); },
      setBords(v) { bords = v; choix = null; peindre(); },
      setEtat(nouveau) { // même puzzle (synchronisation) : la vue ne bouge pas
        const pareil = nouveau.graine === e.graine && nouveau.plan.image === p.image && nouveau.plan.taille === p.taille;
        e = nouveau;
        if (pareil) reordonner(); else { ordre = []; prise = null; preparer(); cadrer(); }
        if (choix !== null && (choix >= p.n || e.groupes.get(e.groupeDe[choix]).fixe)) choix = null;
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
        sprites = []; chemins = [];
      },
    };
  }

  return { creer };
})();
