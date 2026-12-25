import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { platformProcess } from "./platform-process.js"

/** Quint installs each evaluator release in its own directory, for example `rust-evaluator-v0.8.0`. */
export const EVALUATOR_DIRECTORY_PREFIX = "rust-evaluator-"

// Quint itself installs evaluators under QUINT_HOME when it is set.
const quintHome = (): string => process.env["QUINT_HOME"] ?? join(homedir(), ".quint")

/** Where Quint keeps the evaluator with this installation directory name. The file may not exist. */
export const rustEvaluatorPath = (directory: string): string =>
  join(quintHome(), directory, platformProcess.executableName("quint_evaluator"))

/**
 * Choose an evaluator for a `compiledInput` file, which does not say which one it was made for:
 * the one that QUINT_EVALUATOR_VERSION names, or else the newest. Throws when none is installed.
 */
export const locateRustEvaluator = (): string => {
  const quintDir = quintHome()
  if (!existsSync(quintDir)) {
    throw new Error(`Quint home directory not found: ${quintDir}`)
  }
  const preferredVersion = process.env["QUINT_EVALUATOR_VERSION"]
  const dirs = readdirSync(quintDir)
    .filter((dir) => dir.startsWith(EVALUATOR_DIRECTORY_PREFIX))
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }))
  if (dirs.length === 0) {
    throw new Error(
      `No Rust evaluator found in ${quintDir}. Run \`quint run\` once with --backend rust to download it.`
    )
  }
  const preferred = preferredVersion
    ? dirs.find((dir) => dir.includes(preferredVersion))
    : undefined
  const path = rustEvaluatorPath(preferred ?? dirs[dirs.length - 1])
  if (!existsSync(path)) {
    throw new Error(`Rust evaluator binary not found: ${path}`)
  }
  return path
}
