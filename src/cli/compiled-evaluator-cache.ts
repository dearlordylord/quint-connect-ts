import { Effect, Option, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { readdir, readFile, rename } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { CompiledEvaluatorInput } from "./compiled-evaluator-input.js"
import type { QuintNotFoundError } from "./errors.js"
import { QuintError } from "./errors.js"
import { appendNodeRequire } from "./node-options.js"
import { signalSelf } from "./platform-process.js"
import { collectQntImportClosure, computeCompiledInputKey } from "./qnt-closure.js"
import { makeRunQuintProcess, quintFailure } from "./quint-cli-adapter.js"
import { resolveQuintVersion } from "./quint-version.js"
import type { RunOptions } from "./run-options.js"
import { EVALUATOR_DIRECTORY_PREFIX, rustEvaluatorPath } from "./rust-evaluator.js"

/** The options that Quint compiles into the evaluator input, and where to keep the result. */
export interface CompileEvaluatorInputOptions
  extends Pick<RunOptions, "spec" | "main" | "init" | "step" | "invariants" | "witnesses" | "quintBin" | "verbose">
{
  readonly cacheDir: string
}

export interface CompiledCacheResult {
  readonly compiledInputPath: string
  readonly cacheHit: boolean
  readonly hash: string
}

/** A compiled input and the evaluator that understands it. The format differs between releases. */
export interface RunnableCompiledInput {
  readonly input: CompiledEvaluatorInput
  readonly evaluatorPath: string
}

interface CachedCompiledInput extends RunnableCompiledInput {
  readonly result: CompiledCacheResult
}

const CAPTURE_PRELOAD = fileURLToPath(new URL("./capture-evaluator-input.cjs", import.meta.url))

const fileError = (label: string) => (cause: unknown): QuintError =>
  new QuintError({ message: `${label}: ${String(cause)}` })

const NonEmptyText = Schema.String.check(Schema.isNonEmpty())

/** Without the spec nothing can run, and without the other fields the run options would be ignored. */
const CacheEntryRuntime = Schema.fromJsonString(Schema.Struct({
  parsed: Schema.Record(Schema.String, Schema.Unknown),
  nruns: Schema.Number,
  nsteps: Schema.Number,
  ntraces: Schema.Number,
  nthreads: Schema.Number
}))

const decodeCacheEntry = (source: string): Effect.Effect<CompiledEvaluatorInput, QuintError> =>
  Schema.decodeUnknownEffect(CacheEntryRuntime)(source).pipe(
    Effect.map((runtime) => ({ source, runtime })),
    Effect.mapError((error) => new QuintError({ message: `Invalid compiled evaluator input: ${error}` }))
  )

const readText = (path: string): Effect.Effect<string, QuintError> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf-8"),
    catch: fileError(`Failed to read ${path}`)
  })

const readCacheEntry = (path: string): Effect.Effect<CompiledEvaluatorInput, QuintError> =>
  Effect.flatMap(readText(path), decodeCacheEntry)

const ENTRY_SUFFIX = ".json"

/**
 * Find a usable entry and its evaluator. The file name records the installation directory of
 * the evaluator that Quint ran, and not its path, so an entry also works on another machine.
 */
const findCacheEntry = (
  cacheDir: string,
  entryName: string
): Effect.Effect<Option.Option<RunnableCompiledInput & { readonly path: string }>> =>
  Effect.gen(function*() {
    const names = yield* Effect.orElseSucceed(Effect.tryPromise(() => readdir(cacheDir)), () => [])
    for (const name of names) {
      if (!name.startsWith(`${entryName}.${EVALUATOR_DIRECTORY_PREFIX}`) || !name.endsWith(ENTRY_SUFFIX)) {
        continue
      }
      const evaluatorPath = rustEvaluatorPath(name.slice(entryName.length + 1, -ENTRY_SUFFIX.length))
      // Quint downloads a missing evaluator when it compiles, so its absence is a miss. So is
      // an unreadable or damaged entry, which the compile replaces.
      if (existsSync(evaluatorPath)) {
        const path = join(cacheDir, name)
        const input = yield* Effect.option(readCacheEntry(path))
        if (Option.isSome(input)) {
          return Option.some({ path, input: input.value, evaluatorPath })
        }
      }
    }
    return Option.none()
  })

/**
 * A private directory for one capture. It is removed on every exit path, including a signal
 * that kills this process before Effect finalizers can run. Once the directory is gone, a
 * Quint process that is still shutting down cannot leave a file behind.
 */
const acquireCaptureDirectory = (cacheDir: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const path = join(cacheDir, `.tmp-${process.pid}-${randomUUID()}`)
        const remove = () => rmSync(path, { recursive: true, force: true, maxRetries: 3 })
        const cleanupListeners = () => {
          process.removeListener("exit", remove)
          process.removeListener("SIGINT", onSignal)
          process.removeListener("SIGTERM", onSignal)
        }
        const onSignal = (signal: NodeJS.Signals) => {
          cleanupListeners()
          remove()
          // Installing a listener disabled the default action. With no other listener left to
          // decide what the signal means, restore that action by signalling again.
          if (process.listenerCount(signal) === 0) {
            signalSelf(signal)
          }
        }
        mkdirSync(path, { recursive: true })
        process.once("exit", remove)
        process.once("SIGINT", onSignal)
        process.once("SIGTERM", onSignal)
        return { path, remove, cleanupListeners }
      },
      catch: fileError("Failed to create the compiled cache directory")
    }),
    ({ cleanupListeners, remove }) =>
      Effect.sync(() => {
        cleanupListeners()
        remove()
      })
  )

const buildCompileArgs = (opts: CompileEvaluatorInputOptions): ReadonlyArray<string> => [
  "run",
  opts.spec,
  "--mbt",
  "--backend",
  "rust",
  "--n-traces",
  "1",
  "--max-samples",
  "1",
  "--max-steps",
  "1",
  "--n-threads",
  "2",
  "--verbosity",
  "0",
  // Any fixed seed makes the captured payload reproducible. The real one is patched in later.
  "--seed",
  "1",
  ...(opts.init !== undefined ? ["--init", opts.init] : []),
  ...(opts.step !== undefined ? ["--step", opts.step] : []),
  ...(opts.main !== undefined ? ["--main", opts.main] : []),
  // Sorted like the cache key, so that equal keys mean equal payloads.
  ...(opts.invariants?.length ? ["--invariants", ...[...opts.invariants].sort()] : []),
  ...(opts.witnesses?.length ? ["--witnesses", ...[...opts.witnesses].sort()] : [])
]

const readCapturedEvaluatorPath = (path: string): Effect.Effect<string, QuintError> =>
  Effect.flatMap(readText(path), (content) =>
    Schema.decodeUnknownEffect(NonEmptyText)(content.trim()).pipe(
      Effect.mapError((error) => new QuintError({ message: `Invalid captured evaluator path: ${error}` }))
    ))

const captureCompiledInput = (
  opts: CompileEvaluatorInputOptions,
  capturePath: string
): Effect.Effect<RunnableCompiledInput, QuintError | QuintNotFoundError> =>
  Effect.gen(function*() {
    const runQuint = makeRunQuintProcess(undefined, undefined, () => ({
      ...process.env,
      NODE_OPTIONS: appendNodeRequire(process.env["NODE_OPTIONS"], CAPTURE_PRELOAD),
      QUINT_CONNECT_CAPTURE_TMP: capturePath
    }))
    const result = yield* runQuint(buildCompileArgs(opts), opts.verbose === true, opts.quintBin)
    const captured = yield* Effect.result(Effect.all({
      input: readCacheEntry(capturePath),
      evaluatorPath: readCapturedEvaluatorPath(`${capturePath}.evaluator`)
    }))
    if (Result.isSuccess(captured)) {
      // Quint starts the evaluator only after the spec compiles. A failure after that point,
      // such as an invariant that the single sample violates, belongs to the real run.
      return captured.success
    }
    if (result.exitCode !== 0) {
      return yield* quintFailure("quint run", result)
    }
    return yield* new QuintError({
      message: existsSync(capturePath)
        ? captured.failure.message
        : "quint run succeeded, but no Rust evaluator input was captured. "
          + "compiledCacheDir needs a Quint CLI that runs on Node.js and supports --backend rust.",
      stderr: result.stderr
    })
  })

/** Move a finished capture into place. Any number of workers may publish the same entry. */
const publish = (capturePath: string, cachePath: string): Effect.Effect<void, QuintError> =>
  Effect.tryPromise({
    try: () => rename(capturePath, cachePath),
    catch: fileError(`Failed to write compiled input ${cachePath}`)
  }).pipe(
    // Windows refuses to replace a file that another worker has open. That worker's copy
    // has the same key, so it serves equally well.
    Effect.catch((error) => readCacheEntry(cachePath).pipe(Effect.asVoid, Effect.mapError(() => error)))
  )

export const loadCachedCompiledInput = (
  opts: CompileEvaluatorInputOptions
): Effect.Effect<CachedCompiledInput, QuintError | QuintNotFoundError> =>
  Effect.gen(function*() {
    const cacheDir = resolve(
      yield* Schema.decodeUnknownEffect(NonEmptyText)(opts.cacheDir).pipe(
        Effect.mapError((error) => new QuintError({ message: `Invalid compiled cache directory: ${error}` }))
      )
    )
    const quintVersion = yield* resolveQuintVersion(opts.quintBin)
    const computeKey = Effect.map(
      collectQntImportClosure(opts.spec),
      (closure) => computeCompiledInputKey({ ...opts, quintVersion, closure })
    )
    const { entryName, hash } = yield* computeKey

    const cached = yield* findCacheEntry(cacheDir, entryName)
    if (Option.isSome(cached)) {
      const { evaluatorPath, input, path } = cached.value
      return { result: { compiledInputPath: path, cacheHit: true, hash }, input, evaluatorPath }
    }

    return yield* Effect.scoped(Effect.gen(function*() {
      const directory = yield* acquireCaptureDirectory(cacheDir)
      const capturePath = join(directory.path, "input.json")
      const { evaluatorPath, input } = yield* captureCompiledInput(opts, capturePath)
      // Quint read the sources after they were hashed. Publishing a payload from edited
      // sources under the old key would be a stale hit once the edit is reverted.
      if ((yield* computeKey).hash !== hash) {
        return yield* new QuintError({ message: `${opts.spec} or one of its imports changed while Quint compiled it` })
      }
      const path = join(cacheDir, `${entryName}.${basename(dirname(evaluatorPath))}${ENTRY_SUFFIX}`)
      yield* publish(capturePath, path)
      return { result: { compiledInputPath: path, cacheHit: false, hash }, input, evaluatorPath }
    }))
  })

/**
 * Return the compiled evaluator input for a spec, running Quint only when the spec, its
 * imports, the compile options, and the Quint version have no cached result.
 */
export const ensureCompiledEvaluatorInput = (
  opts: CompileEvaluatorInputOptions
): Effect.Effect<CompiledCacheResult, QuintError | QuintNotFoundError> =>
  Effect.map(loadCachedCompiledInput(opts), ({ result }) => result)
