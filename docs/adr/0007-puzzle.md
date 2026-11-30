# ADR 0007 — Puzzle (jigsaw) : solo et coop à 8

- Statut : accepté
- Date : 2026-11-30

## Contexte

Jeu n°13 : puzzle jouable seul (hors ligne possible) ou en coop dans une salle `pz`. Contraintes : 15 messages/s par socket (rafale 30) au-delà desquels le serveur ignore le message sans répondre ; aucun bundler ; Render publie peut-être `backend/` seul (non vérifié) ; Netlify ne publie que `dist/`.

```mermaid
flowchart LR
  C["puzzle.js (canvas)"] --> L["puzzle-logique.js (pur)"]
  C -- "solo : solo_result" --> R[results.record]
  C -- "coop : pz:* avec ack" --> G["games/puzzle.js (autorité)"]
  G --> L2["lib/puzzle-logique.js (copie identique, testée)"]
  G --> M[rooms.js]
  G -- "fin de partie" --> R --> H[(game_results)]
```

## Décisions

1. **Modèle.** Monde de largeur 1000. Un groupe de pièces est rigide : position = position finale + décalage du groupe. Dépôt : groupe fixé si |décalage| < tolérance, sinon fusion avec les groupes contenant une pièce **voisine dans la grille** et de décalage proche, en chaîne. La tolérance est proportionnelle au côté de la pièce. Décalages **absolus** (jamais des deltas), finis et bornés à la table ; pas de rotation.
2. **Logique partagée par copie.** Fichier écrit dans `javascript/`, copié octet pour octet dans `backend/lib/` ; un test compare les deux. Le code n'utilise que des entiers et de l'arithmétique IEEE simple (pas de `Math.sin/cos/pow`) pour le mélange et la découpe ; le serveur tranche chaque dépôt.
3. **Coop : le serveur fait autorité.** Verrou de groupe par `pid`. Le serveur retient le dernier décalage reçu ; `pz:move` est rediffusé en volatile, `pz:drop` avec ack. Un numéro de révision augmente à chaque dépôt et à chaque lâcher (rangement et lancement envoient l'état complet) : un client qui voit un trou demande `pz:sync`.
4. **Verrous.** Un groupe tenu par un autre joueur n'est ni fusionné, ni rangé, ni déplacé ; la fusion est réévaluée à son propre dépôt. Vol après 15 s sans `move`, ou après 90 s de geste au total, vérifié à la demande (aucun minuteur) ; l'ancien tenant reçoit `pz:release`, son dépôt tardif est refusé (`ok: false`) et il redemande l'état. Déconnexion, départ ou reprise : verrou relâché sur place, sans fusion. Geste interrompu côté client (`pointercancel`, page masquée, deuxième doigt) : dépôt normal.
5. **Client non fiable sur le réseau.** `pz:move` part en `socket.volatile` (sinon Socket.io garde les messages hors ligne et les déverse à la reconnexion, ce qui épuise le quota et peut faire perdre `pz:resume`). `grab` et `drop` : `socket.timeout()` puis `pz:sync` ; un dépôt sans verrou ne change rien (rejeu sans effet).
6. **Salle.** `inGame` = phase `play` seulement ; entrée permise en cours de partie. `pz:sync` a son limiteur, les actions de l'hôte en partagent un (état complet jusqu'à 300 pièces) ; `tidy` ne touche que les groupes d'une pièce, libres et non fixés. Salle pleine : un arrivant prend la place d'un absent (`evictAbsent`), d'abord un absent sans contribution, sinon des allées et venues rempliraient la salle de joueurs fantômes.
7. **Résultat.** Coop : une ligne par compte présent à la fin ayant fait au moins un assemblage (contributions par `pid`, dédoublonnées par `userId`), `meta.coop = true` (et `unverified` si moins de 2 comptes distincts dans la salle), écrite une seule fois au passage à `done`. Pas d'exigence de 2 comptes : il n'y a ni classement ni adversaire. Solo : `solo_result`, donc `meta.unverified`.
8. **Images.** JPEG sans EXIF dans `images/puzzle/`, même origine, aucune image envoyée par les joueurs. Pas de `blob:` (absent de `img-src`). Le dossier source reste hors git et hors `dist/`.

## Conséquences

- Aucune persistance serveur : un redémarrage de Render, ou tous les joueurs absents plus de 2 minutes, perd la partie coop. Accepté ; à revoir si le 300 pièces est joué à plusieurs sur la durée.
- La solution est publique (le décalage final vaut 0) : un script peut finir un puzzle. Sans classement, l'enjeu est nul ; ne pas en ajouter sur ces résultats.
- Les images viennent de tiers : droits à vérifier avant publication.

## Plan et validation

| # | Tâche | Rôle | Validé quand |
|---|---|---|---|
| 1 | `puzzle-logique.js`, copie, tests | backend | `puzzle.test.js` : grille × 7 images × 5 tailles, mélange déterministe, fusion en chaîne, copie identique, w/h du catalogue = en-tête JPEG |
| 2 | netlify.toml, securite.test.js, `.gitignore` | backend | test : `images` publié, uniquement des `.jpg` aux noms simples, sans EXIF |
| 3 | `games/puzzle.js`, config, server.js, results.js, migration 0007 | backend | tests : hôte, verrou, vol, NaN/bornes, déconnexion, entrée en cours, résultat unique, `forgetUser` |
| 4 | Solo : canvas, sauvegarde relue et validée, une partie comptée une fois | frontend | partie finie à la souris, au tactile et au clavier ; rechargement en cours |
| 5 | Coop : `granSalle`, `granReprise`, optimisme puis ack | frontend | deux onglets, coupure réseau pendant un glisser, reprise |
| 6 | Branchements, styles, textes | ui-designer | `npm run check`, profil, bandeau, jeu au hasard, contrastes |
| 7 | Relecture | qa, security, code-reviewer | `npm test` vert, aucun blocage ouvert |

Commits : `feat(puzzle): …`, `test(puzzle): …`, `build(netlify): …`, `docs(adr): …`.
