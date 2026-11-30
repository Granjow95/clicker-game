-- Migration 0006 : pseudo d'inscription, droits minimaux, règles réservées aux comptes.
-- APPLIQUÉE le 2026-11-29 sur le projet Supabase (migration 0006_durcissement_profils_droits).

begin;

-- 1. Pseudo à l'inscription : celui choisi (username), sinon celui de Discord, sinon « joueur » + chiffres aléatoires.
--    L'adresse email ne sert plus jamais de pseudo (il est public). Les métadonnées viennent du client : tout est filtré.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  choisi text := meta->>'username';
  avatar text := meta->>'avatar_url';
  base text;
  candidate text;
  n int := 0;
begin
  if choisi ~ '^[a-zA-Z0-9_]{3,20}$' then
    candidate := choisi;
    base := left(choisi, 16);
  else
    base := left(lower(regexp_replace(coalesce(meta->>'user_name', meta->>'full_name', ''), '[^a-zA-Z0-9_]', '', 'g')), 16);
    if length(base) < 3 then
      base := 'joueur';
      candidate := base || floor(random() * 900000 + 100000)::int::text;
    else
      candidate := base;
    end if;
  end if;
  while exists (select 1 from public.profiles where lower(username) = lower(candidate)) loop
    n := n + 1;
    candidate := base || case when n < 100 then n::text else floor(random() * 9000 + 1000)::int::text end;
  end loop;
  if avatar is null or length(avatar) > 500 or avatar !~ '^https://' then avatar := null; end if;
  insert into public.profiles (id, username, avatar_url) values (new.id, candidate, avatar);
  return new;
end $function$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- 2. Avatar : https seulement, longueur bornée (le client le vérifie déjà, la base aussi désormais).
update public.profiles set avatar_url = null
  where avatar_url is not null and (avatar_url !~ '^https://' or length(avatar_url) > 500);
alter table public.profiles add constraint profiles_avatar_url_check
  check (avatar_url is null or (avatar_url ~ '^https://' and length(avatar_url) <= 500));

-- 3. Droits minimaux : seulement ce que le client utilise (javascript/account.js).
revoke all on public.profiles, public.game_results, public.player_stats from public, anon, authenticated;
grant select on public.profiles, public.game_results, public.player_stats to authenticated;
grant update (username, avatar_url, updated_at) on public.profiles to authenticated;
grant delete on public.game_results to authenticated;
-- Ping quotidien (.github/workflows/supabase-keepalive.yml) : la requête doit répondre 200, aucune ligne n'est visible.
grant select (id) on public.profiles to anon;

-- 4. Règles d'accès réservées aux comptes (auparavant « public », donc évaluées aussi pour anon).
alter policy "profil: lecture perso" on public.profiles to authenticated using ((select auth.uid()) = id);
alter policy "profil: modif perso" on public.profiles to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);
alter policy "parties: lecture perso" on public.game_results to authenticated using ((select auth.uid()) = user_id);
alter policy "parties: suppression perso" on public.game_results to authenticated using ((select auth.uid()) = user_id);

-- 5. Les prochaines tables, séquences et fonctions ne sont plus ouvertes par défaut : chaque migration donne ses droits explicitement.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
-- Le droit d'exécution donné à PUBLIC par défaut est global : il ne se retire pas avec « in schema ».
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
grant execute on function public.sudoku_classement(text, int, int, uuid) to service_role;

commit;
