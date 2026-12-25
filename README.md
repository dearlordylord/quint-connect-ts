# @firfi/quint-connect

[![npm version][npm-badge]][npm-url]
[![CI][ci-badge]][ci-url]
[![Apache-2.0][apache-badge]][apache-url]

[npm-badge]: https://img.shields.io/npm/v/@firfi/quint-connect
[npm-url]: https://www.npmjs.com/package/@firfi/quint-connect
[ci-badge]: https://img.shields.io/github/actions/workflow/status/dearlordylord/quint-connect-ts/mbt.yml?branch=master&label=CI
[ci-url]: https://github.com/dearlordylord/quint-connect-ts/actions/workflows/mbt.yml
[apache-badge]: https://img.shields.io/badge/license-Apache%20License%202.0-blue
[apache-url]: https://github.com/dearlordylord/quint-connect-ts/blob/master/LICENSE

Model-based testing framework connecting [Quint](https://github.com/informalsystems/quint) specifications to TypeScript implementations. The TypeScript equivalent of [quint-connect](https://github.com/informalsystems/quint-connect) (Rust).

Generate ITF traces with `quint run --mbt` or a named `quint test`, then replay them through a driver you implement. Optionally compare the specification and implementation state after each step.

## Install

```sh
# Simple API (default):
pnpm add @firfi/quint-connect

# If using Zod ITF schemas (ITFBigInt, ITFSet, ITFMap) — requires Zod 4+:
pnpm add zod

# For Effect API:
pnpm add @firfi/quint-connect effect@^4.1.4

# For Effect vitest helper (quintIt):
pnpm add -D @effect/vitest@^4.1.4 vitest@5.1.0
```

Requirements: Node.js 22.19.0+, ESM (`"type": "module"` in package.json), and the [Quint CLI](https://github.com/informalsystems/quint). Version 4 requires Effect `^4.1.4`. For Effect 3, use `@firfi/quint-connect@^2`.

`master` is the Effect 4 development branch. The former `effect-4` branch and its prerelease channel are retired. See [the version 4 migration guide](docs/migrate-to-v4.md).

## Usage

Given a Quint spec `counter.qnt`:

```quint
module counter {
  var count: int
  action init = { count' = 0 }
  action Increment = {
    nondet amount = Set(1, 2, 3).oneOf()
    count' = count + amount
  }
  action step = any {
    Increment,
  }
}
```

Write a driver and run:

```ts
import { defineDriver, run, stateCheck } from "@firfi/quint-connect"
import { ITFBigInt } from "@firfi/quint-connect/zod"
import { z } from "zod"

const CounterState = z.object({ count: z.bigint() })

const result = await run({
  spec: "./counter.qnt",
  nTraces: 10,
  maxSteps: 20,
  seed: "1",
  driver: defineDriver(
    { init: {}, Increment: { amount: ITFBigInt } },
    () => {
      let count = 0n
      return {
        init: () => {},
        Increment: ({ amount }) => {       // amount: bigint — inferred from schema
          count += amount
        },
        getState: () => ({ count }),
      }
    }
  ),
  stateCheck: stateCheck(
    (raw) => CounterState.parse(raw),
    (spec, impl) => spec.count === impl.count,
  ),
})

console.log(result.tracesReplayed, result.seed)
```

Per-field pick schemas use [Standard Schema](https://github.com/standard-schema/standard-schema), which supports Zod, Valibot, ArkType, and other compatible libraries. ITF values (`{"#bigint":"5"}`) are automatically transformed to native types (`5n`) before schema validation.

Omit `stateCheck` to check only that the driver can execute the spec actions without crashing.

### ITF type mappings

All Quint values are automatically transformed from ITF encoding to native JS types before schema validation:

| Quint type | JS type | Schema |
|---|---|---|
| `int` | `bigint` | `ITFBigInt` / `z.bigint()` |
| `str` | `string` | `z.string()` |
| `bool` | `boolean` | `z.boolean()` |
| `Set(T)` | `Set<T>` | `ITFSet(inner)` / `z.set(inner)` |
| `T -> U` (Map) | `Map<K,V>` | `ITFMap(k, v)` / `z.map(k, v)` |
| `(T1, T2)` (Tuple) | `[T1, T2]` | `z.tuple([...])` |
| `{ field: T }` (Record) | `{ field: T }` | `z.object({ field: ... })` |

Quint `int` values become `bigint`, not `number`. Use `0n` literals and `z.bigint()` / `ITFBigInt`.

See [examples/counter/counter.test.ts](examples/counter/counter.test.ts) for a complete runnable vitest example.

### Effect API

For custom error channels, services, and resource management, import from `@firfi/quint-connect/effect`:

```ts
import { defineDriver, quintRun, stateCheck, ITFBigInt } from "@firfi/quint-connect/effect"
import { Effect, Schema } from "effect"

const CounterState = Schema.Struct({ count: ITFBigInt })

const result = await Effect.runPromise(
  quintRun({
    spec: "./counter.qnt",
    nTraces: 10,
    maxSteps: 20,
    seed: "1",
    driverFactory: defineDriver(
      { init: {}, Increment: { amount: ITFBigInt } },
      () => {
        let count = 0n
        return {
          init: () => Effect.void,
          Increment: ({ amount }) =>         // bigint — inferred from schema
            Effect.sync(() => {
              count += amount
            }),
          getState: () => Effect.succeed({ count }),
        }
      }
    ),
    stateCheck: stateCheck(
      (raw) => Schema.decodeUnknownEffect(CounterState)(raw).pipe(Effect.orDie),
      (spec, impl) => spec.count === impl.count,
    ),
  })
)

console.log(result.tracesReplayed, result.seed)
```

The library manages resources and Node.js services internally, so this example needs neither `Effect.scoped` nor `Effect.provide`.

Quint CLI and compiled-evaluator subprocesses share a scoped lifecycle. Normal completion removes exit and signal hooks. On interruption, `SIGINT`, `SIGTERM`, or parent exit, the library terminates the process group on POSIX or the process tree with `taskkill` on Windows before propagating the signal. Cancelled tests therefore clean up their evaluator processes.

Action-pick schemas and schemas passed to `ItfOption` must be service-free codecs. The driver API does not accept a layer for schema decoder services.

See [examples/counter/counter-effect.test.ts](examples/counter/counter-effect.test.ts) for a complete runnable vitest example.

### Vitest helpers

Simple API helper (no Effect dependency needed):

```ts
import { quintTest } from "@firfi/quint-connect/vitest-simple"
import { test } from "vitest"

quintTest(test, "my test", {
  spec: "./myspec.qnt",
  driver: myDriver,
})
```

Effect API helper (requires `@effect/vitest`):

```ts
import { quintIt } from "@firfi/quint-connect/vitest"
import { it } from "@effect/vitest"

quintIt(it.effect, "my test", {
  spec: "./myspec.qnt",
  driverFactory: myDriver,
})
```

Pass the test function from your own vitest/`@effect/vitest` instance as the first argument. This avoids instance collisions when your project and the library use different vitest versions. Both helpers accept a timeout as the optional fourth argument. The default is 30 seconds.

## API

### Simple API (`@firfi/quint-connect`)

- `defineDriver(schema, factory)`: define a typed driver with per-field Standard Schema picks. `schema` maps action names to `{ fieldName: StandardSchema }`. `factory` returns handlers with inferred pick types and optional `getState`/`config`. TypeScript reports an error if a handler is missing. Actions with no `nondet` picks use an empty schema: `{ Toggle: {} }`.
- `stateCheck(deserialize, compare)`: helper that infers the state type from `deserialize` and contextually types `compare`'s parameters. Needed because TypeScript cannot infer generic type parameters across sibling callbacks in an object literal.
- `run(opts)`: generate traces and replay them through a driver. Returns `Promise<{ tracesReplayed, seed }>`.

### Effect API (`@firfi/quint-connect/effect`)

- `defineDriver(schema, factory)`: define a driver with per-field Effect Schema picks. Same shape as simple API but handlers return `Effect`.
- `stateCheck(deserialize, compare)`: same as simple API but `deserialize` returns `Effect<S>`.
- `quintRun(opts)`: generate traces via `quint run --mbt` and replay them through a driver. Returns `Effect<{ tracesReplayed, seed }>`.
- `quintRunWithTraceGeneration(opts)`: run with an injected `TraceGeneration` service for testing without subprocesses or files.
- `generateTraces(opts)`: spawn quint and parse ITF traces without replaying.
- `ensureCompiledEvaluatorInput(opts)`: compile a spec into a cache directory, or find the earlier result. The simple API exports it as `compileEvaluatorInput(opts)`, which returns a promise. See [Compiled input cache](#compiled-input-cache).
- `ItfOption(schema)`: Effect Schema that decodes Quint's Option variant to `A | undefined`.
- `ITFBigInt`, `ITFSet(item)`, `ITFMap(key, value)`: ITF type schemas.

### `RunOptions`

Shared by `run`, `quintRun`, and `generateTraces`:

| Field | Type | Default | Description |
|---|---|---|---|
| `spec` | `string` | *required* | Path to the `.qnt` spec file |
| `generation` | `{ mode: "test", test: string }` | `{ mode: "run" }` | Generate replay traces from exactly one named Quint test instead of `quint run --mbt`. |
| `seed` | `string` | random | RNG seed for reproducible runs. Must be a big integer: decimal (`"42"`) or hex (`"0x138ff8c9"`). Also reads `QUINT_SEED` env var as fallback. When omitted, a random hex seed is generated and returned in `result.seed` for reproducibility. |
| `nTraces` | `number` | `10` | Run mode only: number of simulation traces to generate |
| `maxSteps` | `number` | quint default (`20`); with `compiledInput`: `10` | Run mode only: maximum steps per trace |
| `maxSamples` | `number` | run: `10000`; test: `10` | Run mode: maximum number of runs to simulate. Must be at least `nTraces`. Test mode: successful randomized test executions requested from Quint. |
| `init` | `string` | quint default | Run mode only: name of the init action |
| `step` | `string` | quint default | Run mode only: name of the step action |
| `main` | `string` | quint default | Name of the main module. Required when the `.qnt` file contains multiple modules. |
| `backend` | `"typescript" \| "rust"` | `QUINT_BACKEND`, then `"typescript"` | Simulation backend. TypeScript works out of the box; `"rust"` requires the Rust evaluator. A present `QUINT_BACKEND` must be exactly `typescript` or `rust`; malformed values fail before Quint starts. |
| `quintBin` | `string` | `QUINT_BIN`, then `quint` on `PATH` | Exact Quint executable path or command. An explicit value never falls back to `npx`, which is useful for pinned mise/Nix/toolchain installations. |
| `invariants` | `string[]` | — | Run mode only: invariant names to check during simulation |
| `witnesses` | `string[]` | — | Run mode only: witness names to report |
| `verbose` | `boolean` | `false` | Sets `QUINT_VERBOSE=true`. Quint logs detailed simulation output to stderr. |
| `traceDir` | `string` | temp dir | Directory to write ITF trace files. Files are kept after run. Inspect the generated traces to debug a failing test. |
| `compiledInput` | `string` | — | Run mode only: path to Quint's compiled Rust evaluator input. When present and readable, replay runs it on the evaluator that `QUINT_EVALUATOR_VERSION` names, or else on the newest one installed. |
| `compiledCacheDir` | `string` | `QUINT_COMPILED_CACHE_DIR` | Run mode only: directory that caches compiled Rust evaluator inputs. See [Compiled input cache](#compiled-input-cache). |

Named-test mode uses an escaped, anchored `quint test --match` expression, so only the requested test runs:

```ts
quintRun({
  ...options,
  generation: { mode: "test", test: "commitScenario" },
  maxSamples: 10,
})
```

`quint test` does not provide Quint's `--mbt` instrumentation. The selected Quint test must therefore store its replay action in the state as `{ tag: string, value: record }`; point the driver at that field with `config: () => ({ nondetPath: ["replayAction"] })`. Both generation modes use the same validated ITF and replay pipeline. Test mode accepts `maxSamples`; run-only fields such as `nTraces`, `maxSteps`, `init`, `step`, invariants, witnesses, `compiledInput`, and `compiledCacheDir` are excluded by the public TypeScript contract.

Executable selection is exact: `quintBin` overrides `QUINT_BIN`, which overrides `quint` on `PATH`. Only an unconfigured, missing PATH command falls back to `npx @informalsystems/quint`; an explicit missing executable fails without fallback. For backend selection, `backend` overrides `QUINT_BACKEND`, then defaults to `typescript`, and an invalid environment value fails before temporary files or subprocesses are created.

`run` additionally accepts:

| Field | Type | Description |
|---|---|---|
| `driver` | `() => SimpleDriver<State>` | Creates a fresh action-map driver per trace. Use `defineDriver` to create. |
| `stateCheck` | `stateCheck(deserialize, compare)` | Optional. Compare spec vs impl state after each step. Use `stateCheck()` helper for type inference. |

`quintRun` additionally accepts:

| Field | Type | Description |
|---|---|---|
| `driverFactory` | `{ create: () => Effect<Driver<S, E, R>> }` | Creates a fresh action-map driver per trace. Use `defineDriver` to create. |
| `stateCheck` | `stateCheck(deserialize, compare)` | Optional. Compare spec vs impl state after each step. Use `stateCheck()` helper for type inference. |

### Config

Drivers can optionally return a `Config` from `config()`:

| Field | Type | Default | Description |
|---|---|---|---|
| `statePath` | `string[]` | `[]` | Path to extract state subtree for `deserializeState`/`compareState` |
| `nondetPath` | `string[]` | `[]` | Nested path to a sum-type action encoding (Choreo-style specs) |

`statePath` scopes what `deserializeState` and `compareState` receive. If your Quint module wraps all state in a single record variable:

```quint
var routingState: { count: int }
```

Set `statePath: ["routingState"]` so that `deserializeState` receives `{ count: ... }` directly instead of `{ routingState: { count: ... }, "mbt::actionTaken": ..., ... }`.

When using `statePath`, both `deserializeState` and `getState` should work with the scoped state shape (e.g. `{ count }`, not `{ routingState: { count } }`).

### Init action handling

Step 0 (the init state) is processed like any other action, matching the Rust [quint-connect](https://github.com/informalsystems/quint-connect) behavior. The `mbt::actionTaken` field determines the action name.

With the Rust backend (`backend: "rust"`), init has an action name such as `"Init"`. Define it in your action map to dispatch it. If it is not mapped, replay fails with `TraceReplayError`; if it is mapped, state comparison runs at step 0 too.

With the TypeScript backend (default), some traces report an empty `mbt::actionTaken` at step 0; only that empty placeholder is skipped. If the trace reports a non-empty action such as `"init"`, define that action in your map or replay fails with `TraceReplayError`.

### Additional exports

`@firfi/quint-connect/effect` also exports: `ITFList`, `ITFTuple`, `ITFVariant`, `ITFUnserializable`, `ItfTrace`, `MbtMeta`, `UntypedTraceSchema`, `generateTraces`, `TraceGeneration`, `traceGenerationLayer`, `defaultConfig`.

`@firfi/quint-connect` also exports: `transformITFValue`, `defaultConfig`.

`@firfi/quint-connect/zod` also exports: `TraceCodec`.

### Error handling

The library exports typed error classes for programmatic error handling:

| Error | Trigger |
|---|---|
| `TraceReplayError` | Unknown action, handler failure, decode failure |
| `StateMismatchError` | `compareState` returns `false` |
| `QuintError` | `quint run` exits non-zero (includes stderr output) |
| `QuintNotFoundError` | `quint` CLI not found |
| `NoTracesError` | `quint run` produced no traces |

In the Simple API, use `instanceof`:

```ts
import { run, StateMismatchError, TraceReplayError } from "@firfi/quint-connect"

try {
  await run(opts)
} catch (e) {
  if (e instanceof StateMismatchError) {
    console.log(e.expected, e.actual, e.traceIndex, e.stepIndex)
  }
}
```

In the Effect API, use `catchTag`:

```ts
quintRun(opts).pipe(
  Effect.catchTag("StateMismatchError", (e) =>
    Effect.log(e.expected, e.actual)),
)
```

`StateMismatchError` has `traceIndex`, `stepIndex`, `expected`, `actual`. `TraceReplayError` has `traceIndex`, `stepIndex`, `action`, `cause`.

### Deterministic specs

For specs with no `nondet` picks (only one possible execution), use:

```ts
{ nTraces: 1, maxSamples: 1, maxSteps: N }
```

The default `nTraces` is 10, which would generate 10 identical traces for a deterministic spec.

### Backend

The default backend, `"typescript"`, requires no extra dependencies. Set `backend: "rust"` to use the more mature Rust evaluator, which requires a separate download.

Known issue: `--backend typescript` corrupts `mbt::actionTaken` for specs where the step action is a single body (not `any { ... }` with named disjuncts). All states will show `actionTaken: "init"` instead of the actual action name. This is a [Quint bug](https://github.com/informalsystems/quint) in the TypeScript simulator's `Context.shift()`, which does not reset metadata between steps. Specs using `any { ... }` are unaffected.

### Compiled input cache

Quint parses, typechecks, and flattens a spec on every run. For a spec with many imports this takes far longer than the simulation. Set `compiledCacheDir` to do that work once:

```ts
await run({
  spec: "specs/main.qnt",
  driver: myDriver,
  compiledCacheDir: ".quint-cache",
  nTraces: 8,
  maxSamples: 16,
  maxSteps: 20,
})
```

The first run compiles the spec and stores the result as `<spec>-<hash>.<evaluator>.json`. Later runs send the stored result straight to the Rust evaluator. Add the directory to `.gitignore`. You can keep it between CI runs and delete it at any time.

A new entry is compiled when any of these change:

- the spec or a file that it imports, directly or transitively;
- `main`, `init`, `step`, `invariants`, or `witnesses`;
- the version of Quint.

Changes to TypeScript code, `seed`, `nTraces`, `maxSamples`, and `maxSteps` reuse the entry. Old entries are not removed. The key contains the version number of Quint and not its files, so delete the cache if you modify an installed Quint.

The cache always runs on the Rust evaluator, whatever `QUINT_BACKEND` says:

- `compiledCacheDir` together with `backend: "typescript"` fails with `QuintError`. An explicit `backend: "typescript"` only switches off the `QUINT_COMPILED_CACHE_DIR` default.
- If `compiledInput` names an existing file, that file is used and the cache is not.
- Each Quint version pins one evaluator release. The cache runs that release, even when a newer one is installed. `QUINT_EVALUATOR_VERSION` has no effect here, because Quint does not read it. It applies only to `compiledInput`.
- The file name of an entry records the evaluator release and not its path, so you can restore the directory on another machine. The evaluator is looked up in `QUINT_HOME`, or in `~/.quint` when that is not set.
- If the evaluator is missing, the spec is compiled again, and Quint downloads the evaluator.
- If a wrapper gives Quint a different `QUINT_HOME`, set the same value for the tests. Otherwise every run compiles.

With `compiledCacheDir`, the defaults are those of an uncached run: `nTraces` is `10`, `maxSamples` is `10000`, and `maxSteps` is `20`. One seed gives the same traces as an uncached run with `backend: "rust"`. Every run simulates all `maxSamples`, so set a lower value for a fast test. The evaluator returns at most one trace per sample. With `compiledCacheDir` or `compiledInput`, `maxSamples` below `nTraces` therefore fails with `QuintError`. This includes the default of `10000`.

A cache hit does not start Quint when `quint` is installed by npm or pnpm. For other wrappers, such as mise shims or the `npx` fallback, each run asks `quint --version` first.

To fill the cache before the tests start, for example in a Vitest global setup, call `compileEvaluatorInput`:

```ts
import { compileEvaluatorInput } from "@firfi/quint-connect"

const { compiledInputPath, cacheHit, hash } = await compileEvaluatorInput({
  spec: "specs/main.qnt",
  cacheDir: ".quint-cache",
})
```

It accepts `spec`, `cacheDir`, `main`, `init`, `step`, `invariants`, `witnesses`, `quintBin`, and `verbose`. Workers that miss on the same key at the same time each compile the spec, and the entry stays valid.

A process that is killed with `SIGKILL` or `SIGHUP` during a compile can leave a `.tmp-*` directory in the cache. You can delete it when no compile is running.

## License

Apache-2.0
