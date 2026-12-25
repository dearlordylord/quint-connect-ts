import { ConfigProvider, Effect, Fiber } from "effect"
import { execFileSync, spawn } from "node:child_process"
import * as fs from "node:fs"
import type * as fsPromises from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { makeCompiledEvaluatorTraceAdapter, makeRunEvaluatorProcess } from "../src/cli/compiled-evaluator-adapter.js"
import { ensureCompiledEvaluatorInput, loadCachedCompiledInput } from "../src/cli/compiled-evaluator-cache.js"
import type { CompileEvaluatorInputOptions } from "../src/cli/compiled-evaluator-cache.js"
import { decodeCompiledEvaluatorInput } from "../src/cli/compiled-evaluator-input.js"
import { appendNodeRequire } from "../src/cli/node-options.js"
import { platformProcess } from "../src/cli/platform-process.js"
import { collectQntImportClosure } from "../src/cli/qnt-closure.js"
import { resolveQuintVersion } from "../src/cli/quint-version.js"
import type { TraceGenerationOptions } from "../src/cli/run-options.js"
import { locateRustEvaluator } from "../src/cli/rust-evaluator.js"
import { resolveTraceGenerationOptions } from "../src/cli/trace-generation-policy.js"
import { compileEvaluatorInput } from "../src/index.js"

const fileSystem = vi.hoisted((): { beforeRename: ((target: string) => void) | undefined } => ({
  beforeRename: undefined
}))
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof fsPromises>()
  return {
    ...original,
    rename: async (from: string, to: string) => {
      fileSystem.beforeRename?.(to)
      return original.rename(from, to)
    }
  }
})

const fixtures = path.resolve(import.meta.dirname, "fixtures")
const isWindows = process.platform === "win32"

// Each compile starts several Node processes, which is slow on Windows CI.
vi.setConfig({ testTimeout: 60_000 })

let root: string
let log: string
let evaluatorStore: string
let evaluatorBinary: string

const write = (name: string, content: string): string => {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

/** An executable wrapper around the fake CLI, in the form that the platform can start. */
const writeFakeQuint = (): string => {
  const script = path.join(fixtures, "fake-quint.mjs")
  if (isWindows) {
    return write("bin/quint.cmd", `@"${process.execPath}" "${script}" %*\r\n`)
  }
  const file = write("bin/quint", `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  fs.chmodSync(file, 0o755)
  return file
}

const evaluatorPath = (version: string, home = "home"): string =>
  path.join(root, home, `rust-evaluator-${version}`, platformProcess.executableName("quint_evaluator"))

/** Node.js under the evaluator's name. A hard link avoids copying the large Windows binary each time. */
const installEvaluator = (version: string) => {
  const file = evaluatorPath(version)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const install = isWindows ? fs.linkSync : fs.symlinkSync
  install(evaluatorBinary, file)
}

/** The arguments of each Quint start. */
const quintCalls = (): ReadonlyArray<unknown> =>
  fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line): unknown => JSON.parse(line))
    : []

const quintStarts = (): number => quintCalls().length

const cacheFiles = (): ReadonlyArray<string> => {
  const dir = path.join(root, "cache dir")
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

const compileOptions = (overrides: Partial<CompileEvaluatorInputOptions> = {}): CompileEvaluatorInputOptions => ({
  spec: path.join(root, "main.qnt"),
  cacheDir: path.join(root, "cache dir"),
  quintBin: path.join(root, "bin", isWindows ? "quint.cmd" : "quint"),
  ...overrides
})

const compile = (overrides: Partial<CompileEvaluatorInputOptions> = {}) =>
  Effect.runPromise(ensureCompiledEvaluatorInput(compileOptions(overrides)))

/** Whether the lookup hit, and the evaluator that the run then starts. */
const load = async () => {
  const { evaluatorPath: evaluator, result } = await Effect.runPromise(loadCachedCompiledInput(compileOptions()))
  return { cacheHit: result.cacheHit, evaluator }
}

beforeAll(() => {
  evaluatorStore = fs.mkdtempSync(path.join(os.tmpdir(), "qc-evaluator-"))
  evaluatorBinary = isWindows ? path.join(evaluatorStore, "node.exe") : process.execPath
  if (isWindows) {
    fs.copyFileSync(process.execPath, evaluatorBinary)
  }
})

afterAll(() => fs.rmSync(evaluatorStore, { recursive: true, force: true, maxRetries: 10 }))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "qc compiled cache "))
  log = path.join(root, "quint.log")
  writeFakeQuint()
  installEvaluator("v1.0.0")
  write("main.qnt", "module main {\n  import mid.* from \"./lib/mid\"\n}\n")
  write("lib/mid.qnt", "module mid {\n  import leaf(N = 1).* from \"../leaf\"\n}\n")
  write("leaf.qnt", "module leaf { const N: int }\n")
  vi.stubEnv("QUINT_HOME", path.join(root, "home"))
  vi.stubEnv("QUINT_EVALUATOR_VERSION", undefined)
  vi.stubEnv("FAKE_QUINT_LOG", log)
  vi.stubEnv("FAKE_QUINT_EVALUATOR_BINARY", evaluatorBinary)
})

afterEach(() => {
  fileSystem.beforeRename = undefined
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

describe("Quint import closure", () => {
  const closureOf = async (entry: string) =>
    (await Effect.runPromise(collectQntImportClosure(path.join(root, entry)))).map((file) => file.path)

  it("follows imports, instances, and exports through nested directories", async () => {
    write("main.qnt", "module main {\n  import mid.* from \"./lib/mid\"\n  export other from\n    \"./other\"\n}\n")
    write("other.qnt", "module other {}")

    expect(await closureOf("main.qnt")).toEqual(["leaf.qnt", "lib/mid.qnt", "main.qnt", "other.qnt"])
  })

  it("accepts an import source that already has the .qnt suffix", async () => {
    write("main.qnt", "module main { import leaf.* from \"./leaf.qnt\" }")

    expect(await closureOf("main.qnt")).toEqual(["leaf.qnt", "main.qnt"])
  })

  it("ignores commented imports without losing the ones around them", async () => {
    for (const name of ["line", "doc", "block", "real", "afterString"]) {
      write(`${name}.qnt`, `module ${name} {}`)
    }
    write(
      "main.qnt",
      [
        "module main {",
        "  // import line.* from \"./line\" /* not a block comment",
        "  /// a stray quote \" and import doc.* from \"./doc\"",
        "  /* import block.* from \"./block\"",
        "     // still the same comment */",
        "  import real.* from /* why */ \"./real\"",
        "  val url = \"https://example.com /* \"",
        "  import afterString.* from \"./afterString\"",
        "}"
      ].join("\r\n")
    )

    expect(await closureOf("main.qnt")).toEqual(["afterString.qnt", "main.qnt", "real.qnt"])
  })

  it("does not end a line comment at a lone carriage return", async () => {
    write("main.qnt", "module main {\n  // note\rimport leaf.* from \"./leaf\"\n}\n")

    expect(await closureOf("main.qnt")).toEqual(["main.qnt"])
  })

  it("terminates on import cycles", async () => {
    write("leaf.qnt", "module leaf { import main.* from \"./main\" }")

    expect(await closureOf("main.qnt")).toEqual(["leaf.qnt", "lib/mid.qnt", "main.qnt"])
  })

  it("orders files by code unit, whatever the locale", async () => {
    write("main.qnt", "module main { import a.* from \"./a\" import B.* from \"./B\" }")
    write("a.qnt", "module a {}")
    write("B.qnt", "module B {}")

    expect(await closureOf("main.qnt")).toEqual(["B.qnt", "a.qnt", "main.qnt"])
  })

  it("reports a missing entry spec", async () => {
    await expect(closureOf("absent.qnt")).rejects.toThrow("Quint spec not found")
  })
})

describe("compiled input cache", () => {
  it("compiles once, then serves the entry without starting Quint", async () => {
    const first = await compile()
    const second = await compile()

    expect(first.cacheHit).toBe(false)
    expect(second).toEqual({ ...first, cacheHit: true })
    expect(path.basename(first.compiledInputPath)).toBe(`main-${first.hash}.rust-evaluator-v1.0.0.json`)
    expect(first.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(quintStarts()).toBe(1)
    expect(cacheFiles()).toEqual([path.basename(first.compiledInputPath)])
  })

  it("stores a multi-write payload above 5 MB byte for byte", async () => {
    const { compiledInputPath } = await compile()

    const filler = "é".repeat(3 * 1024 * 1024)
    const expected =
      `{"parsed":{},"nruns":1,"nsteps":1,"ntraces":1,"nthreads":1,"filler":"${filler}","huge":9007199254740993,"seed":1}`
    expect(fs.readFileSync(compiledInputPath, "utf8") === expected).toBe(true)
  })

  it("misses after an edit to a transitive import and hits again after the revert", async () => {
    const original = await compile()
    const leaf = path.join(root, "leaf.qnt")
    const source = fs.readFileSync(leaf, "utf8")

    fs.appendFileSync(leaf, "// edit\n")
    const edited = await compile()
    fs.writeFileSync(leaf, source)
    const reverted = await compile()

    expect(edited.cacheHit).toBe(false)
    expect(edited.hash).not.toBe(original.hash)
    expect(reverted).toEqual({ ...original, cacheHit: true })
  })

  it("gives every compile-bound option its own entry", async () => {
    const variants: ReadonlyArray<Partial<CompileEvaluatorInputOptions>> = [
      {},
      { main: "a" },
      { init: "a" },
      { step: "a" },
      { invariants: ["a"] },
      { invariants: ["a", "b"] },
      { invariants: ["a b"] },
      { witnesses: ["a"] }
    ]
    const hashes = new Set<string>()
    for (const variant of variants) {
      const result = await compile(variant)
      expect(result.cacheHit).toBe(false)
      hashes.add(result.hash)
    }

    expect(hashes.size).toBe(variants.length)
    expect((await compile({ invariants: ["b", "a"] })).cacheHit).toBe(true)
  })

  it("passes every compile option to Quint, with a fixed seed and sorted properties", async () => {
    const spec = path.join(root, "main.qnt")
    await compile({ main: "m", init: "i", step: "s", invariants: ["b", "a"], witnesses: ["d", "c"] })
    const reordered = await compile({ main: "m", init: "i", step: "s", invariants: ["a", "b"], witnesses: ["c", "d"] })

    expect(reordered.cacheHit).toBe(true)
    expect(quintCalls()).toEqual([[
      ...["run", spec, "--mbt", "--backend", "rust"],
      ...["--n-traces", "1", "--max-samples", "1", "--max-steps", "1", "--n-threads", "2", "--verbosity", "0"],
      ...["--seed", "1", "--init", "i", "--step", "s", "--main", "m"],
      ...["--invariants", "a", "b", "--witnesses", "c", "d"]
    ]])
  })

  it("distinguishes equal contents at another path", async () => {
    write("main.qnt", "module main {\n  import x.* from \"./a\"\n  import x.* from \"./b\"\n}\n")
    write("a.qnt", "module x {}")
    const first = await compile()
    fs.renameSync(path.join(root, "a.qnt"), path.join(root, "b.qnt"))

    expect((await compile()).hash).not.toBe(first.hash)
  })

  it("distinguishes two entry specs that share one closure", async () => {
    write("a.qnt", "module a { import b.* from \"./b\" }")
    write("b.qnt", "module b { import a.* from \"./a\" }")

    const a = await compile({ spec: path.join(root, "a.qnt") })
    const b = await compile({ spec: path.join(root, "b.qnt") })

    expect(a.hash).not.toBe(b.hash)
  })

  it("misses after a Quint upgrade", async () => {
    const original = await compile()
    vi.stubEnv("FAKE_QUINT_VERSION", "10.0.0")
    const upgraded = await compile()

    expect(upgraded.cacheHit).toBe(false)
    expect(upgraded.hash).not.toBe(original.hash)
  })

  it("runs the evaluator that the selected Quint pins, on a miss and on a hit", async () => {
    installEvaluator("v2.0.0")
    vi.stubEnv("QUINT_EVALUATOR_VERSION", "v2.0.0")
    const pinned = evaluatorPath("v1.0.0")

    expect(await load()).toEqual({ cacheHit: false, evaluator: pinned })
    expect(await load()).toEqual({ cacheHit: true, evaluator: pinned })

    vi.stubEnv("FAKE_QUINT_VERSION", "10.0.0")
    vi.stubEnv("FAKE_QUINT_EVALUATOR", "v2.0.0")
    expect(await load()).toEqual({ cacheHit: false, evaluator: evaluatorPath("v2.0.0") })
    expect(await load()).toEqual({ cacheHit: true, evaluator: evaluatorPath("v2.0.0") })
  })

  it("finds the evaluator of a restored entry under the QUINT_HOME of this machine", async () => {
    await load()
    fs.renameSync(path.join(root, "home"), path.join(root, "other home"))
    vi.stubEnv("QUINT_HOME", path.join(root, "other home"))

    expect(await load()).toEqual({ cacheHit: true, evaluator: evaluatorPath("v1.0.0", "other home") })
    expect(quintStarts()).toBe(1)
  })

  it("compiles again when the evaluator of an entry is gone", async () => {
    await load()
    fs.rmSync(path.join(root, "home"), { recursive: true, maxRetries: 10 })
    installEvaluator("v2.0.0")

    expect(await load()).toEqual({ cacheHit: false, evaluator: evaluatorPath("v1.0.0") })
    expect(await load()).toEqual({ cacheHit: true, evaluator: evaluatorPath("v1.0.0") })
    expect(cacheFiles()).toHaveLength(1)
  })

  it("runs an evaluator that Quint keeps outside QUINT_HOME, and compiles each time", async () => {
    fs.rmSync(path.join(root, "home"), { recursive: true })
    vi.stubEnv("FAKE_QUINT_HOME", path.join(root, "wrapper home"))
    const outside = { cacheHit: false, evaluator: evaluatorPath("v1.0.0", "wrapper home") }

    expect(await load()).toEqual(outside)
    expect(await load()).toEqual(outside)
  })

  it.skipIf(isWindows)("reads the Quint version from an installed package without starting it", async () => {
    write("pkg/package.json", JSON.stringify({ name: "@informalsystems/quint", version: "1.2.3" }))
    write("pkg/dist/src/cli.js", "#!/bin/sh\nexit 99\n")
    fs.chmodSync(path.join(root, "pkg/dist/src/cli.js"), 0o755)
    write(
      "bin/shim",
      `#!/bin/sh\necho "$1" >> "${root}/shim.log"\nexec "${root}/bin/quint" "$@"\n# "$basedir/../pkg/dist/src/cli.js"\n`
    )
    fs.chmodSync(path.join(root, "bin/shim"), 0o755)
    const quintBin = path.join(root, "bin/shim")

    const first = await compile({ quintBin })
    const second = await compile({ quintBin })
    write("pkg/package.json", JSON.stringify({ name: "@informalsystems/quint", version: "1.2.4" }))
    const upgraded = await compile({ quintBin })

    expect([first, second, upgraded].map(({ cacheHit }) => cacheHit)).toEqual([false, true, false])
    expect(fs.readFileSync(path.join(root, "shim.log"), "utf8")).toBe("run\nrun\n")
  })

  it.skipIf(isWindows)("skips a directory called quint that comes before the executable on PATH", async () => {
    write("pkg/package.json", JSON.stringify({ name: "@informalsystems/quint", version: "1.2.3" }))
    write("shims/quint", "#!/bin/sh\nexit 99\n# \"$basedir/../pkg/dist/src/cli.js\"\n")
    fs.chmodSync(path.join(root, "shims/quint"), 0o755)
    fs.mkdirSync(path.join(root, "decoy/quint"), { recursive: true })
    vi.stubEnv("PATH", [path.join(root, "decoy"), path.join(root, "shims")].join(path.delimiter))

    expect(await Effect.runPromise(resolveQuintVersion("quint"))).toBe("1.2.3")
  })

  it("replaces a damaged entry", async () => {
    const { compiledInputPath } = await compile()
    for (
      const damaged of [
        "",
        "{\"nruns\":1",
        "{}",
        "not json",
        "{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}",
        "{\"parsed\":null,\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}",
        "{\"parsed\":[],\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}",
        "{\"parsed\":{},\"nruns\":1,\"nsteps\":1,\"ntraces\":1}"
      ]
    ) {
      fs.writeFileSync(compiledInputPath, damaged)
      expect((await compile()).cacheHit).toBe(false)
      expect((await compile()).cacheHit).toBe(true)
    }
  })

  it("lets concurrent misses on one key all succeed with a single entry", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => compile()))

    expect(new Set(results.map(({ hash }) => hash)).size).toBe(1)
    expect(cacheFiles()).toHaveLength(1)
    expect((await compile()).cacheHit).toBe(true)
  })

  it("accepts the entry of another worker when Windows refuses to replace it", async () => {
    const refuse = () => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" })
    }
    fileSystem.beforeRename = refuse
    await expect(compile()).rejects.toThrow("Failed to write compiled input")
    expect(cacheFiles()).toEqual([])

    fileSystem.beforeRename = (target) => {
      fs.writeFileSync(target, "{\"parsed\":{},\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}")
      refuse()
    }
    const { cacheHit, compiledInputPath } = await compile()

    expect(cacheHit).toBe(false)
    expect(cacheFiles()).toEqual([path.basename(compiledInputPath)])
  })

  it.each([
    ["fail", "typechecking failed"],
    ["silent", "no Rust evaluator input was captured"],
    ["invalid", "Invalid compiled evaluator input"],
    ["incomplete", "nthreads"],
    ["blank-evaluator", "Invalid captured evaluator path"],
    ["no-evaluator", "input.json.evaluator"]
  ])("leaves the cache empty when Quint ends in mode %s", async (mode, message) => {
    vi.stubEnv("FAKE_QUINT_MODE", mode)

    await expect(compile()).rejects.toThrow(message)
    expect(cacheFiles()).toEqual([])
  })

  it("keeps a compiled payload when only the probe simulation fails", async () => {
    vi.stubEnv("FAKE_QUINT_MODE", "violation")

    expect((await compile()).cacheHit).toBe(false)
    expect((await compile()).cacheHit).toBe(true)
  })

  it("refuses to cache a spec that changed while Quint read it", async () => {
    vi.stubEnv("FAKE_QUINT_MODE", "edit")
    vi.stubEnv("FAKE_QUINT_EDIT", path.join(root, "leaf.qnt"))

    await expect(compile()).rejects.toThrow("changed while Quint compiled it")
    expect(cacheFiles()).toEqual([])
  })

  it("removes the temporary capture and its listeners on interruption", async () => {
    vi.stubEnv("FAKE_QUINT_MODE", "hang")
    const listeners = () => ["exit", "SIGINT", "SIGTERM"].map((event) => process.listenerCount(event))
    const before = listeners()
    const fiber = Effect.runFork(ensureCompiledEvaluatorInput({
      spec: path.join(root, "main.qnt"),
      cacheDir: path.join(root, "cache dir"),
      quintBin: path.join(root, "bin", isWindows ? "quint.cmd" : "quint")
    }))
    await vi.waitFor(() => expect(quintStarts()).toBe(1), 10_000)
    await vi.waitFor(() => expect(cacheFiles()).toHaveLength(1), 10_000)

    await Effect.runPromise(Fiber.interrupt(fiber))

    expect(cacheFiles()).toEqual([])
    expect(listeners()).toEqual(before)
  })

  it.skipIf(isWindows).each(["SIGINT", "SIGTERM", "process.exit"] as const)(
    "leaves no files or child processes when %s ends the host",
    async (ending) => {
      const child = spawn(process.execPath, [
        path.join(fixtures, "compile-in-process.mjs"),
        path.join(root, "main.qnt"),
        path.join(root, "cache dir"),
        path.join(root, "bin/quint")
      ], { env: { ...process.env, FAKE_QUINT_MODE: "hang" }, stdio: ["ignore", "ignore", "ignore", "ipc"] })
      const exited = new Promise((resolve) => child.on("exit", (code, by) => resolve(by ?? code)))
      const captured = () => cacheFiles().flatMap((dir) => fs.readdirSync(path.join(root, "cache dir", dir)))
      await vi.waitFor(() => expect(captured()).toContain("input.json"), 10_000)

      if (ending === "process.exit") {
        child.send("exit")
      } else {
        child.kill(ending)
      }

      expect(await exited).toBe(ending === "process.exit" ? 0 : ending)
      expect(cacheFiles()).toEqual([])
      // The arguments of the fake CLI name the spec, which lives under this test's root.
      const survivors = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
        .split("\n").filter((line) => line.includes("fake-quint.mjs") && line.includes(root))
      expect(survivors).toEqual([])
    }
  )

  it("reports an entry that cannot be written and removes the capture", async () => {
    const { compiledInputPath } = await compile()
    fs.rmSync(compiledInputPath)
    fs.mkdirSync(compiledInputPath)

    await expect(compile()).rejects.toThrow("Failed to write compiled input")
    expect(cacheFiles()).toEqual([path.basename(compiledInputPath)])
  })

  it("rejects an empty cache directory", async () => {
    await expect(compile({ cacheDir: "" })).rejects.toThrow("Invalid compiled cache directory")
  })

  it("is available as a promise from the simple API", async () => {
    const result = await compileEvaluatorInput({
      spec: path.join(root, "main.qnt"),
      cacheDir: path.join(root, "cache dir"),
      quintBin: path.join(root, "bin", isWindows ? "quint.cmd" : "quint")
    })

    expect(result.cacheHit).toBe(false)
  })
})

describe("evaluator for a compiled input file", () => {
  const locate = () => Effect.runPromise(locateRustEvaluator())

  beforeEach(() => fs.rmSync(path.join(root, "home"), { recursive: true, maxRetries: 10 }))

  it.each([
    ["a higher minor version numerically", ["v0.9.0", "v0.10.0"], "v0.10.0"],
    ["a release over its prerelease", ["v0.8.0", "v0.8.0-rc.1"], "v0.8.0"],
    ["a later prerelease numerically", ["v0.8.0-rc.2", "v0.8.0-rc.10"], "v0.8.0-rc.10"],
    ["a prerelease over an older release", ["v0.7.9", "v0.8.0-rc.1"], "v0.8.0-rc.1"],
    ["a version over a name that is not one", ["v0.8.0", "vnext"], "v0.8.0"]
  ])("prefers %s", async (_case, versions, expected) => {
    versions.forEach(installEvaluator)

    expect(await locate()).toBe(evaluatorPath(expected))
  })

  it("looks under QUINT_HOME", async () => {
    installEvaluator("v0.8.0")
    fs.renameSync(path.join(root, "home"), path.join(root, "other home"))
    vi.stubEnv("QUINT_HOME", path.join(root, "other home"))

    expect(await locate()).toBe(evaluatorPath("v0.8.0", "other home"))
  })

  it.each([
    ["v0.8.0", "v0.8.0"],
    ["0.8.0", "v0.8.0"],
    ["v0.8.0-rc.1", "v0.8.0-rc.1"],
    ["v7.0.0", "v0.9.0"]
  ])("resolves QUINT_EVALUATOR_VERSION=%s to %s", async (requested, expected) => {
    for (const version of ["v0.8.0", "v0.8.0-rc.1", "v0.8.0-rc.10", "v0.9.0"]) {
      installEvaluator(version)
    }
    vi.stubEnv("QUINT_EVALUATOR_VERSION", requested)

    expect(await locate()).toBe(evaluatorPath(expected))
  })

  it("fails with a QuintError when there is no usable evaluator", async () => {
    const failure = (reason: string) => ({
      _tag: "QuintError",
      message: expect.stringMatching(`^Failed to locate Rust evaluator: ${reason}`)
    })
    const home = path.join(root, "home")

    await expect(locate()).rejects.toMatchObject(failure("Quint home directory not found"))
    fs.writeFileSync(home, "")
    await expect(locate()).rejects.toMatchObject(failure("Cannot read"))
    fs.rmSync(home)
    fs.mkdirSync(home)
    await expect(locate()).rejects.toMatchObject(failure("No Rust evaluator found"))
    fs.mkdirSync(path.dirname(evaluatorPath("v0.8.0")))
    await expect(locate()).rejects.toMatchObject(failure("Rust evaluator binary not found"))
  })
})

describe("NODE_OPTIONS preload", () => {
  it("keeps existing options and survives spaces and backslashes in the path", () => {
    // On POSIX a backslash is an ordinary file name character, so this covers the escaping
    // that a Windows path needs.
    const existing = write("existing.cjs", "console.log(\"existing\")")
    const preload = write(isWindows ? "a dir\\pre load.cjs" : "a dir\\b/pre load.cjs", "console.log(\"preload\")")
    const nodeOptions = appendNodeRequire(appendNodeRequire(undefined, existing), preload)

    const output = execFileSync(process.execPath, ["-e", "0"], {
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: nodeOptions }
    })

    expect(output.trim().split(/\r?\n/)).toEqual(["existing", "preload"])
  })

  it("does not discard the caller's NODE_OPTIONS while compiling", async () => {
    const marker = path.join(root, "marker")
    const preload = write("caller.cjs", `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "x")`)
    vi.stubEnv("NODE_OPTIONS", appendNodeRequire(process.env["NODE_OPTIONS"], preload))

    await compile()

    expect(fs.existsSync(marker)).toBe(true)
  })
})

describe("compiledCacheDir option", () => {
  const spec = "counter.qnt"
  const resolveWith = (opts: TraceGenerationOptions, env: Record<string, string> = {}) =>
    Effect.runPromise(
      resolveTraceGenerationOptions(opts).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))
      )
    )

  /** An adapter that records where its input came from and never starts a process. */
  const makeAdapter = (compiledInputExists: boolean) => {
    const loaded: Array<string> = []
    const evaluatorInputs: Array<unknown> = []
    const input = "{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}"
    const adapter = makeCompiledEvaluatorTraceAdapter({
      compiledInputExists: () => compiledInputExists,
      cpuCount: () => 2,
      getEvaluatorPath: () => Effect.succeed("evaluator"),
      loadCachedInput: ({ cacheDir }) => {
        loaded.push(cacheDir)
        return Effect.map(decodeCompiledEvaluatorInput(input), (decoded) => ({
          input: decoded,
          evaluatorPath: "pinned evaluator"
        }))
      },
      randomSeedHex: () => "a",
      readCompiledInput: (file) => {
        loaded.push(file)
        return Effect.succeed(input)
      },
      runEvaluator: (evaluator, sent) => {
        evaluatorInputs.push({ evaluator, ...JSON.parse(sent) })
        return Effect.succeed({ exitCode: 0, stderr: "", stdout: "{\"status\":\"ok\",\"bestTraces\":[]}" })
      }
    })
    const generate = (opts: TraceGenerationOptions) => Effect.runPromise(adapter.generate(opts, root))
    return { adapter, evaluatorInputs, generate, loaded }
  }

  it("takes its default from QUINT_COMPILED_CACHE_DIR", async () => {
    const env = { QUINT_COMPILED_CACHE_DIR: "from-env" }

    expect(await resolveWith({ spec }, env)).toEqual({ spec, compiledCacheDir: "from-env" })
    expect(await resolveWith({ spec, compiledCacheDir: "explicit" }, env)).toEqual({
      spec,
      compiledCacheDir: "explicit"
    })
    expect(await resolveWith({ spec }, { QUINT_COMPILED_CACHE_DIR: "" })).toEqual({ spec })
    expect(await resolveWith({ spec })).toEqual({ spec })
  })

  it("rejects an explicit TypeScript backend, which only disables the environment default", async () => {
    const typescript = { spec, backend: "typescript" } as const

    await expect(resolveWith({ ...typescript, compiledCacheDir: "cache" })).rejects.toThrow("cannot be combined")
    expect(await resolveWith(typescript, { QUINT_COMPILED_CACHE_DIR: "from-env" })).toEqual(typescript)
  })

  it("selects the Rust evaluator even when QUINT_BACKEND names the TypeScript one", async () => {
    const opts = await resolveWith({ spec, compiledCacheDir: "cache" }, { QUINT_BACKEND: "typescript" })

    expect(makeAdapter(false).adapter.canGenerate(opts)).toBe(true)
  })

  it("does not apply to named-test mode", async () => {
    const opts: TraceGenerationOptions = { spec, generation: { mode: "test", test: "scenario" } }

    expect(await resolveWith(opts, { QUINT_COMPILED_CACHE_DIR: "from-env" })).toEqual(opts)
  })

  it("yields to an existing compiledInput and covers for a missing one", async () => {
    const opts = { spec, compiledInput: "compiled.json", compiledCacheDir: "cache" }
    const existing = makeAdapter(true)
    const missing = makeAdapter(false)

    await existing.generate(opts)
    await missing.generate(opts)

    expect(existing.loaded).toEqual(["compiled.json"])
    expect(missing.loaded).toEqual(["cache"])
  })

  it.each([
    [{ maxSamples: 3, nTraces: 4 }, "maxSamples (3) must be at least nTraces (4)"],
    [{ maxSamples: 9 }, "maxSamples (9) must be at least nTraces (10, the default)"],
    [{ nTraces: 10001 }, "maxSamples (10000, the default) must be at least nTraces (10001)"]
  ])("rejects the sample budget %o before compiling", async (budget, message) => {
    const { generate, loaded } = makeAdapter(false)

    await expect(generate({ spec, compiledCacheDir: "cache", ...budget })).rejects.toThrow(message)
    expect(loaded).toEqual([])
  })

  it("defaults to the settings of quint run, which compiledInput does not share", async () => {
    const { evaluatorInputs, generate } = makeAdapter(true)

    await generate({ spec, seed: "1", compiledCacheDir: "cache" })
    await generate({ spec, seed: "1", compiledInput: "compiled.json" })

    const defaults = { nruns: 10000, ntraces: 10, nthreads: 2, seed: 1 }
    expect(evaluatorInputs).toEqual([
      { evaluator: "pinned evaluator", nsteps: 20, ...defaults },
      { evaluator: "evaluator", nsteps: 10, ...defaults }
    ])
  })

  it("reports the stderr of an evaluator that exits before it reads its input", async () => {
    // Node.js looks for a script called simulate-from-stdin, fails, and leaves the pipe unread.
    const adapter = makeCompiledEvaluatorTraceAdapter({
      compiledInputExists: () => true,
      cpuCount: () => 2,
      getEvaluatorPath: () => Effect.succeed(process.execPath),
      loadCachedInput: () => Effect.die("not used"),
      randomSeedHex: () => "a",
      readCompiledInput: () => Effect.succeed(`{"filler":"${"x".repeat(5 * 1024 * 1024)}"}`),
      runEvaluator: makeRunEvaluatorProcess()
    })

    await expect(Effect.runPromise(adapter.generate({ spec, compiledInput: "compiled.json" }, root))).rejects
      .toMatchObject({ _tag: "QuintError", exitCode: 1, stderr: expect.stringContaining("Cannot find module") })
  })

  it("accepts a sample budget equal to the trace count", async () => {
    const { generate, loaded } = makeAdapter(false)

    await generate({ spec, compiledCacheDir: "cache", maxSamples: 4, nTraces: 4 })
    expect(loaded).toEqual(["cache"])
  })
})
