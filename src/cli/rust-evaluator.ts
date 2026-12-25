import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { platformProcess } from "./platform-process.js"

interface RustEvaluator {
  /** Installation directory name, for example `rust-evaluator-v0.8.0`. */
  readonly id: string
  readonly path: string
}

/** Locate the evaluator that runs compiled inputs. Throws when none is installed. */
export const locateRustEvaluator = (): RustEvaluator => {
  // Quint itself installs evaluators under QUINT_HOME when it is set.
  const quintDir = process.env["QUINT_HOME"] ?? join(homedir(), ".quint")
  if (!existsSync(quintDir)) {
    throw new Error(`Quint home directory not found: ${quintDir}`)
  }
  const preferredVersion = process.env["QUINT_EVALUATOR_VERSION"]
  const dirs = readdirSync(quintDir)
    .filter((dir) => dir.startsWith("rust-evaluator-"))
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }))
  if (dirs.length === 0) {
    throw new Error(
      `No Rust evaluator found in ${quintDir}. Run \`quint run\` once with --backend rust to download it.`
    )
  }
  const preferred = preferredVersion
    ? dirs.find((dir) => dir.includes(preferredVersion))
    : undefined
  const id = preferred ?? dirs[dirs.length - 1]
  const path = join(quintDir, id, platformProcess.executableName("quint_evaluator"))
  if (!existsSync(path)) {
    throw new Error(`Rust evaluator binary not found: ${path}`)
  }
  return { id, path }
}
