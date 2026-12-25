import spawn from "cross-spawn"
import { Effect, Option } from "effect"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { cpus } from "node:os"

import { loadCachedCompiledInput } from "./compiled-evaluator-cache.js"
import type { CompileEvaluatorInputOptions, RunnableCompiledInput } from "./compiled-evaluator-cache.js"
import {
  decodeCompiledEvaluatorInput,
  makeRandomSeedHex,
  patchCompiledEvaluatorInput
} from "./compiled-evaluator-input.js"
import { normalizeEvaluatorOutput } from "./compiled-evaluator-output.js"
import { QuintError, QuintNotFoundError } from "./errors.js"
import { runManagedProcess } from "./managed-process.js"
import { platformProcess } from "./platform-process.js"
import type { PlatformProcessBoundary } from "./platform-process.js"
import type { RunGenerationOptions, TraceGenerationOptions } from "./run-options.js"
import { QUINT_CLI_MAX_STEPS } from "./run-options.js"
import { locateRustEvaluator } from "./rust-evaluator.js"
import type { TraceGenerationAdapter } from "./trace-adapter.js"
import { readTraceFiles, writeTraceFiles } from "./trace-files.js"
import {
  isCompiledCachePolicy,
  isCompiledEvaluatorPolicy,
  resolveTraceGenerationPolicy,
  validateSampleBudget,
  validateTraceGenerationConfiguration
} from "./trace-generation-policy.js"

interface EvaluatorResult {
  readonly stdout: string
  readonly exitCode: number
  readonly stderr: string
}

// eslint-disable-next-line functional/no-mixed-types -- process handles mix data fields and event methods.
interface EvaluatorProcess {
  readonly pid?: number | undefined
  readonly stdin: {
    readonly write: (input: string) => unknown
    readonly end: () => unknown
    readonly on: (event: "error", listener: (error: Error) => void) => unknown
  }
  readonly stdout: {
    readonly on: (event: "data", listener: (chunk: Buffer) => void) => unknown
  }
  readonly stderr: {
    readonly on: (event: "data", listener: (chunk: Buffer) => void) => unknown
  }
  readonly on: {
    (event: "close", listener: (code: number | null) => void): unknown
    (event: "error", listener: (error: Error) => void): unknown
  }
}

type SpawnEvaluatorProcess = (
  evaluatorPath: string,
  args: ReadonlyArray<string>,
  options: { readonly stdio: ["pipe", "pipe", "pipe"]; readonly detached: boolean }
) => EvaluatorProcess

interface CompiledEvaluatorAdapterDeps {
  readonly compiledInputExists: (path: string) => boolean
  readonly cpuCount: () => number
  readonly loadCachedInput: (
    opts: CompileEvaluatorInputOptions
  ) => Effect.Effect<RunnableCompiledInput, QuintError | QuintNotFoundError>
  readonly getEvaluatorPath: () => string
  readonly randomSeedHex: () => string
  readonly readCompiledInput: (path: string) => Effect.Effect<string, QuintError>
  readonly runEvaluator: (
    evaluatorPath: string,
    inputStr: string
  ) => Effect.Effect<EvaluatorResult, QuintNotFoundError>
}

export const makeRunEvaluatorProcess = (
  spawnProcess: SpawnEvaluatorProcess = (evaluatorPath, args, options) => {
    const proc = spawn(evaluatorPath, [...args], options)
    if (proc.stdin === null || proc.stdout === null || proc.stderr === null) {
      throw new Error("Rust evaluator was spawned without piped stdio")
    }
    return {
      pid: proc.pid,
      stdin: proc.stdin,
      stdout: proc.stdout,
      stderr: proc.stderr,
      on: proc.on.bind(proc)
    }
  },
  processBoundary: PlatformProcessBoundary = platformProcess
) =>
(
  evaluatorPath: string,
  inputStr: string
): Effect.Effect<EvaluatorResult, QuintNotFoundError> =>
  runManagedProcess({
    processBoundary,
    spawn: () =>
      spawnProcess(evaluatorPath, ["simulate-from-stdin"], {
        stdio: ["pipe", "pipe", "pipe"],
        detached: processBoundary.detached
      }),
    captureResult: (proc) => {
      let stdout = ""
      let stderr = ""
      // An evaluator that exits early breaks this pipe, and an unhandled stream error would
      // crash the host. The exit code and stderr then say what went wrong.
      proc.stdin.on("error", () => {})
      proc.stdin.write(inputStr)
      proc.stdin.end()
      proc.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      return (exitCode) => ({ stdout, exitCode, stderr })
    }
  }).pipe(
    Effect.mapError((error) => new QuintNotFoundError({ message: `Failed to start Rust evaluator: ${error.message}` }))
  )

const runEvaluatorDirect = makeRunEvaluatorProcess()

const defaultDeps: CompiledEvaluatorAdapterDeps = {
  compiledInputExists: existsSync,
  cpuCount: () => cpus().length,
  getEvaluatorPath: locateRustEvaluator,
  loadCachedInput: loadCachedCompiledInput,
  randomSeedHex: makeRandomSeedHex,
  readCompiledInput: (compiledInputPath) =>
    Effect.tryPromise({
      try: () => readFile(compiledInputPath, "utf-8"),
      catch: (e) => new QuintError({ message: `Failed to read compiled input: ${e}` })
    }),
  runEvaluator: runEvaluatorDirect
}

interface CompiledInputSource {
  readonly options: RunGenerationOptions
  readonly load: Effect.Effect<RunnableCompiledInput, QuintError | QuintNotFoundError>
}

const selectCompiledInput = (
  deps: CompiledEvaluatorAdapterDeps,
  opts: TraceGenerationOptions
): Option.Option<CompiledInputSource> => {
  const policy = resolveTraceGenerationPolicy(opts)
  if (isCompiledEvaluatorPolicy(policy) && deps.compiledInputExists(policy.options.compiledInput)) {
    return Option.some({
      options: policy.options,
      load: Effect.suspend(() => deps.readCompiledInput(policy.options.compiledInput)).pipe(
        Effect.flatMap(decodeCompiledEvaluatorInput),
        Effect.flatMap((input) =>
          Effect.try({
            try: () => ({ input, evaluatorPath: deps.getEvaluatorPath() }),
            catch: (e) => new QuintError({ message: `Failed to locate Rust evaluator: ${e}` })
          })
        )
      )
    })
  }
  if (isCompiledCachePolicy(policy)) {
    return Option.some({
      options: { ...policy.options, maxSteps: policy.options.maxSteps ?? QUINT_CLI_MAX_STEPS },
      load: Effect.suspend(() => deps.loadCachedInput({ ...policy.options, cacheDir: policy.options.compiledCacheDir }))
    })
  }
  return Option.none()
}

export const makeCompiledEvaluatorTraceAdapter = (
  deps: CompiledEvaluatorAdapterDeps = defaultDeps
): TraceGenerationAdapter => ({
  canGenerate: (opts) => Option.isSome(selectCompiledInput(deps, opts)),
  generate: (opts, outDir) =>
    Effect.gen(function*() {
      const source = selectCompiledInput(deps, opts)
      if (Option.isNone(source)) {
        return yield* new QuintError({ message: "Compiled evaluator generation requires a compiled input" })
      }
      const { load, options } = source.value
      yield* validateTraceGenerationConfiguration(options)
      yield* validateSampleBudget(options)
      const compiled = yield* load
      const { input, seedHex } = patchCompiledEvaluatorInput(
        compiled.input,
        options,
        deps.cpuCount(),
        deps.randomSeedHex()
      )
      console.error(`[quint-connect] seed: ${seedHex} (compiled-input path)`)
      const result = yield* deps.runEvaluator(compiled.evaluatorPath, input)
      if (result.exitCode !== 0) {
        return yield* new QuintError({
          message: `Rust evaluator failed with exit code ${result.exitCode}:\n${result.stderr}`,
          stderr: result.stderr,
          exitCode: result.exitCode
        })
      }

      const traces = yield* normalizeEvaluatorOutput(result.stdout)
      yield* writeTraceFiles(outDir, traces)
      return yield* readTraceFiles(outDir)
    })
})

export const compiledEvaluatorTraceAdapter: TraceGenerationAdapter = makeCompiledEvaluatorTraceAdapter()

export { decodeCompiledEvaluatorInput, patchCompiledEvaluatorInput } from "./compiled-evaluator-input.js"
export { normalizeEvaluatorOutput } from "./compiled-evaluator-output.js"
