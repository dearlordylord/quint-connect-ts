import { Array as Arr, Effect, Option, Order, Schema } from "effect"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, dirname, join, normalize, relative, resolve, sep } from "node:path"

import { QuintError } from "./errors.js"

const CACHE_FORMAT_VERSION = "v1"
const HASH_LENGTH = 16
const MAX_SLUG_LENGTH = 64

interface QntSourceFile {
  /** Path relative to the entry spec's directory, with `/` separators. */
  readonly path: string
  readonly content: Uint8Array
}

const AbsentFileError = Schema.Struct({ code: Schema.Literals(["ENOENT", "ENOTDIR"]) })

const readIfPresent = (path: string): Effect.Effect<Option.Option<Uint8Array>, QuintError> =>
  Effect.tryPromise({ try: () => readFile(path), catch: (cause) => cause }).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      Option.isSome(Schema.decodeUnknownOption(AbsentFileError)(cause))
        ? Effect.succeed(Option.none())
        : Effect.fail(new QuintError({ message: `Failed to read Quint source ${path}: ${cause}` }))
    )
  )

// Mirrors the Quint lexer: strings have no escapes and may span lines, block comments do not
// nest, and whichever token opens first wins. `from` is a keyword, so a string that follows it
// is always an import source. This holds for `import`, `export`, and instance declarations.
// Only a line feed ends a line comment. A lone carriage return does not.
const TOKEN = /\/\/[^\n]*|#![^\n]*|\/\*[\s\S]*?\*\/|"[^"]*"|[A-Za-z_][A-Za-z0-9_]*/g

const importSources = (source: string): ReadonlyArray<string> => {
  const tokens = Array.from(source.matchAll(TOKEN), ([token]) => token)
    .filter((token) => !/^(?:\/[/*]|#!)/.test(token))
  return tokens
    .filter((token, index) => token.startsWith("\"") && tokens[index - 1] === "from")
    .map((token) => token.slice(1, token.length - 1))
}

/** The files that an import in `path` can name. */
const importTargets = (path: string, content: Uint8Array): ReadonlyArray<string> =>
  importSources(new TextDecoder().decode(content)).flatMap((source) => {
    // Quint appends `.qnt` to every import source. Also follow a source that already has
    // the suffix, so that a Quint release that accepts it cannot cause a stale hit.
    const target = normalize(join(dirname(path), source))
    return target.endsWith(".qnt") ? [`${target}.qnt`, target] : [`${target}.qnt`]
  })

const byPath = Order.mapInput(Order.String, ({ path }: QntSourceFile) => path)

/**
 * Read the entry spec and every file it imports, directly or transitively.
 *
 * An import that resolves to no file is left out rather than reported. Quint owns that
 * diagnostic, and the file changes the closure as soon as it appears.
 */
export const collectQntImportClosure = (
  entrySpecPath: string
): Effect.Effect<ReadonlyArray<QntSourceFile>, QuintError> =>
  Effect.gen(function*() {
    const entry = resolve(entrySpecPath)
    const entryDir = dirname(entry)
    const readSource = (path: string) =>
      Effect.map(
        readIfPresent(path),
        Option.map((content) => ({
          file: { path: relative(entryDir, path).split(sep).join("/"), content },
          imports: importTargets(path, content)
        }))
      )
    let files: ReadonlyArray<QntSourceFile> = []
    let visited: ReadonlySet<string> = new Set([entry])
    let pending: ReadonlyArray<string> = [entry]
    while (pending.length > 0) {
      const sources = Arr.getSomes(yield* Effect.forEach(pending, readSource))
      const seen = visited
      pending = [...new Set(sources.flatMap(({ imports }) => imports))].filter((path) => !seen.has(path))
      visited = new Set([...seen, ...pending])
      files = [...files, ...sources.map(({ file }) => file)]
    }
    // Only an absent entry spec stops the walk before it collects a file.
    if (files.length === 0) {
      return yield* new QuintError({ message: `Quint spec not found: ${entrySpecPath}` })
    }
    return Arr.sort(files, byPath)
  })

interface CompiledInputKeyParts {
  readonly spec: string
  readonly closure: ReadonlyArray<QntSourceFile>
  readonly quintVersion: string
  readonly main?: string | undefined
  readonly init?: string | undefined
  readonly step?: string | undefined
  readonly invariants?: ReadonlyArray<string> | undefined
  readonly witnesses?: ReadonlyArray<string> | undefined
}

const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex")

/**
 * Everything that determines the compiled payload. Runtime options are patched in later. The
 * evaluator is not a part, because each Quint version pins the one release that it runs.
 */
export const computeCompiledInputKey = (
  parts: CompiledInputKeyParts
): { readonly hash: string; readonly entryName: string } => {
  const entry = basename(parts.spec)
  // JSON keeps the fields unambiguous: no value can run into its neighbour.
  const hash = sha256(JSON.stringify({
    format: CACHE_FORMAT_VERSION,
    quint: parts.quintVersion,
    entry,
    main: parts.main ?? null,
    init: parts.init ?? null,
    step: parts.step ?? null,
    invariants: [...parts.invariants ?? []].sort(),
    witnesses: [...parts.witnesses ?? []].sort(),
    mbt: true,
    files: parts.closure.map(({ content, path }) => [path, sha256(content)])
  })).slice(0, HASH_LENGTH)
  const slug = entry.replace(/\.qnt$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, MAX_SLUG_LENGTH)
  return { hash, entryName: `${slug}-${hash}` }
}
