# granGames

13 mini-jeux : Imposteur, Gribouille, Petit Bac, Spy Names, Karaoké, Puzzle (aussi en solo) en multi ; Lyrics, Mot Caché, Écho, Potager, Course de frappe, Sudoku et Solitaire en solo. Front : HTML/CSS/JS vanilla (`index.html`, `javascript/`, `styles/`). Back : `backend/server.js` (Express 5 + Socket.io 4, `cd backend && npm start`).

## Équipe

Sous-agents définis dans `.claude/agents/`.

- Au-delà de quelques fichiers ou si plusieurs couches sont touchées : passer par `tech-lead` pour le plan avant de coder.
- Avant de déclarer une tâche terminée ou de committer : faire relire par `code-reviewer`.
- Solliciter `security` dès que les entrées utilisateur, les événements Socket.io ou les dépendances changent.
- Bug ou comportement inattendu : `debugger` avant de corriger.
- Délégation ciblée : `frontend` (client), `backend` (serveur), `ui-designer` (styles et textes), `qa` (tests).
- Les sous-agents n'utilisent jamais `git stash`, `checkout`, `reset` ni `restore` (un stash a déjà effacé temporairement le travail de l'équipe).
- Audit de consommation : dire « audit tokens ».

## Commandes

- `npm install` (racine) puis `npm run check` : ESLint (client + serveur) et `node --check` du backend.
- `npm test` : tests du backend (`node:test` + `socket.io-client`, vrai serveur sur port aléatoire). Il fixe `ROOM_IP_ACTIONS_PER_MIN`, `ROOM_IP_MAX_ROOMS`, `ROOM_IP_MAX_FAILS` (limiteurs par IP des salles), `CONN_IP_MAX` et `CONN_IP_PER_MIN` (connexions par IP). Utiles en test : `IMP_WHITE_GUESS_MS`, `IMP_TURN_TIMER_MS`, `RESUME_GRACE_MS`.
- Backend : `cd backend && npm start`. Variables : `PORT`, `ALLOWED_ORIGINS` (origines CORS séparées par des virgules), `NODE_ENV=production` ou `RENDER` défini (désactive l'accès localhost).

## Conventions

- Le client est en scripts classiques qui partagent des globales (ordre des `<script>` dans `index.html`, config dans `javascript/config.js`). Toute nouvelle globale partagée doit être déclarée dans `eslint.config.js`.
- Le serveur ne fait jamais confiance à l'identité envoyée par le client. Les actions de l'hôte sont vérifiées côté serveur. Toute chaîne reçue passe par `clean()`.
- Salles des jeux multi (Imposteur, Gribouille, Petit Bac, Spy Names, Karaoké, Puzzle) : `backend/lib/rooms.js` (`createRoomRegistry`), codes de 4 lettres générés par le serveur, événements préfixés `imp:` / `gri:` / `pb:` / `sn:` / `kk:` / `pz:` (create/join/resume/leave). Identité = `pid` serveur obtenu par `reg.bySocket(socket)` (plus jamais `socket.id` dans les charges utiles) ; hôte = `room.hostPid`. Jeton de reprise secret (sha256 côté serveur), période de grâce `RESUME_GRACE_MS`.
- Client : écran d'entrée commun `granSalle.mount` (`javascript/salle.js`), stockage de reprise `granReprise` (`javascript/reprise.js`). Les nouveaux jeux injectent leur markup depuis leur JS dans `section[data-vue] .jeu-montage`.
- Minuteurs serveur : toujours `unref()`.
- Registre des jeux : `javascript/jeux.js` (`GRAN_JEUX`) est la seule liste côté client (profil, accueil, jeu au hasard, reprise). Pour ajouter ou retirer un jeu : mettre à jour `GRAN_JEUX`, `GAMES` / `SOLO_GAMES` dans `backend/lib/results.js`, la migration de la contrainte `game_results_game_check` (`docs/sql/`), le bandeau de l'accueil, la route et la section `data-vue`. Un jeu solo appelle `granStats.enregistrer(id, { score, gagne, manches, meta })` en fin de partie.
- Une seule navbar (`header.console`) et un seul footer (`footer.pied`, accueil et profil uniquement) pour tout le site : ne jamais les dupliquer dans une vue ; seule la couleur varie, via les variables `--monde-*` du jeu courant.
- Sudoku : le serveur fait autorité pour les comptes (`backend/games/sudoku.js`, événements `sdk:`, table `sudoku_games`, ADR 0006) : jamais la solution dans une réponse à un compte, toute écriture passe par le compare-et-écrit sur `rev`, pénalité écrite avant de révéler quoi que ce soit. Résultat enregistré par le serveur (absent de `SOLO_GAMES`), classement par la RPC `sudoku_classement`.
- Solitaire (Klondike) : règles pures dans `javascript/solitaire-logique.js` (chaque coup rend un nouvel état ou `null`), interface dans `solitaire.js`. Sauvegarde locale relue par `restaurer()` ; une partie compte une seule fois (victoire ou abandon).
- Puzzle : règles et catalogue dans `javascript/puzzle-logique.js`, copié à l'identique dans `backend/lib/puzzle-logique.js` (un test compare : toujours modifier puis recopier). Canvas dans `puzzle-plateau.js`, écrans et réseau dans `puzzle.js`, serveur dans `backend/games/puzzle.js` (ADR 0007). Ajouter une image : `images/puzzle/<id>.jpg`, `images/puzzle/vignettes/<id>.jpg` (420 px) et une ligne dans `IMAGES`. À plusieurs, le serveur verrouille le groupe tenu et décide des emboîtements ; `rev` détecte les messages perdus (`pz:sync`).
- Côté client, tout pseudo ou indice affiché via `innerHTML` doit passer par `esc()` (ou utiliser `textContent`).
- États serveur dans des dictionnaires sans prototype (`Object.create(null)`), un socket = une salle par jeu.
- Imposteur : `impostorId` et `whiteId` sont des `pid`, jamais divulgués avant `reveal_results` ; Mr White à partir de 4 joueurs. La phase de manche (`hints` / `voting` / `white_guess` / `revealed`) est vérifiée côté serveur ; le départ définitif d'un joueur en cours de manche est géré dans `onPlayerRemove` (crochet `onRemove` du registre).
- Spy Names : la clé (couleur des cartes non retournées) n'est envoyée qu'aux chefs espions ; chaque joueur reçoit sa propre vue (`sn:state`, `viewFor`), jamais un état commun diffusé à la salle. Tour, rôle (chef ou agent) et nombre d'essais sont vérifiés côté serveur.
- Sécurité du front : Netlify ne publie que `dist/` (`netlify.toml`). La CSP interdit tout script et tout `onclick=` inline : brancher les boutons en JS (karaoké : `data-kk-action`). Tout nouvel hôte (API, script, iframe) s'ajoute à la CSP, les scripts externes avec version exacte et SRI. `backend/test/securite.test.js` vérifie tout cela.
- IP d'un client : toujours `clientIp(socket)`, `httpIp(req)` ou `requestIp()` (`backend/lib/util.js`), jamais `req.ip` ni `X-Forwarded-For` lu à la main. Un plafond qui peut bloquer des joueurs ne s'applique que si `sure` est vrai.
- Supabase : chaque migration donne ses droits explicitement (`grant`), au plus juste ; le client n'écrit que `profiles (username, avatar_url, updated_at)` et ne supprime que ses `game_results`.
