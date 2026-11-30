-- Migration 0004 : contrainte game_results_game_check avec Spy Names ET Sudoku.
-- APPLIQUÉE le 2026-11-29 sur le projet Supabase (migration 0004_game_results_spy_names_sudoku).
-- Remplace 0003-game-results-spy-names.sql, écrite en parallèle de 0003-sudoku.sql et qui retirerait 'sudoku'.

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check
  check (game = any (array['imposteur','gribouille','petit-bac','spy-names','karaoke','lyrics','mot-cache','echo','potager','frappe','sudoku']));
