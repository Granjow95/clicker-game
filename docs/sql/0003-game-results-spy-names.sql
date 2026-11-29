-- Migration 0003 : autoriser Spy Names (jeu multi par équipes) dans public.game_results.
-- À APPLIQUER sur le projet Supabase. Tant qu'elle ne l'est pas, la contrainte game_results_game_check rejette
-- 'spy-names' : l'insertion échoue, backend/lib/results.js logue l'erreur et la partie n'est jamais bloquée.

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check
  check (game = any (array['imposteur','gribouille','petit-bac','spy-names','karaoke','lyrics','mot-cache','echo','potager','frappe']));
