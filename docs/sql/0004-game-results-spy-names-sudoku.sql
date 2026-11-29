-- Migration 0004 : contrainte game_results_game_check avec Spy Names ET Sudoku.
-- À APPLIQUER sur le projet Supabase. Remplace 0003-game-results-spy-names.sql, qui a été écrite en parallèle de
-- 0003-sudoku.sql (appliquée) et retirerait 'sudoku'. Tant qu'elle ne l'est pas, les résultats Spy Names sont
-- rejetés par la base (erreur loguée, partie jamais bloquée).

alter table public.game_results drop constraint game_results_game_check;
alter table public.game_results add constraint game_results_game_check
  check (game = any (array['imposteur','gribouille','petit-bac','spy-names','karaoke','lyrics','mot-cache','echo','potager','frappe','sudoku']));
