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
6. **Salle.** `inGame` = phase `play` seulement ; entrée permise en cours de partie. `pz:sync` a son limiteur, les actions de l'hôte en partagent un (état complet jusqu'à 5000 pièces) ; `tidy` ne touche que les groupes d'une pièce, libres et non fixés. Salle pleine : un arrivant prend la place d'un absent (`evictAbsent`), d'abord un absent sans contribution, sinon des allées et venues rempliraient la salle de joueurs fantômes.
7. **Résultat.** Coop : une ligne par compte présent à la fin ayant fait au moins un assemblage (contributions par `pid`, dédoublonnées par `userId`), `meta.coop = true` (et `unverified` si moins de 2 comptes ont contribué), écrite une seule fois au passage à `done`. Pas d'exigence de 2 comptes : il n'y a ni classement ni adversaire. Solo : `solo_result`, donc `meta.unverified`.
8. **Images.** JPEG sans EXIF dans `images/puzzle/`, même origine, aucune image envoyée par les joueurs. Pas de `blob:` (absent de `img-src`). Le dossier source reste hors git et hors `dist/`.

## Conséquences

- Aucune persistance serveur : un redémarrage de Render, ou tous les joueurs absents plus de 2 minutes, ferme la salle ; chaque joueur garde une copie locale (voir « Sauvegarde des parties à plusieurs »).
- La solution est publique (le décalage final vaut 0) : un script peut finir un puzzle. Sans classement, l'enjeu est nul ; ne pas en ajouter sur ces résultats.
- Les images viennent de tiers : droits à vérifier avant publication.

## Grandes tailles (500 à 5000 pièces, ajout du 2026-11-30)

- **Catalogue.** `expert` 500, `maitre` 1000, `colosse` 2000, `titan` 3000, `legende` 5000 ; grille jusqu'à 120 rangées. Les cinq anciennes tailles gardent ids, grilles et mélange (sauvegardes en production) : un test fige les grilles.
- **Logique.** Dépôt linéaire : le premier voisin proche impose sa position, les suivants s'alignent. Boîte de groupe en cache, agrandie à la fusion.
- **Format compact.** `[id, dx, dy]` pour une pièce seule, `fixe` et `pieces` ajoutés au besoin, environ 108 Ko à 5000, seulement au-delà de 350 pièces (`PETIT`) : les anciennes tailles gardent les 5 champs, lisibles par un onglet pas à jour. `restaurer()` lit l'ancien et le nouveau format ; un ancien serveur refuse les nouvelles tailles (Render avant Netlify de préférence).
- **Serveur.** Total des pièces des grands puzzles (plus de 350) plafonné à 200 000, environ 70 Mo ; les petites tailles passent toujours. Dépassé : `too_many_pieces` à `pz:start`. `pz:start` et `pz:tidy` partagent un limiteur lourd par salle (3, puis 1 / 3 s) ; `pz:sync` : voir Abus.
- **Abus.** Trois grands puzzles par IP (huit par /48), si l'adresse est sûre ; plafond atteint, les grands puzzles sans geste depuis 30 min sont fermés (`closed_idle`). `pz:sync` à 1 / 8 s et 10 s entre deux envois complets (`pz:start`, `pz:tidy`) au-delà de 350 pièces. `watchBacklog` (`lib/connexions.js`, tous les jeux) coupe un client qui ne lit plus ses messages. En solo, le score est recalculé par le serveur d'après l'image et la taille ; en coop, `unverified` si moins de 2 comptes ont posé des pièces.
- **Score.** Plafond de 6000 pour Puzzle seulement (`MAX_SCORES`), 1000 pour les autres jeux. Vérifié en base : `score` est un entier sans contrainte.
- **Client.** Atlas 2048 × 2048 sous budget de pixels, découpe par tranches annulable, calque statique pendant un glisser, sauvegarde au dépôt (message si elle échoue), un seul `pz:sync` en vol, avertissement dès 1000 pièces.
- **Limites acceptées.** Images de 735 px de large, soit 8 px par pièce à 5000.

## Sauvegarde des parties à plusieurs (ajout du 2026-11-30)

- **Où.** Pas de base : chaque client garde une copie (`localStorage`, `granGames:puzzle:coop:<graine>-<image>-<taille>` : `exporter()`, temps, contributions, date), écrite au plus toutes les 4 s après un dépôt confirmé, à la sortie et à la coupure. Une copie n'est remplacée que par une partie ayant au moins autant d'assemblages. Cinq copies au plus : la moins avancée part, mais une petite partie ne chasse jamais un grand puzzle. Effacée à la fin pour qui a posé une pièce. Un visiteur qui n'a rien posé (et n'est pas l'hôte) peut garder une première copie, jamais remplacer ni chasser une copie existante. Rien n'est copié d'un état douteux.
- **Reprise.** `pz:load` (hôte, phase `lobby`) passe par le même chemin et les mêmes plafonds que `pz:start`, calculés sur le puzzle reçu. Limiteur avant `restaurer()` ; partie finie refusée ; temps borné à 30 jours.
- **Confiance.** La copie vient d'un client : position, temps et pseudos ne prouvent rien. Les anciennes contributions (20 au plus, pseudos nettoyés, total borné aux assemblages) servent à l'affichage seulement, jamais au résultat ni au choix des comptes. Le résultat d'une partie chargée est toujours `unverified`.
- **Limites acceptées.** Deux salles peuvent reprendre la même copie et diverger, ou la finir chacune. Un absent à la fin garde sa copie. Vider le navigateur la perd. Déployer Render avant Netlify (un ancien serveur ignore `pz:load`).

## Curseurs des joueurs (ajout du 2026-12-06)

- **Protocole.** `pz:cursor { x, y }` (coordonnées du monde) ou `{}` (main sortie du plateau, page masquée, doigt levé), en phase `play` seulement. Pendant un glisser à la souris ou au doigt, `pz:move` emporte `x, y` : la pièce et la main arrivent dans le même message. Le client n'envoie jamais plus de 8 messages par seconde, pièce et curseur confondus.
- **Serveur.** Coordonnées vérifiées (nombres finis), bornées à la table, arrondies au dixième ; limiteur de 12/s par socket partagé entre `pz:cursor` et les `x, y` de `pz:move` (chaque message part vers 7 joueurs). Relais aux autres seulement, `pid` fixé par le serveur ; positions en volatil, disparition non volatile et relayée seulement s'il y avait un curseur affiché.
- **Fluidité.** Chaque client affiche les mains et les pièces tenues par les autres avec 150 ms de retard, interpolées entre deux positions reçues (une image par rafraîchissement d'écran, pas par message). Après un arrêt, le mouvement repart d'où il s'était arrêté.
- **Affichage.** Flèche à la couleur du joueur, à taille constante quel que soit le zoom, avec son pseudo (dessiné au canvas) sauf s'il tient une pièce, déjà étiquetée. Curseurs retirés quand le joueur part ou se déconnecte, à la fin du puzzle et à notre propre coupure.

## Plan et validation

| # | Tâche | Rôle | Validé quand |
|---|---|---|---|
| 1 | `puzzle-logique.js`, copie, tests | backend | `puzzle.test.js` : grille × chaque image × 10 tailles, mélange déterministe, fusion en chaîne, copie identique, w/h du catalogue = en-tête JPEG |
| 2 | netlify.toml, securite.test.js, `.gitignore` | backend | test : `images` publié, uniquement des `.jpg` aux noms simples, sans EXIF |
| 3 | `games/puzzle.js`, config, server.js, results.js, migration 0007 | backend | tests : hôte, verrou, vol, NaN/bornes, déconnexion, entrée en cours, résultat unique, `forgetUser` |
| 4 | Solo : canvas, sauvegarde relue et validée, une partie comptée une fois | frontend | partie finie à la souris, au tactile et au clavier ; rechargement en cours |
| 5 | Coop : `granSalle`, `granReprise`, optimisme puis ack | frontend | deux onglets, coupure réseau pendant un glisser, reprise |
| 6 | Branchements, styles, textes | ui-designer | `npm run check`, profil, bandeau, jeu au hasard, contrastes |
| 7 | Relecture | qa, security, code-reviewer | `npm test` vert, aucun blocage ouvert |

Commits : `feat(puzzle): …`, `test(puzzle): …`, `build(netlify): …`, `docs(adr): …`.
