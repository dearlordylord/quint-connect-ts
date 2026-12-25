import { ConfigProvider, Effect, Fiber } from "effect"
import fc from "fast-check"
import { EventEmitter } from "node:events"
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"

import {
  decodeCompiledEvaluatorInput,
  makeCompiledEvaluatorTraceAdapter,
  makeRunEvaluatorProcess,
  normalizeEvaluatorOutput,
  patchCompiledEvaluatorInput
} from "../src/cli/compiled-evaluator-adapter.js"
import {
  buildRunArgs,
  buildTestArgs,
  makeQuintCliTraceAdapter,
  makeRunQuintProcess
} from "../src/cli/quint-cli-adapter.js"
import { generateTraces } from "../src/cli/quint.js"
import type { RunOptions, TestGenerationOptions, TraceGenerationOptions } from "../src/cli/run-options.js"
import { readTraceFiles, writeTraceFiles } from "../src/cli/trace-files.js"

const withTempDir = async <A>(run: (dir: string) => Promise<A>): Promise<A> => {
  const dir = await mkdtemp(join(tmpdir(), "qc-trace-test-"))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

class FakeProcess extends EventEmitter {
  readonly stdout = { resume: vi.fn() }
  readonly stderr = new EventEmitter()

  constructor(readonly pid: number) {
    super()
  }
}

class FakeEvaluatorProcess extends EventEmitter {
  readonly stdin = { write: vi.fn(), end: vi.fn(), on: vi.fn() }
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()

  constructor(readonly pid: number) {
    super()
  }
}

const compiledInput = (source: string) => Effect.runSync(decodeCompiledEvaluatorInput(source))

interface ExtendedRunOptions extends RunOptions {
  readonly label: string
}

describe("trace file helpers", () => {
  it("writes normalized traces and reads them through the shared parser", async () => {
    await withTempDir(async (dir) => {
      await Effect.runPromise(writeTraceFiles(dir, [{
        vars: ["counter"],
        states: [{ counter: 2n }]
      }]))

      const raw = await readFile(join(dir, "trace_0.itf.json"), "utf-8")
      expect(JSON.parse(raw)).toEqual({
        vars: ["counter"],
        states: [{ counter: { "#bigint": "2" } }]
      })

      const traces = await Effect.runPromise(readTraceFiles(dir))
      expect(traces).toHaveLength(1)
      expect(traces[0]?.states[0]).toEqual({ counter: { "#bigint": "2" } })
    })
  })

  it("lists every variable once when Quint wrote the MBT variables twice", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "trace_0.itf.json"),
        JSON.stringify({ vars: ["counter", "mbt::actionTaken", "mbt::actionTaken"], states: [] })
      )

      const [trace] = await Effect.runPromise(readTraceFiles(dir))
      expect(trace.vars).toEqual(["counter", "mbt::actionTaken"])
    })
  })

  it("validates the complete trace batch before writing any file", async () => {
    await withTempDir(async (dir) => {
      const result = Effect.runPromise(writeTraceFiles(dir, [
        { vars: ["counter"], states: [{ counter: 1n }] },
        { vars: "invalid", states: [] }
      ]))

      await expect(result).rejects.toThrow("Failed to validate ITF trace for writing")
      await expect(readFile(join(dir, "trace_0.itf.json"), "utf-8")).rejects.toMatchObject({ code: "ENOENT" })
    })
  })
})

describe("Quint CLI trace adapter", () => {
  it("preserves run argument defaults for seeded Quint execution", () => {
    const args = buildRunArgs({
      spec: "counter.qnt",
      seed: "abc",
      maxSteps: 3,
      invariants: ["Inv"],
      witnesses: ["Witness"]
    }, "/tmp/traces")

    expect(args).toEqual([
      "run",
      "counter.qnt",
      "--mbt",
      "--n-traces",
      "10",
      "--out-itf",
      "/tmp/traces/trace_{seq}.itf.json",
      "--backend",
      "typescript",
      "--seed",
      "abc",
      "--max-steps",
      "3",
      "--max-samples",
      "10000",
      "--invariants",
      "Inv",
      "--witnesses",
      "Witness"
    ])
  })

  it("selects one named Quint test exactly", () => {
    expect(buildTestArgs({
      spec: "scenarios.qnt",
      seed: "0x2a",
      maxSamples: 4,
      main: "scenarios",
      backend: "rust",
      generation: { mode: "test", test: "commit.test+1" }
    }, "/tmp/traces")).toEqual([
      "test",
      "scenarios.qnt",
      "--match",
      "^commit\\.test\\+1$",
      "--max-samples",
      "4",
      "--out-itf",
      "/tmp/traces/trace_{seq}.itf.json",
      "--verbosity",
      "0",
      "--backend",
      "rust",
      "--seed",
      "0x2a",
      "--main",
      "scenarios"
    ])
  })

  it("exposes mode-specific options and rejects run-only fields in test mode", () => {
    const acceptsGenerationOptions = (_opts: TraceGenerationOptions): boolean => true

    const extended: ExtendedRunOptions = {
      spec: "counter.qnt",
      label: "consumer metadata"
    }
    expect(acceptsGenerationOptions(extended)).toBe(true)

    expect(acceptsGenerationOptions({
      spec: "scenarios.qnt",
      generation: { mode: "test", test: "scenario" },
      maxSamples: 4
    })).toBe(true)

    const invalidTestOptions: TestGenerationOptions = {
      spec: "scenarios.qnt",
      generation: { mode: "test", test: "scenario" },
      // @ts-expect-error nTraces is available only for quint run generation.
      nTraces: 4
    }
    expect(invalidTestOptions.nTraces).toBe(4)
  })

  it("forwards an explicit Quint binary through the CLI adapter", async () => {
    await withTempDir(async (dir) => {
      const runQuintProcess = vi.fn(() => Effect.succeed({ exitCode: 0, stderr: "" }))
      const adapter = makeQuintCliTraceAdapter({ runQuintProcess })

      await Effect.runPromise(adapter.generate({
        spec: "counter.qnt",
        quintBin: "/mise/bin/quint"
      }, dir))

      expect(runQuintProcess).toHaveBeenCalledWith(
        expect.arrayContaining(["run", "counter.qnt"]),
        false,
        "/mise/bin/quint"
      )
    })
  })

  it("selects Quint binary with options before environment before PATH", async () => {
    const spawned: Array<{ readonly cmd: string; readonly proc: FakeProcess }> = []
    const spawnProcess = vi.fn((cmd: string) => {
      const proc = new FakeProcess(2000 + spawned.length)
      spawned.push({ cmd, proc })
      return proc
    })
    const runQuintProcess = makeRunQuintProcess(
      spawnProcess,
      undefined,
      () => ({ QUINT_BIN: "/env/bin/quint" })
    )

    const explicitResult = Effect.runPromise(
      runQuintProcess(["run", "counter.qnt"], false, "/option/bin/quint")
    )
    spawned[0]?.proc.emit("close", 0)
    await expect(explicitResult).resolves.toEqual({ exitCode: 0, stderr: "" })

    const environmentResult = Effect.runPromise(
      runQuintProcess(["run", "counter.qnt"], false)
    )
    spawned[1]?.proc.emit("close", 0)
    await expect(environmentResult).resolves.toEqual({ exitCode: 0, stderr: "" })

    expect(spawned.map(({ cmd }) => cmd)).toEqual([
      "/option/bin/quint",
      "/env/bin/quint"
    ])
  })

  it("does not silently fall back when an explicit Quint binary is missing", async () => {
    const spawned: Array<{ readonly cmd: string; readonly proc: FakeProcess }> = []
    const runQuintProcess = makeRunQuintProcess((cmd) => {
      const proc = new FakeProcess(3000 + spawned.length)
      spawned.push({ cmd, proc })
      return proc
    })
    const result = Effect.runPromise(
      runQuintProcess(["run", "counter.qnt"], false, "/missing/quint")
    )

    spawned[0]?.proc.emit("error", Object.assign(new Error("missing"), { code: "ENOENT" }))

    await expect(result).rejects.toThrow("Failed to start quint")
    expect(spawned.map(({ cmd }) => cmd)).toEqual(["/missing/quint"])
  })

  it("rejects an empty QUINT_BIN before spawning", async () => {
    const spawnProcess = vi.fn(() => new FakeProcess(4000))
    const runQuintProcess = makeRunQuintProcess(
      spawnProcess,
      undefined,
      () => ({ QUINT_BIN: "" })
    )

    await expect(Effect.runPromise(runQuintProcess(["run", "counter.qnt"], false))).rejects.toThrow(
      "Invalid Quint executable configuration"
    )
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it("rejects malformed backend configuration before filesystem work", async () => {
    await withTempDir(async (dir) => {
      const traceDir = join(dir, "must-not-exist")
      const program = generateTraces({ spec: "counter.qnt", traceDir }).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ QUINT_BACKEND: "invalid" })))
      )

      await expect(Effect.runPromise(program)).rejects.toThrow("Invalid QUINT_BACKEND")
      await expect(access(traceDir)).rejects.toMatchObject({ code: "ENOENT" })
    })
  })

  it("reads generated trace files without invoking a real Quint binary", async () => {
    await withTempDir(async (dir) => {
      const runQuintProcess = vi.fn((args: ReadonlyArray<string>) => {
        const outPattern = args[args.indexOf("--out-itf") + 1]
        const outPath = outPattern.replace("{seq}", "0")
        return Effect.promise(async () => {
          await writeFile(
            outPath,
            JSON.stringify({
              vars: ["counter"],
              states: [{ counter: { "#bigint": "1" } }]
            })
          )
          return { exitCode: 0, stderr: "" }
        })
      })
      const adapter = makeQuintCliTraceAdapter({ runQuintProcess })

      const traces = await Effect.runPromise(adapter.generate({ spec: "counter.qnt" }, dir))

      expect(runQuintProcess).toHaveBeenCalledOnce()
      expect(traces).toHaveLength(1)
      expect(traces[0]?.states[0]).toEqual({ counter: { "#bigint": "1" } })
    })
  })

  it.skipIf(process.platform === "win32")(
    "removes its automatic trace directory when a fake Quint process fails",
    async () => {
      await withTempDir(async (dir) => {
        const fakeQuint = join(dir, "fake-quint.mjs")
        const marker = join(dir, "trace-dir.txt")
        await writeFile(
          fakeQuint,
          `#!/usr/bin/env node
import { dirname } from "node:path"
import { writeFileSync } from "node:fs"
const outputPattern = process.argv[process.argv.indexOf("--out-itf") + 1]
writeFileSync(${JSON.stringify(marker)}, dirname(outputPattern))
process.exit(2)
`
        )
        await chmod(fakeQuint, 0o755)

        await expect(Effect.runPromise(generateTraces({
          spec: "counter.qnt",
          quintBin: fakeQuint
        }))).rejects.toThrow("quint run failed with exit code 2")

        const traceDir = await readFile(marker, "utf8")
        await expect(access(traceDir)).rejects.toMatchObject({ code: "ENOENT" })
      })
    }
  )

  it("ignores the original quint close after ENOENT fallback starts npx", async () => {
    const spawned: Array<{ readonly cmd: string; readonly args: ReadonlyArray<string>; readonly proc: FakeProcess }> =
      []
    const spawnProcess = vi.fn((cmd: string, args: ReadonlyArray<string>) => {
      const proc = new FakeProcess(1000 + spawned.length)
      spawned.push({ cmd, args, proc })
      return proc
    })
    const runQuintProcess = makeRunQuintProcess(spawnProcess)
    const resultPromise = Effect.runPromise(runQuintProcess(["run", "counter.qnt"], false))

    const quintProc = spawned.at(0)?.proc
    if (quintProc === undefined) {
      throw new Error("expected quint process")
    }
    const enoent = Object.assign(new Error("quint not found"), { code: "ENOENT" })
    quintProc.emit("error", enoent)
    await vi.waitFor(() => expect(spawned).toHaveLength(2))
    const fallbackProc = spawned.at(1)?.proc
    if (fallbackProc === undefined) {
      throw new Error("expected npx fallback process")
    }

    expect(spawned[1]?.cmd).toBe("npx")
    expect(spawned[1]?.args).toEqual(["@informalsystems/quint", "run", "counter.qnt"])

    quintProc.emit("close", 1)
    fallbackProc.emit("close", 0)

    await expect(resultPromise).resolves.toEqual({ exitCode: 0, stderr: "" })
  })
})

describe("compiled evaluator trace adapter", () => {
  it("never selects compiled-input evaluation for named-test mode", () => {
    const testOptions: TestGenerationOptions = {
      spec: "scenarios.qnt",
      generation: { mode: "test", test: "scenario" }
    }
    const widened = { ...testOptions, compiledInput: "compiled.json" }

    // @ts-expect-error Guard structurally widened JavaScript callers too.
    expect(makeCompiledEvaluatorTraceAdapter().canGenerate(widened)).toBe(false)
  })
  it("rejects malformed compiled evaluator JSON at the boundary", async () => {
    await expect(Effect.runPromise(decodeCompiledEvaluatorInput("{\"nruns\":1"))).rejects.toThrow(
      "Invalid compiled evaluator input"
    )
  })

  it("fails malformed backend configuration before starting the compiled evaluator", async () => {
    const readCompiledInput = vi.fn(() => Effect.succeed("{}"))
    const runEvaluator = vi.fn(() => Effect.succeed({ exitCode: 0, stderr: "", stdout: "" }))
    const adapter = makeCompiledEvaluatorTraceAdapter({
      compiledInputExists: () => true,
      cpuCount: () => 1,
      getEvaluatorPath: () => Effect.succeed("/fake/evaluator"),
      loadCachedInput: () => Effect.die("unexpected cache lookup"),
      randomSeedHex: () => "a",
      readCompiledInput,
      runEvaluator
    })
    const program = adapter.generate({
      spec: "counter.qnt",
      compiledInput: "compiled.json"
    }, "/tmp").pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ QUINT_BACKEND: "invalid" })))
    )

    await expect(Effect.runPromise(program)).rejects.toMatchObject({ _tag: "QuintError" })
    expect(readCompiledInput).not.toHaveBeenCalled()
    expect(runEvaluator).not.toHaveBeenCalled()
  })

  it("kills the evaluator process group when the Effect is interrupted", async () => {
    const proc = new FakeEvaluatorProcess(4242)
    const spawnProcess = vi.fn(() => proc)
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)

    try {
      const fiber = Effect.runFork(makeRunEvaluatorProcess(spawnProcess)("/fake/evaluator", "{}"))
      await Effect.runPromise(Fiber.interrupt(fiber))

      expect(spawnProcess).toHaveBeenCalledWith(
        "/fake/evaluator",
        ["simulate-from-stdin"],
        { stdio: ["pipe", "pipe", "pipe"], detached: true }
      )
      expect(kill).toHaveBeenCalledWith(-4242, "SIGKILL")
    } finally {
      kill.mockRestore()
    }
  })

  it("patches evaluator runtime parameters and seed", () => {
    const result = patchCompiledEvaluatorInput(
      compiledInput("{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1,\"seed\":null}"),
      { spec: "counter.qnt", maxSamples: 7, maxSteps: 5, nTraces: 2, seed: "0x0f" },
      4,
      "000000000000000a"
    )

    expect(result).toEqual({
      input: "{\"nruns\":7,\"nsteps\":5,\"ntraces\":2,\"nthreads\":4,\"seed\":15}",
      seedHex: "0xf"
    })
  })

  it("patches decimal seeds as decimal and prefixed hex seeds as hex", () => {
    const rawInput = "{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1,\"seed\":null}"
    const decimal = patchCompiledEvaluatorInput(compiledInput(rawInput), { spec: "counter.qnt", seed: "42" }, 4, "a")
    const hex = patchCompiledEvaluatorInput(compiledInput(rawInput), { spec: "counter.qnt", seed: "0x42" }, 4, "a")

    expect(decimal.input).toBe("{\"nruns\":10000,\"nsteps\":10,\"ntraces\":10,\"nthreads\":4,\"seed\":42}")
    expect(decimal.seedHex).toBe("0x2a")
    expect(hex.input).toBe("{\"nruns\":10000,\"nsteps\":10,\"ntraces\":10,\"nthreads\":4,\"seed\":66}")
    expect(hex.seedHex).toBe("0x42")
  })

  it("keeps a single seed field when the requested seed is already in the input", () => {
    const result = patchCompiledEvaluatorInput(
      compiledInput("{\"seed\":1}"),
      { spec: "counter.qnt", seed: "1" },
      4,
      "a"
    )

    expect(result.input).toBe("{\"seed\":1}")
  })

  it("injects a seed when compiled input has no seed field", () => {
    const result = patchCompiledEvaluatorInput(
      compiledInput("{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1}"),
      { spec: "counter.qnt" },
      4,
      "000000000000000a"
    )

    expect(result.input).toBe("{\"nruns\":10000,\"nsteps\":10,\"ntraces\":10,\"nthreads\":4,\"seed\":10}")
    expect(result.seedHex).toBe("0xa")
  })

  it("schema-decodes opaque input while preserving missing runtime fields", () => {
    const missingRuntime = patchCompiledEvaluatorInput(
      compiledInput("{\"seed\":null}"),
      { spec: "counter.qnt" },
      4,
      "a"
    )
    const opaqueInput = patchCompiledEvaluatorInput(
      compiledInput("compiled evaluator expression"),
      { spec: "counter.qnt" },
      4,
      "a"
    )

    expect(missingRuntime.input).toBe("{\"seed\":10}")
    expect(opaqueInput.input).toBe("compiled evaluator expression")
  })

  it("lists every variable once even when the evaluator repeats the MBT variables", async () => {
    const [trace] = await Effect.runPromise(normalizeEvaluatorOutput(
      `{"status":"ok","bestTraces":[{"states":{"vars":["counter","mbt::actionTaken","mbt::nondetPicks","mbt::actionTaken","mbt::nondetPicks"],"states":[]}}]}`
    ))

    expect(trace["vars"]).toEqual(["counter", "mbt::actionTaken", "mbt::nondetPicks"])
  })

  it("reports an invariant violation as such", async () => {
    await expect(Effect.runPromise(normalizeEvaluatorOutput(`{"status":"violation","bestTraces":[]}`))).rejects
      .toThrow("invariant violation")
  })

  it("normalizes evaluator stdout to Quint out-itf trace shape", async () => {
    const traces = await Effect.runPromise(normalizeEvaluatorOutput(`
progress
{"status":"ok","bestTraces":[{"states":{"#meta":{"format":"ITF"},"params":[],"vars":["counter"],"states":[{"counter":3}]}}]}
`))

    expect(traces).toEqual([{
      "#meta": { format: "ITF" },
      vars: ["counter"],
      states: [{ counter: 3n }]
    }])
  })

  it("normalizes large evaluator integers without precision loss", async () => {
    const traces = await Effect.runPromise(normalizeEvaluatorOutput(`
{"status":"ok","bestTraces":[{"states":{"vars":["counter"],"states":[{"counter":9007199254740993}]}}]}
`))

    expect(traces).toEqual([{
      vars: ["counter"],
      states: [{ counter: 9007199254740993n }]
    }])
  })

  it("losslessly decodes integer lexemes without changing other JSON primitives", async () => {
    const traces = await Effect.runPromise(normalizeEvaluatorOutput(`
{"status":"ok","bestTraces":[{"states":{"#meta":{"index":7,"label":"escaped \\\"value 42\\\""},"vars":["safe","negative","unsafe","decimal","exponent"],"states":[{"safe":42,"negative":-9007199254740993,"unsafe":9007199254740993,"decimal":1.25,"exponent":1e3}]}}]}
`))

    expect(traces).toEqual([{
      "#meta": { index: 7n, label: "escaped \"value 42\"" },
      vars: ["safe", "negative", "unsafe", "decimal", "exponent"],
      states: [{
        decimal: 1.25,
        exponent: 1000,
        negative: -9007199254740993n,
        safe: 42n,
        unsafe: 9007199254740993n
      }]
    }])
  })

  it("preserves arbitrary evaluator integers and strings through ITF persistence", async () => {
    await withTempDir(async (dir) => {
      await fc.assert(
        fc.asyncProperty(
          fc.bigInt(),
          fc.string(),
          async (integer, label) => {
            const output = JSON.stringify({
              status: "ok",
              bestTraces: [{
                states: {
                  vars: ["value", "label"],
                  states: [{ value: "INTEGER_TOKEN", label }]
                }
              }]
            }).replace("\"INTEGER_TOKEN\"", integer.toString())

            const traces = await Effect.runPromise(normalizeEvaluatorOutput(output))
            expect(traces).toEqual([{
              vars: ["value", "label"],
              states: [{ value: integer, label }]
            }])

            await Effect.runPromise(writeTraceFiles(dir, traces))
            const persisted = JSON.parse(await readFile(join(dir, "trace_0.itf.json"), "utf-8"))
            expect(persisted).toEqual({
              vars: ["value", "label"],
              states: [{ value: { "#bigint": integer.toString() }, label }]
            })
            await expect(Effect.runPromise(readTraceFiles(dir))).resolves.toEqual([persisted])
          }
        ),
        { numRuns: 200 }
      )
    })
  })

  it.each([
    ["invalid JSON", "{not-json", "Failed to parse evaluator output"],
    ["invalid envelope", "{\"status\":42,\"bestTraces\":[]}", "Invalid evaluator output"],
    [
      "invalid trace",
      "{\"status\":\"ok\",\"bestTraces\":[{\"states\":{\"vars\":\"invalid\",\"states\":[]}}]}",
      "Invalid evaluator output"
    ]
  ])("rejects %s before trace persistence", async (_case, output, message) => {
    await expect(Effect.runPromise(normalizeEvaluatorOutput(output))).rejects.toThrow(message)
  })

  it("runs with fake evaluator dependencies and the shared trace reader", async () => {
    await withTempDir(async (dir) => {
      let evaluatorInput = ""
      const adapter = makeCompiledEvaluatorTraceAdapter({
        compiledInputExists: () => true,
        cpuCount: () => 8,
        getEvaluatorPath: () => Effect.succeed("/fake/quint_evaluator"),
        loadCachedInput: () => Effect.die("unexpected cache lookup"),
        randomSeedHex: () => "000000000000000a",
        readCompiledInput: () =>
          Effect.succeed("{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,\"nthreads\":1,\"seed\":null}"),
        runEvaluator: (_evaluatorPath, input) => {
          evaluatorInput = input
          return Effect.succeed({
            exitCode: 0,
            stderr: "",
            stdout:
              "{\"status\":\"ok\",\"bestTraces\":[{\"states\":{\"vars\":[\"counter\"],\"states\":[{\"counter\":4}]}}]}"
          })
        }
      })

      const traces = await Effect.runPromise(adapter.generate({
        spec: "counter.qnt",
        compiledInput: "compiled.json",
        maxSamples: 3,
        maxSteps: 6,
        nTraces: 1
      }, dir))

      expect(evaluatorInput).toBe("{\"nruns\":3,\"nsteps\":6,\"ntraces\":1,\"nthreads\":3,\"seed\":10}")
      expect(traces).toHaveLength(1)
      expect(traces[0]?.states[0]).toEqual({ counter: { "#bigint": "4" } })
    })
  })
})
