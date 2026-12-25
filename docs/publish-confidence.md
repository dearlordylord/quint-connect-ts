# Publish confidence

Release checks cover the source code and the package installed by consumers.

## Required checks

`pnpm run ci` runs unit tests and static analysis. Its package-contract test checks export declarations, `bin.intent = "bin/intent.js"`, and the supported Node.js and Effect versions. Unit tests cover executable precedence, process and resource cleanup, typed replay errors, and lossless ITF decoding using fakes or in-memory traces.

`pnpm test:packed-consumer` installs and tests a package tarball in a temporary consumer project. It:

- verifies the repository-pinned Quint 0.35.1 CLI and builds the package;
- creates the current-version tarball with `pnpm pack`;
- validates exports and the CLI bin against the files actually present in that tarball;
- installs the tarball with pnpm's prefer-offline mode in a fresh temporary project;
- imports the default, Effect, Vitest, and Vitest Simple entrypoints without Zod installed;
- verifies the installed manifest has the expected package version and exact parser dependency;
- runs a huge integer through one real trace and state check via the explicit local `quintBin` and an Effect release satisfying `^4.1.4`;
- when a Rust evaluator is installed, replays the same integer through `compiledCacheDir` and checks the cache hit, and otherwise prints that this check was skipped;
- checks that the installed `@firfi/quint-connect`, its parser dependency, and the consumer resolve to one compatible Effect runtime without a peer override;
- executes the packed `intent` bin and verifies its expected missing-optional-tool diagnostic;
- installs Zod only after the Effect-only check, then runs the default/simple API through a real Zod-decoded trace;
- strictly typechecks representative public simple and Effect API consumers against the installed tarball; and
- removes the temporary project and tarball even when a check fails.

The packed test leaves release state unchanged. It validates the tarball without registry publication, `npx`, network fallback for Quint, temporary Changesets versioning, or `npm publish --dry-run`.

The temporary consumer exempts the published parser dependency from pnpm's minimum-release-age policy. Effect uses the manifest's supported range. Set `PACKED_CONSUMER_EFFECT=4.1.4` to check the minimum supported version. The prefer-offline install may fetch registry metadata and compatible releases that are absent from the local cache.

## CI policy

Node 22 packed-consumer jobs run after `pnpm run ci` on every push to `master` and every pull request targeting it. They test Effect `4.1.4` and the supported range `^4.1.4`. Both must pass before publication.

Bun 1.3.14 runs the same checks weekly and on manual workflow dispatch, building its own tarball from the package source. These jobs cover consumers that use Bun. They run outside pull-request CI because installing another runtime and testing its behavior adds cost and another source of failures.

Before publishing, both `pnpm run ci` and the Node packed-consumer smoke must pass; `prepublishOnly` runs both. For releases whose advertised workload depends on Bun, also require a recent successful scheduled Bun job or manually dispatch the workflow before publishing.

See [the release procedure](releasing.md) for version 4 publication and registry verification.
