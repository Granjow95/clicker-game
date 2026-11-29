-- Migration 0003 : sudoku (parties sauvegardées par compte, classement) et jeu « sudoku » dans game_results.
-- APPLIQUÉE le 2026-11-29 sur le projet Supabase (migration 0003_sudoku). Conception : docs/adr/0006.
-- sudoku_games contient les solutions : jamais de policy ni de grant pour anon / authenticated.

begin;

create table public.sudoku_games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  difficulty text not null check (difficulty in ('facile','moyen','difficile')),
  status text not null default 'in_progress' check (status in ('in_progress','done','abandoned')),
  rev integer not null default 0,
  last_op uuid,                                  -- opération qui a produit `rev` (accusé perdu : le client la redonne)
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
