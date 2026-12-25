import { Array as Arr, Effect, Order } from "effect"
import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { QuintError } from "./errors.js"
import { platformProcess } from "./platform-process.js"

/** Quint installs each evaluator release in its own directory, for example `rust-evaluator-v0.8.0`. */
export const EVALUATOR_DIRECTORY_PREFIX = "rust-evaluator-"

// Quint itself installs evaluators under QUINT_HOME when it is set.
const quintHome = (): string => process.env["QUINT_HOME"] ?? join(homedir(), ".quint")

/** Where Quint keeps the evaluator with this installation directory name. The file may not exist. */
export const rustEvaluatorPath = (directory: string): string =>
  join(quintHome(), directory, platformProcess.executableName("quint_evaluator"))

const VERSION = /^v(\d+)\.(\d+)\.(\d+)(-.+)?$/

/** A release outranks its prereleases, and any version outranks a name that is not one. */
const versionRank = (directory: string): ReadonlyArray<number> => {
  const match = VERSION.exec(directory.slice(EVALUATOR_DIRECTORY_PREFIX.length))
  if (match === null) {
    return [0]
  }
  const [, major, minor, patch, prerelease = ""] = match
  return [1, Number(major), Number(minor), Number(patch), prerelease === "" ? 1 : 0]
}

const byVersion = Order.combine(
  Order.mapInput(Order.Array(Order.Number), versionRank),
  Order.make<string>((left, right) => Order.Number(left.localeCompare(right, "en", { numeric: true }), 0))
)

const byLength = Order.mapInput(Order.Number, (name: string) => name.length)

const locateError = (reason: string): QuintError =>
  new QuintError({ message: `Failed to locate Rust evaluator: ${reason}` })

/**
 * Choose an evaluator for a `compiledInput` file, which does not say which one it was made for:
 * the one that QUINT_EVALUATOR_VERSION names, or else the newest. Fails when none is installed.
 */
export const locateRustEvaluator = (): Effect.Effect<string, QuintError> =>
  Effect.gen(function*() {
    const quintDir = quintHome()
    if (!existsSync(quintDir)) {
      return yield* locateError(`Quint home directory not found: ${quintDir}`)
    }
    const names = yield* Effect.try({
      try: () => readdirSync(quintDir),
      catch: (cause) => locateError(`Cannot read ${quintDir}: ${String(cause)}`)
    })
    const dirs = Arr.sort(names.filter((name) => name.startsWith(EVALUATOR_DIRECTORY_PREFIX)), byVersion)
    if (dirs.length === 0) {
      return yield* locateError(
        `No Rust evaluator found in ${quintDir}. Run \`quint run\` once with --backend rust to download it.`
      )
    }
    const preferredVersion = process.env["QUINT_EVALUATOR_VERSION"]
    // The shortest match is the closest one: v0.8.0 also occurs in the name of v0.8.0-rc.1.
    const [preferred = dirs[dirs.length - 1]] = preferredVersion
      ? Arr.sort(dirs.filter((dir) => dir.includes(preferredVersion)), byLength)
      : []
    const path = rustEvaluatorPath(preferred)
    if (!existsSync(path)) {
      return yield* locateError(`Rust evaluator binary not found: ${path}`)
    }
    return path
  })
