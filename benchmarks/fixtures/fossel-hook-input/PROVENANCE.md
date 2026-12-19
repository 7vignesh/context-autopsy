# Provenance

This fixture is derived from the public Fossel repository:

- Repository: https://github.com/7vignesh/fossel
- Revision: `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (tag `v2.3.2`)
- License: MIT (see `LICENSE.txt`)

`src/lib/hook.ts` and `src/cli.ts` are copied verbatim from that revision. One change was
made to `src/cli.ts` for static verification only: `runHookCommand` carries an `export` keyword
so an independent parser can inspect it. No logic was changed. The fixture is never executed,
and the source repository is never modified.
