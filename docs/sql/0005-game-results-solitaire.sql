-- Migration 0005 : contrainte game_results_game_check avec Solitaire (12 jeux).
-- APPLIQUÉE le 2026-11-29 sur le projet Supabase (migration 0005_game_results_solitaire).

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check
  check (game = any (array['imposteur','gribouille','petit-bac','spy-names','karaoke','lyrics','mot-cache','echo','potager','frappe','sudoku','solitaire']));
