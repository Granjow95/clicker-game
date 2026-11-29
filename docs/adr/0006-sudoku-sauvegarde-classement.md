# ADR 0006 — Sudoku : sauvegarde par compte et classement

- Statut : accepté (implémenté ; migration 0003 appliquée le 2026-11-29)
- Date : 2026-11-29

## Contexte

Jeu n°10, solo, 3 difficultés, progression gardée pour chaque compte, classement de tous les comptes qui ont joué. Invités acceptés, sans sauvegarde ni classement. Contraintes existantes : identité fixée au handshake (`socket.data.userId`), écriture Supabase par le serveur seul (service_role), Render peut s'endormir (aucun état important en mémoire), un joueur peut supprimer ses lignes `game_results` (RLS DELETE, ADR 0001).

Limite assumée : un solveur de sudoku trouve la solution depuis la grille affichée. Cacher la solution évite la triche triviale, pas la triche outillée. Le classement est donc « amical » : les contrôles ci-dessous rendent la triche peu rentable, pas impossible.

```mermaid
flowchart LR
  C[sudoku.js client] -- "sdk:* avec ack" --> G[games/sudoku.js]
  G --> M["lib/sudoku.js (pur : générer, résoudre, vérifier, score)"]
  G -- "service_role, CAS sur rev" --> T[(sudoku_games)]
  G -- "rpc sudoku_classement" --> T
  G -- "fin de partie" --> R[results.record] --> H[(game_results)]
```

## Décisions

### 1. Deux régimes : compte (serveur fait autorité) et invité (tout chez le client)

- **Compte** : la solution reste en base. Sérialiseur unique `vuePartie(row)` par liste blanche de champs ; `solution`, `wrong_seen`, `user_id` n'en sortent jamais.
- **Invité** (ou compte quand Supabase est en panne) : `sdk:invite` renvoie `{ puzzle, solution }`, le serveur ne retient rien, la vérification est locale. Aucun état mémoire à borner ni à perdre au réveil de Render, et cette grille n'a aucune valeur au classement. `javascript/` n'étant pas servi avec `backend/`, le générateur vit seulement au serveur : pas de moteur en double.
- Connexion en cours de partie invité : la partie invité n'est **pas** transférée (sa solution est connue du client). Message : « Les grilles commencées en invité ne sont pas sauvegardées. » Elle reste jouable jusqu'à la fin ou au choix d'une nouvelle grille.

### 2. Moteur `backend/lib/sudoku.js` (pur, rng injectable)

- Solveur à masques de bits (case la plus contrainte d'abord), arrêt à 2 solutions.
- Cases données : facile 38 à 42, moyen 30 à 34, difficile 24 à 28, retraits symétriques. Niveau mesuré par les techniques nécessaires : facile = candidats uniques, difficile = paires ou alignements obligatoires, jamais de grille à deviner. Génération asynchrone : la main est rendue à la boucle d'événements tous les 4 essais.
- Pas d'indice d'unicité à la vérification : on compare à `solution`.

### 3. Table `public.sudoku_games` (migration `docs/sql/0003-sudoku.sql`)

```sql
begin;
create table public.sudoku_games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  difficulty text not null check (difficulty in ('facile','moyen','difficile')),
  status text not null default 'in_progress' check (status in ('in_progress','done','abandoned')),
  rev integer not null default 0,
  last_op uuid,                                  -- opération qui a produit `rev`
  puzzle text not null check (puzzle ~ '^[0-9]{81}$'),
  solution text not null check (solution ~ '^[1-9]{81}$'),
  cells text not null check (cells ~ '^[0-9]{81}$'),
  notes smallint[] not null default array_fill(0::smallint, array[81]) check (cardinality(notes) = 81),
  wrong_seen smallint[] not null default '{}',   -- couples case*10+valeur déjà comptés comme erreur
  hinted smallint[] not null default '{}' check (cardinality(hinted) <= 3),
  mistakes integer not null default 0 check (mistakes between 0 and 729),
  elapsed_s integer not null default 0 check (elapsed_s >= 0),
  running boolean not null default false,
  tick_at timestamptz not null default now(),
  score integer check (score between 0 and 1000),
  timed boolean not null default false,          -- temps admis aux records
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index sudoku_games_en_cours on public.sudoku_games (user_id, difficulty) where status = 'in_progress';
create index sudoku_games_user on public.sudoku_games (user_id);
alter table public.sudoku_games enable row level security;             -- aucune policy
revoke all on public.sudoku_games from public, anon, authenticated;
grant select, insert, update on public.sudoku_games to service_role;   -- ne pas dépendre des grants par défaut

create function public.sudoku_classement(p_difficulte text default null, p_limite int default 25,
                                         p_decalage int default 0, p_user uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with agg as (
    select user_id,
      coalesce(sum(score) filter (where status = 'done'), 0)::int as points,
      (count(*) filter (where status = 'done'))::int as finies,
      min(elapsed_s) filter (where timed and difficulty = 'facile') as t_facile,
      min(elapsed_s) filter (where timed and difficulty = 'moyen') as t_moyen,
      min(elapsed_s) filter (where timed and difficulty = 'difficile') as t_difficile,
      min(elapsed_s) filter (where timed) as t_tri
    from public.sudoku_games
    where (p_difficulte is null or difficulty = p_difficulte) and (status = 'done' or cells <> puzzle)
    group by user_id
  ), cl as (
    select a.*, coalesce(p.username, 'Joueur') as pseudo,
      rank() over (order by a.points desc, a.finies desc, case when p_difficulte is not null then a.t_tri end asc nulls last) as rang,
      row_number() over (order by a.points desc, a.finies desc, case when p_difficulte is not null then a.t_tri end asc nulls last, a.user_id) as pos
    from agg a left join public.profiles p on p.id = a.user_id
  ), j as (
    select pos, user_id, jsonb_build_object('rang', rang, 'pos', pos, 'pseudo', pseudo, 'points', points, 'finies', finies,
      'temps', jsonb_build_object('facile', t_facile, 'moyen', t_moyen, 'difficile', t_difficile)) as ligne from cl
  )
  select jsonb_build_object(
    'total', (select count(*) from j),
    'lignes', coalesce((select jsonb_agg(ligne order by pos) from j where pos > p_decalage and pos <= p_decalage + p_limite), '[]'::jsonb),
    'moi', (select ligne from j where user_id = p_user));
$$;
revoke execute on function public.sudoku_classement(text, int, int, uuid) from public, anon, authenticated; -- PUBLIC l'a par défaut
grant execute on function public.sudoku_classement(text, int, int, uuid) to service_role;

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check check (game = any (array[
  'imposteur','gribouille','petit-bac','karaoke','lyrics','mot-cache','echo','potager','frappe','sudoku']));
commit;
```

- Pas de vue : une vue `public` est exposée par défaut et contourne la RLS avec les droits de son propriétaire. Un seul `jsonb` renvoyé : pas de troncature à 1000 lignes par PostgREST, et `user_id` n'en sort pas.
- `hints` = `cardinality(hinted)` : pas de colonne redondante. `mistakes` = taille de `wrong_seen` (gardée pour lecture SQL simple).
- Suppression de compte : `on delete cascade`, rien d'autre à purger que les caches (`sudoku.forgetUser(uid)`).
- Lignes abandonnées conservées (environ 1 Ko) : purge manuelle possible, sans effet sur les points ; une purge totale ferait disparaître du classement les joueurs à 0 point.
- À appliquer **avant** le déploiement du backend, avec l'accord explicite du propriétaire (base de production).

### 4. Concurrence : numéro de révision, une requête = un compare-et-écrit

- Toute écriture : `update … where id = :gameId and user_id = :uid and status = 'in_progress' and rev = :rev` avec `rev = rev + 1`, `.select().maybeSingle()`. Zéro ligne = conflit, on relit la ligne :
  - `status = done` : réponse de fin à l'identique (`ok`, `fin`), sans réenregistrer (accusé perdu) ;
  - `last_op` parmi `prevOps` (envois du client restés sans accusé, 8 au plus) : accusé perdu, l'écriture repart de la révision en base. Comparer `cells` et `notes` ne suffirait pas : le battement d'un onglet inactif reprendrait la grille ouverte ailleurs ;
  - sinon `{ ok: false, code: 'conflit', partie }`.
- **Deux onglets / appareils** : ouvrir une grille l'écrit (`rev + 1`), l'autre appareil reçoit `conflit` à sa prochaine sauvegarde, cesse d'envoyer et affiche « Grille ouverte ailleurs » avec « Reprendre ici » (jamais de reprise automatique : ping-pong).
- **Deux « nouvelle » simultanées** : l'index unique partiel refuse la 2e (`error.code === '23505'`), on renvoie la partie existante.
- **Course sauvegarde / fin** : il n'y a pas d'événement de fin. Une sauvegarde pleine et juste termine la partie dans la même écriture ; toute écriture ultérieure tombe sur `status`.
- **Oracle** : la pénalité (erreurs, indice) est écrite **avant** que le résultat soit divulgué ; conflit, erreur ou délai dépassé = rien n'est divulgué. Sinon N vérifications parallèles à la même révision n'en paieraient qu'une.
- Après chaque `await` : `socket.data.userId === uid` (capturé à l'entrée) et socket connecté, sinon on s'arrête. Un seul événement `sdk:` mutateur à la fois par socket (`occupe` sinon).

### 5. Événements (tous avec accusé ; sans fonction d'accusé, ignorés)

Réponse : `{ ok: true, … }` ou `{ ok: false, code, … }`, `code ∈ connexion | indisponible | invalide | introuvable | conflit | existe | limite | occupe`.

| Client → serveur | Charge | Effet |
|---|---|---|
| `sdk:etat` | `{}` | `{ connecte, parties: [vuePartie ≤ 3] }` ; lecture seule |
| `sdk:invite` | `{ difficulte }` | `{ puzzle, solution }` ; ouvert à tous |
| `sdk:nouvelle` | `{ difficulte, remplacer? }` | crée ; si une grille est en cours, `existe` + `partie`, sauf `remplacer` = son id : `abandoned` puis insertion |
| `sdk:sauver` | `{ gameId, rev, op, prevOps?, cells, notes, actif }` | enregistre, tient le temps, termine si juste ; `{ rev, elapsed, fin? }` |
| `sdk:verifier` | idem | enregistre + `{ faux: [cases], mistakes }` |
| `sdk:indice` | idem + `cell` | enregistre + pose la bonne valeur (`hinted`) ; 3 par grille ; même case déjà donnée = gratuit ; peut terminer la grille |
| `sdk:abandon` | `{ gameId, rev }` | `abandoned`, sans révéler la solution |
| `sdk:classement` | `{ filtre, page }` | `filtre` parmi `global`, `facile`, `moyen`, `difficile`, page 0..199, 25 lignes ; `{ total, lignes, moi }` ; ouvert aux invités |

- Validation commune : `gameId` au format UUID ; `rev` entier ≥ 0 ; `cells` `typeof string` et `length === 81` **avant** `clean()` (qui tronque) puis `/^[0-9]{81}$/` ; `notes` tableau de 81 entiers 0..511 ; `cell` entier 0..80 ; énumérations strictes (`Object.hasOwn` ou `Set`, pas d'indexation directe d'un objet par une chaîne client). Une case de `puzzle` ou de `hinted` modifiée = `invalide`.
- `verifier` : seules les cases remplies et fausses, chaque couple (case, valeur) compté une seule fois (`wrong_seen`) : revérifier sans rien changer est gratuit, et un renvoi après accusé perdu est sans double peine. Une grille pleine mais fausse envoyée par `sauver` ne dit que `fin` absent (1 bit, accepté) ; le client propose alors « Vérifier ».
- Conflits visibles (doublon ligne / colonne / carré) : surlignés côté client, gratuits, ils ne demandent pas la solution.
- Limites : par socket 10 en rafale puis 1/s ; par compte `sauver` 60/min, `verifier` + `indice` 20/min, `nouvelle` 30/h et 60/jour ; par IP (`clientIp`) `invite` 10/min et `classement` 60/min ; `etat` + `nouvelle` 60 lectures/min par compte ; tout le serveur : 60 générations/min pour les invités et 60 pour les comptes (une à la fois, file de 20), 240 RPC de classement/min ; page au-delà de la fin servie vide sans requête.
- Supabase : `.abortSignal(AbortSignal.timeout(4000))` à chaque requête (le délai annule la requête, contrairement à `withTimeout`). Une écriture annulée peut avoir été validée : la règle d'idempotence du §4 la rattrape. Erreurs loguées via `clean(…, 200)`, jamais renvoyées.

### 6. Temps

- En base : `elapsed_s`, `running`, `tick_at` (horloge Node, injectable en test). À chaque écriture : si `running` (ou si le plateau a changé pendant une pause), `elapsed_s += min(now - tick_at, 90 s)` (jamais négatif), puis `running = actif`, `tick_at = now`. Arrondi : `tick_at` n'avance que des secondes entières ajoutées, sinon des sauvegardes rapprochées feraient perdre les fractions (temps à zéro en sauvant toutes les 900 ms). À la mise en pause, l'écart est arrondi au-dessus (pauses en rafale sans gain) ; là et quand le plafond joue, `tick_at = now`.
- Le client envoie `actif: true` à l'ouverture et toutes les 30 s au plus, `actif: false` en pause, onglet caché, sortie de vue. Pause = grille masquée. Coupure brutale : 90 s comptées au plus. Le temps envoyé par le client n'existe pas.
- Limite : se taire ou mettre en pause pour réfléchir sous-estime le temps (inévitable si la pause est permise et les coupures pardonnées), d'où le plancher du §7.

### 7. Score (serveur, ≤ 1000) et fin

| | base B | plancher F | cible T |
|---|---|---|---|
| facile | 100 | 60 s | 600 s |
| moyen | 250 | 120 s | 1200 s |
| difficile | 500 | 240 s | 2400 s |

- `bonus = B × borne((T − t) / (T − F), 0, 1)`, **nul si t < F** (temps invraisemblable). `score = max(0,1 B, B + bonus − 0,05 B × erreurs − 0,1 B × indices)`, entier.
- Record de temps (`timed`) : `t ≥ F`, 0 indice, 3 erreurs au plus.
- `results.record({ game: 'sudoku', score, won: true, rounds: 1, durationS, meta: { difficulte, erreurs, indices } })` une seule fois, uniquement si l'écriture `in_progress → done` a rendu une ligne. `sudoku` dans `GAMES`, pas dans `SOLO_GAMES`. Abandon non enregistré. Le classement lit `sudoku_games`, jamais `game_results`.
- Client : `granStats.enregistrer('sudoku', { …, serveur: false })` une fois par `gameId` (ou par grille invité).

### 8. Classement

- Cumul des points ; ex æquo au même rang. Inclut toute grille commencée (au moins une case posée) : 0 point si rien n'est fini. « Connectés » = possédant un compte, pas « en ligne maintenant ».
- Cache 30 s par `filtre|page` (800 entrées max, éviction de la plus ancienne), déduplication des appels en cours, `moi` à part (cache 15 s par compte, 2000 max), rang du joueur vidé à sa fin de partie, pages au plus toutes les 10 s, tout par `forgetUser`. Un échec n'est pas mis en cache ; une réponse partie avant un vidage n'est pas stockée (compteur de génération).
- Les pseudos du classement deviennent publics (déjà visibles en salle). Ligne du joueur reconnue par `pseudo` = `moi.pseudo`, pas par un id. Affichage en `textContent` / `esc()`.

### 9. Client (`javascript/sudoku.js`, chargé à la demande par la route)

- Le serveur décide de l'état connecté (`sdk:etat.connecte`), pas `granAuth.user()` : le socket peut être invité alors que la session existe (session lue après 3 s, jeton refusé). Dans ce cas : une seule tentative `socket.disconnect().connect()`, puis message.
- Recharger sur l'événement socket `connect`, **pas** dans `granAuth.onChange` (appelé avant la reconnexion, donc sous l'ancienne identité ; et sans désabonnement).
- `granAuth.inGame()` inchangé : se connecter en cours de sudoku reconnecte aussitôt, ce qui est voulu ici. À `connect`, une partie dont le `gameId` n'est plus dans `etat.parties` est retirée de l'écran (autre compte).
- Émission : `socket.connected` exigé, puis `socket.timeout(8000).emit(ev, data, (err, res) => …)`. Sans délai, l'anti-flood du serveur ne rend jamais l'accusé ; hors ligne, Socket.io mettrait l'événement en file et le rejouerait sous une autre identité. Une requête à la fois, la dernière version du plateau remplace celle en attente.
- Sauvegarde : 2 s après la dernière saisie, toutes les 30 s, à `visibilitychange` / `pagehide` / `leave()` (attendre l'accusé 1 s au plus, puis `granAuth.flushReconnect()`). Pas de `setLeaveGuard` : rien n'est perdu pour un compte ; le garder pour une partie invité entamée.
- Brouillon par grille `localStorage['granGames:sudoku:brouillon:<gameId>'] = { rev, prevOps, cells, notes }`, écrit à la saisie et avant chaque envoi, effacé à l'accusé. Réappliqué si la révision est celle du serveur, ou si elle est plus ancienne et que des envois sont restés sans accusé (le serveur tranche par `last_op`).
- Grille accessible : `role="grid"`, flèches, 1-9, Suppr, N (notes), pavé tactile ; jamais de saisie si un `dialog[open]` existe ou si la cible est un champ.

## Plan (ordre d'implémentation)

| # | Rôle | Tâche | Validation |
|---|---|---|---|
| 1 | backend | `lib/sudoku.js` + `test/sudoku-logique.test.js` | 30 grilles par niveau : solution unique, indices dans les bornes, < 250 ms au pire ; score aux bornes |
| 2 | backend | `docs/sql/0003-sudoku.sql` | relu ; après application : anon et authenticated reçoivent « permission denied » sur table et RPC ; advisors Supabase sans alerte nouvelle |
| 3 | backend | `games/sudoku.js` (client Supabase, horloge, générateur injectables), câblage `server.js` (création, `register`, `forgetUser`), `GAMES` | `npm run check` |
| 4 | qa | `test/sudoku.test.js` avec faux Supabase filtrant vraiment sur `rev`/`status`/`user_id` ; `solo-stats.test.js` 9 → 10 | solution absente de toute réponse de compte ; CAS, accusé perdu, 23505, vérifications parallèles, compte B sur grille de A, temps plafonné et en pause, fractions, fin unique (1 `record`), `solo_result` sudoku refusé, panne, délai, suppression du compte, limites |
| 5 | security | Revue des événements, grants, oracle, limites | aucun point bloquant |
| 6 | frontend | Route, section `data-vue`, `GRAN_JEUX`, `sudoku.js` (invité, puis compte, puis classement) | `npm run check` ; recette : 2 onglets, coupure réseau, connexion en cours, panne Supabase |
| 7 | ui-designer | `styles/sudoku.css`, `[data-monde="sudoku"]` + contrastes (`base.css`), bandeau, cartouche, 6e ligne de cascade (`main-menu.css`), `compte.css` | contraste ≥ 4,5:1 ; utilisable à 320 px |
| 8 | qa | `accueil.test.js` 9 → 10 ; CLAUDE.md (10 jeux, `sdk:`) | `npm test` |
| 9 | code-reviewer | Relecture avant commit | rien de bloquant |
| 10 | propriétaire | Appliquer 0003, puis déployer le backend, puis le front | `/health` 200, une grille finie apparaît au classement |

Commits : `docs(adr): 0006 sudoku, sauvegarde et classement`, `feat(sudoku): générateur et score côté serveur`, `feat(sudoku): sauvegarde par compte et classement`, `test(sudoku): …`, `feat(sudoku): interface de jeu et classement`, `style(sudoku): …`.

## Conséquences et risques

- Triche par solveur externe possible ; plancher de temps, pénalités et quota quotidien la limitent. Durcir plus coûterait trop pour un classement amical.
- Cumul de points : favorise l'assiduité. Voulu ; le filtre par difficulté départage aussi au meilleur temps.
- Deux requêtes Supabase par sauvegarde (lecture, puis écriture conditionnelle) : suffisant à cette échelle ; passer à une RPC si le volume monte. Le classement agrège toute la table : matérialiser au-delà d'environ 100 000 grilles.
- Le quota de `record` (30 lignes / 10 min, tous jeux) peut omettre une ligne d'historique ; le classement n'en dépend pas. Un arrêt du serveur entre `done` et `record` aussi.
- Limites en mémoire : remises à zéro au redémarrage de Render. Invité : il faut le serveur pour obtenir une grille (réveil possible d'une minute, afficher un état d'attente).
