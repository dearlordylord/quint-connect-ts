# @firfi/quint-connect

## 4.1.0

### Minor Changes

- bf902d6: Add `compiledCacheDir` (and the `QUINT_COMPILED_CACHE_DIR` default) to run mode. The first run compiles the spec with Quint, and later runs send the cached result straight to the Rust evaluator until the spec, a transitive import, a compile option, or the Quint version changes. A cached run uses the evaluator release that the selected Quint pins, and gives the same traces for a seed as an uncached Rust run. `compileEvaluatorInput` and, in the Effect API, `ensureCompiledEvaluatorInput` fill the cache ahead of time.

  Runs from a compiled input now fail when `maxSamples` (default 10000) is below `nTraces` (default 10) instead of returning fewer traces. An evaluator that exits before it reads its input no longer crashes the host process. These runs report an invariant violation as such, accept a seed equal to the one already stored in the input, look for evaluators under `QUINT_HOME`, and prefer evaluator `v0.10.0` over `v0.9.0` and a release over its prereleases. Traces list each variable once, which Quint 0.35.0 does not.

## 4.0.0

### Major Changes

- Use Effect 4 for stable releases. Runtime and peer dependencies accept `effect@^4.1.4`. Effect 3 projects must use version 2.x. Version 3 is skipped so the package major matches the Effect major.
- Require Node.js 22.19.0 or newer. Use Effect 4 schema codecs and services, with `@effect/vitest@^4.1.4` and Vitest 5.1.0.
- Develop and publish from `master`. Retire the `effect-4` branch and `effect4` prerelease channel. Include the trace-generation, replay, process-lifecycle, and package-validation fixes from the version 2 line.

## 2.1.1

### Patch Changes

- b30b551: Correct the bundled Effect 3 setup examples and pin compatible test tooling. Strengthen packed-consumer release checks with lossless huge-integer replay through both APIs and strict public TypeScript consumer validation.

## 2.1.0

### Minor Changes

- 6d994ac: Prepare the additive 2.1.0 Effect 3 release while preserving existing run-mode APIs across the vanilla, Effect, and Vitest entrypoints. Require Node.js 22+ for lossless evaluator decoding, add strict named-test generation and executable/backend precedence, localize replay error context, and manage Quint CLI and compiled-evaluator subprocesses with a shared cross-platform lifecycle.

## 2.0.1

### Patch Changes

- Improve trace replay error serialization for `Map` and `Set` values in state mismatch diagnostics.

## 2.0.0

### Major Changes

- Update `RunOptions.invariants` and `RunOptions.witnesses` to use the Quint CLI `--invariants` and `--witnesses` flags introduced for the Rust backend in Quint v0.31.0.

  This is a breaking runtime compatibility change for users running older Quint CLI versions that only support `--invariant` and `--witness`.

## 1.0.0

### Major Changes

- d8c0327: Make typed action dispatch the primary driver API.

  The public `Driver` shape is now action-map first and no longer exposes raw `step` dispatch. The simple `defineDriver(factory)` raw-mode overload and `pickFrom` export have been removed; define actions with per-field schemas and handlers instead.

## 0.8.2

### Patch Changes

- Fix zombie evaluator processes and seed patching for compiled input

  - Register `process.on("exit")` handlers in both `runEvaluatorDirect` and `runQuintProcess` to kill the evaluator process group on any exit (timeout, SIGKILL, OOM) — not just Effect fiber interrupt
  - Fix seed patching for compiled-input path: inject seed field when it's missing from the cached JSON instead of silently skipping
  - Add `warnZombieEvaluators()` at the start of `generateTraces` — warns if running `quint_evaluator` processes are detected

## 0.8.0

### Minor Changes

- c347238: Add `compiledInput` option for cached spec evaluation

  New `compiledInput` field on `RunOptions` accepts a path to a pre-compiled evaluator input JSON file. When provided and the file exists, `quint run`'s 15s+ parse/typecheck is skipped entirely — the compiled input is fed directly to the Rust evaluator via stdin pipe.

  Other changes:

  - Try `quint` directly before falling back to `npx @informalsystems/quint` (~3s faster when globally installed, logs warning on fallback)
  - Kill entire process group on cancellation (`detached: true` + `SIGKILL` to process group) to prevent zombie `quint_evaluator` processes
  - `QUINT_EVALUATOR_VERSION` env var to pin a specific evaluator version
  - `#bigint` ITF encoding for trace output compatibility with `@firfi/itf-trace-parser`

## 0.7.2

### Patch Changes

- 470c9cc: Don't force --seed when user doesn't specify one. Without --seed, quint uses fresh random seeds per sample, giving much better coverage for specs with many phase-guarded actions. The generated seed is still reported in error messages for reproducibility.
- 2e8f9ac: Always pass seed to quint for reproducible failures

## 0.7.1

### Patch Changes

- Update README: remove @effect/platform-node from install, update vitest helper examples

## 0.7.0

### Minor Changes

- Remove @effect/platform and @effect/platform-node dependencies, eliminating 23 transitive packages (cluster, rpc, sql, experimental, etc.)

  BREAKING CHANGES:

  - `quintTest` and `quintIt` now take the test function as the first argument:
    - `quintTest(test, name, opts)` instead of `quintTest(name, opts)`
    - `quintIt(it.effect, name, opts)` instead of `quintIt(name, opts)`
  - `quintRun` no longer requires `FileSystem | Path | CommandExecutor` in its Effect requirements type

  Other changes:

  - CLI subprocess handling rewritten to use Node.js APIs directly (child_process, fs/promises)
  - Added child process cleanup finalizer for interruption safety
  - Rust backend "step" action (no-op) now silently skipped in typed driver mode
  - Removed all unnecessary `Effect.scoped` wrappers

## 0.6.3

### Patch Changes

- a63d0c1: llm skills

## 0.6.2

### Patch Changes

- 58163a4: skills

## 0.6.1

### Patch Changes

- 2d86603: llm skills

## 0.6.0

### Minor Changes

- 91989ed: Remove onInit hook, dispatch step 0 as regular action (Rust quint-connect parity)

  BREAKING: `onInit` removed from Driver, defineDriver, and SimpleDriver. Step 0 is now dispatched as a regular action. With TS backend, step 0 is silently skipped when handler is missing. With Rust backend, define an init handler in your action map.

## 0.5.0

### Minor Changes

- 6a8841e: add init method

## 0.4.2

### Patch Changes

- ### Bug fixes

  - Handler throws in Simple API now wrapped in `TraceReplayError` with trace/step context (previously propagated as raw errors without `instanceof` support)

  ### Documentation

  - Document seed format requirement (must be big integer: decimal or hex)
  - Document `TraceReplayError` properties (`traceIndex`, `stepIndex`, `action`, `cause`)
  - Clarify `statePath` + `getState` interaction
  - Note Zod 4+ requirement in install instructions
  - Fix `driver` type in RunOptions table

## 0.4.1

### Patch Changes

- ### Bug fixes

  - Fix runtime crash when `config()` returns partial Config (e.g. only `statePath` without `nondetPath`)
  - QuintError message now includes quint's stderr output for better debugging

  ### Documentation

  - Document vitest helper import paths (`@firfi/quint-connect/vitest-simple`, `@firfi/quint-connect/vitest`)
  - Document error handling: exported error types, `instanceof` (Simple API), `catchTag` (Effect API)
  - Document additional exports across all entry points
  - Add Quint CLI prerequisite to requirements

## 0.4.0

### Minor Changes

- ### Bug fixes

  - Fix `instanceof` for `TraceReplayError` / `StateMismatchError` — errors are now thrown directly instead of wrapped by Effect
  - Strip `#meta` and `mbt::*` metadata keys from state before comparison
  - StateMismatchError includes expected/actual JSON in message
  - Init action error hints at known Quint TypeScript backend bug
  - Fix stale dist and tsbuildinfo in published package

  ### New features

  - New `@firfi/quint-connect/zod` entry point — re-exports `ITFBigInt`, `ITFSet`, `ITFMap`, `TraceCodec` from `@firfi/itf-trace-parser/zod`
  - New `@firfi/quint-connect/vitest-simple` entry point — `quintTest` helper without `@effect/vitest` dependency
  - `quintTest` and `quintIt` now return the run result
  - `effect`, `@effect/platform-node`, `zod`, `@effect/vitest` declared as optional peer dependencies

## 0.3.2

### Patch Changes

- Fix published package missing dist/ (0.3.0 and 0.3.1 were broken)
- Add dist/ existence check to prepublishOnly

## 0.3.1

### Patch Changes

- Fix stale dist artifacts in published package; clean dist before build

## 0.3.0

### Major Changes

- 7883c17: Replace Step-based driver interface with schema-based action dispatch via `defineDriver`.

  **Simple API:** `defineDriver(schema, factory)` — per-field Standard Schema picks (Zod, Valibot, ArkType). `defineDriver(factory)` — raw mode with `step` callback. `pickFrom(nondetPicks, key, schema)` for extracting typed picks in raw mode.

  **Effect API:** `defineDriver(schema, factory)` — per-field Effect Schema picks, returns `DriverFactory` directly.

  Both APIs provide compile-time enforced handler coverage and inferred pick types.

  **Breaking changes:**

  - Removed `pick()`, `pickAll()`, `decodeBigInt`, `decodeSet`, `decodeMap`, `decodeTuple`, `decodeList`, `decodeUnserializable` from simple API
  - Removed `pickFrom(step, key, schema)`, `pickAllFrom(step, struct)` from Effect API (replaced by action dispatch)
  - Removed `Step` type export from both entry points
  - `Driver` interface changed: `step(Step)` → `actions` map + optional `step(action, picks)`
  - `SimpleRunOptions.createDriver` → `SimpleRunOptions.driver`
  - `@standard-schema/spec` is now a dependency

## 0.2.2

### Patch Changes

- fbda75c: Add npm keywords: property-based-testing, state-machine

## 0.2.1

### Patch Changes

- Stop forcing `--backend typescript` by default — inherit quint CLI default (`rust`). This avoids a Quint bug where `--backend typescript` corrupts `mbt::actionTaken` for non-disjunctive step actions (all states show `"init"` instead of the actual action name).
- Add `statePath` integration test with nested state spec (`routingState` record variable).
- Document deterministic spec config (`nTraces: 1, maxSamples: 1`), `statePath` semantics, backend known issues, and missing RunOptions fields in README.
- Add `BUG_REPORT.md` with full root cause analysis and fix for the Quint TypeScript backend bug.

## 0.2.0

### Minor Changes

- Add 10 new features completing all non-blocked TODO items:

  - **Backend choice**: `backend` option (`"typescript" | "rust"`) on RunOptions
  - **Verbosity control**: `verbose` option passes QUINT_VERBOSE env var to quint subprocess
  - **Opt-in state comparison**: `getState` is now optional on Driver/SimpleDriver when stateCheck is omitted
  - **Concurrent trace replay**: `concurrency` option on QuintRunOptions/SimpleRunOptions for parallel trace replay via Effect fibers
  - **Typed nondet picks**: `pickAllFrom` (Effect) and `pickAll` (sync) for Schema-based batch pick extraction with auto ItfOption unwrapping
  - **Vitest integration**: new `@firfi/quint-connect/vitest` entry point with `quintTest` and `quintIt` helpers
  - **Trace persistence**: `traceDir` option to keep ITF files instead of auto-cleanup
  - **Invariant checking**: `invariants` option passes `--invariant` flags to quint run
  - **Witness reporting**: `witnesses` option passes `--witness` flags to quint run
  - **ADR-015 full compliance**: added `decodeTuple`, `decodeList`, `decodeUnserializable` sync decoders
  - **CI example**: GitHub Actions workflow template at `.github/workflows/mbt.yml`

## 0.1.2

### Patch Changes

- c90425d: Fix stdout pipe buffer deadlock when quint produces large output (e.g. many traces)
