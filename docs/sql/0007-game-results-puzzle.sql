-- Migration 0007 : contrainte game_results_game_check avec Puzzle (13 jeux).
-- APPLIQUÉE le 2026-11-30 sur le projet Supabase (migration 0007_game_results_puzzle).

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check
  check (game = any (array['imposteur','gribouille','petit-bac','spy-names','karaoke','lyrics','mot-cache','echo','potager','frappe','sudoku','solitaire','puzzle']));
