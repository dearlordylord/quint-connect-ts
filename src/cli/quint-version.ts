import { Effect, Option, Schema } from "effect"
import { constants } from "node:fs"
import { access, readFile, realpath, stat } from "node:fs/promises"
import { basename, delimiter, dirname, join, resolve } from "node:path"

import type { QuintNotFoundError } from "./errors.js"
import { QuintError } from "./errors.js"
import { platformProcess } from "./platform-process.js"
import { configuredQuintBinary, quintFailure, runQuintForOutput } from "./quint-cli-adapter.js"

const QuintManifest = Schema.fromJsonString(Schema.Struct({
  name: Schema.Literal("@informalsystems/quint"),
  version: Schema.String.check(Schema.isNonEmpty())
}))

const attempt = <A>(operation: () => Promise<A>): Effect.Effect<Option.Option<A>> =>
  Effect.option(Effect.tryPromise(operation))

/** A directory also passes the X_OK check, because its search permission is the same bit. */
const isExecutableFile = (path: string): Effect.Effect<boolean> =>
  Effect.map(
    attempt(async () => {
      await access(path, constants.X_OK)
      return stat(path)
    }),
    Option.exists((info) => info.isFile())
  )

const findExecutable = (command: string): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function*() {
    const isPath = basename(command) !== command
    const pathVariable = process.env["PATH"] ?? ""
    // Splitting an empty string gives one empty entry, which would mean the current directory.
    const searchPath = pathVariable === ""
      ? []
      : pathVariable.split(delimiter).map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    // Windows looks in the current directory before PATH, and allows quoted PATH entries.
    const directories = process.platform === "win32" ? [process.cwd(), ...searchPath] : searchPath
    const candidates = isPath ? [resolve(command)] : directories.map((dir) => join(dir, command))
    for (const candidate of candidates) {
      if (yield* isExecutableFile(candidate)) {
        return Option.some(candidate)
      }
    }
    return Option.none()
  })

// Package managers install `quint` as a symlink to cli.js, or as a generated shim that
// names cli.js relative to its own directory.
const MAX_SHIM_BYTES = 65536
const SHIM_TARGET = /"(?:\$basedir|%~dp0|%dp0%)[\\/]*([^"]+[\\/]dist[\\/]src[\\/]cli\.js)"/g

const cliEntrypoints = (executable: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function*() {
    const target = yield* attempt(() => realpath(executable))
    if (Option.isSome(target) && basename(target.value) === "cli.js") {
      return [target.value]
    }
    const shim = yield* attempt(() => stat(executable)).pipe(
      Effect.flatMap((file) =>
        Option.isSome(file) && file.value.size <= MAX_SHIM_BYTES
          ? attempt(() => readFile(executable, "utf8"))
          : Effect.succeed(Option.none<string>())
      )
    )
    return Option.isNone(shim)
      ? []
      : Array.from(
        shim.value.matchAll(SHIM_TARGET),
        ([, path]) => resolve(dirname(executable), path.replaceAll("\\", "/"))
      )
  })

const installedVersion = (entrypoint: string): Effect.Effect<Option.Option<string>> =>
  attempt(() => readFile(resolve(dirname(entrypoint), "../../package.json"), "utf8")).pipe(
    Effect.map(Option.flatMap(Schema.decodeUnknownOption(QuintManifest))),
    Effect.map(Option.map(({ version }) => version))
  )

const readInstalledVersion = (command: string): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function*() {
    const executable = yield* findExecutable(command)
    if (Option.isNone(executable)) {
      return Option.none()
    }
    const versions = yield* Effect.forEach(yield* cliEntrypoints(executable.value), installedVersion)
    const [first] = versions
    return versions.length > 0 && versions.every((version) => Option.isSome(version))
        && new Set(versions.map(Option.getOrNull)).size === 1
      ? first
      : Option.none()
  })

/**
 * The version of the Quint CLI that a run with the same options would start.
 *
 * Reads the version from the installed package when the executable leads to it. An opaque
 * wrapper, such as a mise shim or an npx fallback, has to be asked with `quint --version`.
 */
export const resolveQuintVersion = (
  quintBin: string | undefined
): Effect.Effect<string, QuintError | QuintNotFoundError> =>
  Effect.gen(function*() {
    const configured = yield* configuredQuintBinary(quintBin, process.env)
    const installed = yield* readInstalledVersion(configured ?? platformProcess.commandName("quint"))
    if (Option.isSome(installed)) {
      return installed.value
    }
    const result = yield* runQuintForOutput(["--version"], false, quintBin)
    if (result.exitCode !== 0) {
      return yield* quintFailure("quint --version", result)
    }
    const version = result.stdout.trim()
    return version === ""
      ? yield* new QuintError({ message: "quint --version printed no version" })
      : version
  })
