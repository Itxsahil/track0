-- Runs once, when the dev database volume is first created.

-- Trigram indexes for fast fuzzy search on issue titles and descriptions.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Separate database for automated tests, so they never touch dev data.
CREATE DATABASE track0_test;
\connect track0_test
CREATE EXTENSION IF NOT EXISTS pg_trgm;
