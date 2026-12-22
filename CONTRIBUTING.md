# Contributing to track0

Thanks for helping. track0 is free and open source, and contributions of every size are welcome: bug reports, fixes, docs and features.

## Before you start

- For a bug, open an issue with the steps to reproduce it, what you expected and what happened.
- For a feature or a large change, open an issue first so we can agree on the approach before you spend time on it.

## Setting up

Follow [Getting Started](README.md#getting-started) in the README. You need Bun and a Postgres database (any local or hosted one).

## Making a change

1. Branch from `main` and keep each pull request to one change.
2. If you change the schema, run `bun run db:generate` and commit the migration. CI fails if a schema change has no migration.
3. Run `bunx ultracite fix` on the files you changed, then `bunx ultracite check`. Fix what it reports in the code, rather than with disable comments.
4. Run `bun run check-types`, and run the tests against a throwaway database whose name ends in `_test`: `TEST_DATABASE_URL=postgres://…/track0_test bun run test`. Each run deletes that database's data, so never point it at real data.
5. Add tests for what you changed, and screenshots in the pull request if it changes the UI.

## License of contributions

track0 is licensed under the [AGPL-3.0](LICENSE). By contributing, you agree that your contribution is licensed under the same license. There's no contributor license agreement to sign.
