import spawn from "cross-spawn"
import { Effect, Schema } from "effect"

import { QuintError, QuintNotFoundError } from "./errors.js"
import { runManagedProcess } from "./managed-process.js"
import { platformProcess } from "./platform-process.js"
import type { PlatformProcessBoundary } from "./platform-process.js"
import type { TraceGenerationAdapter } from "./trace-adapter.js"
import { readTraceFiles } from "./trace-files.js"
import { resolveTraceGenerationPolicy } from "./trace-generation-policy.js"

export { buildRunArgs, buildTestArgs } from "./trace-generation-policy.js"

interface QuintProcessResult {
  readonly exitCode: number
  readonly stderr: string
}

interface QuintCliAdapterDeps {
  readonly runQuintProcess: (
    args: ReadonlyArray<string>,
    verbose: boolean,
    quintBin?: string | undefined
  ) => Effect.Effect<QuintProcessResult, QuintNotFoundError>
}

// eslint-disable-next-line functional/no-mixed-types -- process handles mix data fields and event methods.
interface QuintProcess<Stdout = { readonly resume: () => void }> {
  readonly pid: number | undefined
  readonly stdout: Stdout
  readonly stderr: {
    readonly on: (event: "data", listener: (chunk: Buffer) => void) => unknown
  }
  readonly on: {
    (event: "close", listener: (code: number | null) => void): unknown
    (event: "error", listener: (e: Error) => void): unknown
  }
}

type SpawnQuintProcess<Process> = (
  cmd: string,
  args: ReadonlyArray<string>,
  options: { readonly env: NodeJS.ProcessEnv; readonly detached: boolean }
) => Process

interface QuintOutput {
  readonly resume: () => void
  readonly on: (event: "data", listener: (chunk: Buffer) => void) => unknown
}

export const quintFailure = (command: string, { exitCode, stderr }: QuintProcessResult): QuintError =>
  new QuintError({
    message: stderr
      ? `${command} failed with exit code ${exitCode}:\n${stderr.trim()}`
      : `${command} failed with exit code ${exitCode}`,
    stderr,
    exitCode
  })

const QuintBinary = Schema.UndefinedOr(Schema.String.check(Schema.isNonEmpty()))

const spawnQuint: SpawnQuintProcess<QuintProcess<QuintOutput>> = (cmd, cmdArgs, options) => {
  const proc = spawn(cmd, [...cmdArgs], options)
  if (proc.stdout === null || proc.stderr === null) {
    throw new Error("Quint process was spawned without piped output")
  }
  return {
    pid: proc.pid,
    stdout: proc.stdout,
    stderr: proc.stderr,
    on: proc.on.bind(proc)
  }
}

/** The explicitly configured executable, or `undefined` for a PATH lookup. */
export const configuredQuintBinary = (
  quintBin: string | undefined,
  environment: NodeJS.ProcessEnv
): Effect.Effect<string | undefined, QuintNotFoundError> =>
  Schema.decodeUnknownEffect(QuintBinary)(quintBin ?? environment["QUINT_BIN"]).pipe(
    Effect.mapError((error) => new QuintNotFoundError({ message: `Invalid Quint executable configuration: ${error}` }))
  )

const makeQuintRunner = <Process extends QuintProcess<unknown>, Output>(
  spawnProcess: SpawnQuintProcess<Process>,
  processBoundary: PlatformProcessBoundary,
  getEnvironment: () => NodeJS.ProcessEnv,
  captureOutput: (process: Process) => () => Output
) =>
(
  args: ReadonlyArray<string>,
  verbose: boolean,
  quintBin?: string | undefined
): Effect.Effect<QuintProcessResult & Output, QuintNotFoundError> =>
  Effect.gen(function*() {
    const baseEnv = getEnvironment()
    const env = verbose ? { ...baseEnv, QUINT_VERBOSE: "true" } : baseEnv
    const configuredQuintBin = yield* configuredQuintBinary(quintBin, baseEnv)
    // Intentional extension over Rust: upstream selects only `quint.cmd`/`quint`.
    // TypeScript additionally supports an injected executable, QUINT_BIN, and an npx
    // fallback because JS consumers commonly pin tools through different package runners.
    // https://github.com/informalsystems/quint-connect/blob/4f018f54fc7dd4cef341d10111427bab59d3b307/connect/src/trace/generator/utils.rs#L3-L9
    const defaultQuintCommand = processBoundary.commandName("quint")
    const runAttempt = (cmd: string, cmdArgs: ReadonlyArray<string>) =>
      runManagedProcess({
        processBoundary,
        spawn: () => spawnProcess(cmd, cmdArgs, { env, detached: processBoundary.detached }),
        captureResult: (proc) => {
          let stderr = ""
          const output = captureOutput(proc)
          proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString()
          })
          return (exitCode) => ({ exitCode, stderr, ...output() })
        }
      })

    const primary = runAttempt(configuredQuintBin ?? defaultQuintCommand, [...args])
    return yield* primary.pipe(
      Effect.catchTag("ProcessStartError", (error) => {
        if (configuredQuintBin === undefined && error.code === "ENOENT") {
          console.warn(
            "[quint-connect] 'quint' not found on PATH, falling back to npx (slower). Install globally: npm i -g @informalsystems/quint"
          )
          return runAttempt(processBoundary.commandName("npx"), ["@informalsystems/quint", ...args])
        }
        return Effect.fail(error)
      }),
      Effect.mapError((error) => new QuintNotFoundError({ message: `Failed to start quint: ${error.message}` }))
    )
  })

const discardOutput = (process: QuintProcess) => {
  process.stdout.resume()
  return () => ({})
}

export const makeRunQuintProcess = (
  spawnProcess: SpawnQuintProcess<QuintProcess> = spawnQuint,
  processBoundary: PlatformProcessBoundary = platformProcess,
  getEnvironment: () => NodeJS.ProcessEnv = () => process.env
) => makeQuintRunner(spawnProcess, processBoundary, getEnvironment, discardOutput)

/** Run Quint and keep its standard output. */
export const runQuintForOutput = makeQuintRunner(
  spawnQuint,
  platformProcess,
  () => process.env,
  ({ stdout }) => {
    let text = ""
    stdout.on("data", (chunk) => {
      text += chunk.toString()
    })
    return () => ({ stdout: text })
  }
)

const runQuintProcess = makeRunQuintProcess()

export const makeQuintCliTraceAdapter = (
  deps: QuintCliAdapterDeps = { runQuintProcess }
): TraceGenerationAdapter => ({
  canGenerate: () => true,
  generate: (opts, outDir) =>
    Effect.gen(function*() {
      const policy = resolveTraceGenerationPolicy(opts)
      const args = yield* policy.buildCliArgs(outDir)
      const { exitCode, stderr } = yield* deps.runQuintProcess(args, opts.verbose === true, opts.quintBin)
      if (exitCode !== 0) {
        return yield* quintFailure(policy.command, { exitCode, stderr })
      }
      return yield* readTraceFiles(outDir)
    })
})

export const quintCliTraceAdapter: TraceGenerationAdapter = makeQuintCliTraceAdapter()
