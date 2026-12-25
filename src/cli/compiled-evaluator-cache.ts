import { Effect, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { readFile, rename } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { CompiledEvaluatorInput } from "./compiled-evaluator-input.js"
import { decodeCompiledEvaluatorInput } from "./compiled-evaluator-input.js"
import type { QuintNotFoundError } from "./errors.js"
import { QuintError } from "./errors.js"
import { appendNodeRequire } from "./node-options.js"
import { collectQntImportClosure, computeCompiledInputKey } from "./qnt-closure.js"
import { makeRunQuintProcess, quintFailure } from "./quint-cli-adapter.js"
import { resolveQuintVersion } from "./quint-version.js"
import type { RunOptions } from "./run-options.js"
import { locateRustEvaluator } from "./rust-evaluator.js"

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

interface CachedCompiledInput {
  readonly result: CompiledCacheResult
  readonly input: CompiledEvaluatorInput
}

const CAPTURE_PRELOAD = fileURLToPath(new URL("./capture-evaluator-input.cjs", import.meta.url))

const fileError = (label: string) => (cause: unknown): QuintError =>
  new QuintError({ message: `${label}: ${String(cause)}` })

/** Without these fields, the run options could not be patched in and would be ignored. */
const decodeCacheEntry = (content: string): Effect.Effect<CompiledEvaluatorInput, QuintError> =>
  decodeCompiledEvaluatorInput(content).pipe(
    Effect.filterOrFail(
      ({ runtime }) =>
        [runtime.nruns, runtime.nsteps, runtime.ntraces, runtime.nthreads].every((field) => field !== undefined),
      () => new QuintError({ message: "Compiled evaluator input lacks its runtime fields" })
    )
  )

const readCacheEntry = (path: string): Effect.Effect<CompiledEvaluatorInput, QuintError> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf-8"),
    catch: fileError(`Failed to read compiled input ${path}`)
  }).pipe(Effect.flatMap(decodeCacheEntry))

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
        const onSignal = (signal: NodeJS.Signals) => {
          remove()
          // Installing a listener disabled the default action. With no other listener left to
          // decide what the signal means, restore that action by signalling again.
          if (process.listenerCount(signal) === 0) {
            process.kill(process.pid, signal)
          }
        }
        mkdirSync(path, { recursive: true })
        process.once("exit", remove)
        process.once("SIGINT", onSignal)
        process.once("SIGTERM", onSignal)
        return { path, remove, onSignal }
      },
      catch: fileError("Failed to create the compiled cache directory")
    }),
    ({ onSignal, remove }) =>
      Effect.sync(() => {
        process.removeListener("exit", remove)
        process.removeListener("SIGINT", onSignal)
        process.removeListener("SIGTERM", onSignal)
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

const captureCompiledInput = (
  opts: CompileEvaluatorInputOptions,
  capturePath: string
): Effect.Effect<CompiledEvaluatorInput, QuintError | QuintNotFoundError> =>
  Effect.gen(function*() {
    const runQuint = makeRunQuintProcess(undefined, undefined, () => ({
      ...process.env,
      NODE_OPTIONS: appendNodeRequire(process.env["NODE_OPTIONS"], CAPTURE_PRELOAD),
      QUINT_CONNECT_CAPTURE_TMP: capturePath
    }))
    const result = yield* runQuint(buildCompileArgs(opts), opts.verbose === true, opts.quintBin)
    const captured = yield* Effect.option(readCacheEntry(capturePath))
    if (Option.isSome(captured)) {
      // Quint starts the evaluator only after the spec compiles. A failure after that point,
      // such as an invariant that the single sample violates, belongs to the real run.
      return captured.value
    }
    return yield* result.exitCode !== 0
      ? quintFailure("quint run", result)
      : new QuintError({
        message: "quint run succeeded, but no Rust evaluator input was captured. "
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

const locateEvaluator = Effect.try({
  try: locateRustEvaluator,
  catch: fileError("Failed to locate Rust evaluator")
})

export const loadCachedCompiledInput = (
  opts: CompileEvaluatorInputOptions
): Effect.Effect<CachedCompiledInput, QuintError | QuintNotFoundError> =>
  Effect.gen(function*() {
    const cacheDir = resolve(
      yield* Schema.decodeUnknownEffect(Schema.String.check(Schema.isNonEmpty()))(opts.cacheDir).pipe(
        Effect.mapError((error) => new QuintError({ message: `Invalid compiled cache directory: ${error}` }))
      )
    )
    const quintVersion = yield* resolveQuintVersion(opts.quintBin)
    const closure = yield* collectQntImportClosure(opts.spec)
    const keyFor = (evaluatorId: string, files: typeof closure) => {
      const { fileName, hash } = computeCompiledInputKey({ ...opts, quintVersion, evaluatorId, closure: files })
      return { hash, path: join(cacheDir, fileName) }
    }

    // Quint downloads a missing evaluator during the compile below, so its absence is a miss.
    const installed = yield* Effect.option(locateEvaluator)
    if (Option.isSome(installed)) {
      const { hash, path } = keyFor(installed.value.id, closure)
      // An unreadable or damaged entry is also a miss, and the compile replaces it.
      const cached = yield* Effect.option(readCacheEntry(path))
      if (Option.isSome(cached)) {
        return { result: { compiledInputPath: path, cacheHit: true, hash }, input: cached.value }
      }
    }

    return yield* Effect.scoped(Effect.gen(function*() {
      const directory = yield* acquireCaptureDirectory(cacheDir)
      const capturePath = join(directory.path, "input.json")
      const input = yield* captureCompiledInput(opts, capturePath)
      const evaluator = yield* locateEvaluator
      const { hash, path } = keyFor(evaluator.id, closure)
      // Quint read the sources after they were hashed. Publishing a payload from edited
      // sources under the old key would be a stale hit once the edit is reverted.
      if (keyFor(evaluator.id, yield* collectQntImportClosure(opts.spec)).hash !== hash) {
        return yield* new QuintError({ message: `${opts.spec} or one of its imports changed while Quint compiled it` })
      }
      yield* publish(capturePath, path)
      return { result: { compiledInputPath: path, cacheHit: false, hash }, input }
    }))
  })

/**
 * Return the compiled evaluator input for a spec, running Quint only when the spec, its
 * imports, the compile options, and the tool versions have no cached result.
 */
export const ensureCompiledEvaluatorInput = (
  opts: CompileEvaluatorInputOptions
): Effect.Effect<CompiledCacheResult, QuintError | QuintNotFoundError> =>
  Effect.map(loadCachedCompiledInput(opts), ({ result }) => result)
