import { describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, expect, vi } from "vitest"

import { ITFBigInt } from "@firfi/itf-trace-parser/effect"
import { ITFBigInt as ITFBigIntZod } from "@firfi/itf-trace-parser/zod"
import { z } from "zod"

import { generateTraces, QuintError } from "../src/cli/quint.js"
import { locateRustEvaluator } from "../src/cli/rust-evaluator.js"
import type { Config, Driver } from "../src/driver/types.js"
import { defineDriver, stateCheck } from "../src/effect.js"
import { quintRun, TraceReplayError } from "../src/runner/runner.js"
import {
  defineDriver as defineDriverSimple,
  run,
  stateCheck as simpleStateCheck,
  StateMismatchError as SimpleStateMismatchError,
  TraceReplayError as SimpleTraceReplayError
} from "../src/simple.js"

const CounterStateSchema = Schema.Struct({
  count: ITFBigInt
})

const specDir = path.resolve(import.meta.dirname, "specs")

const createCounterDriverFactory = () =>
  defineDriver(
    { init: {}, Increment: { amount: ITFBigInt } },
    () => {
      let count = 0n
      return {
        init: () => Effect.void,
        Increment: ({ amount }) =>
          Effect.sync(() => {
            count += amount
          }),
        getState: () => Effect.succeed({ count })
      }
    }
  )

const createCounterDriverWithoutActions = (): Driver<
  typeof CounterStateSchema.Type,
  never,
  never
> => ({
  actions: {},
  getState: () => Effect.succeed({ count: 0n })
})

const createStatelessCounterDriverFactory = () =>
  defineDriver(
    { init: {}, Increment: { amount: ITFBigInt } },
    () => ({
      init: () => Effect.void,
      Increment: () => Effect.void
    })
  )

describe("Integration: counter spec", () => {
  it.effect("replays traces from quint run against a TS driver", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: createCounterDriverFactory(),
        stateCheck: stateCheck(
          (raw) => Schema.decodeUnknownEffect(CounterStateSchema)(raw).pipe(Effect.orDie),
          (spec, impl) => spec.count === impl.count
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
      expect(result.seed).toBe("1")
    }), { timeout: 30000 })

  it.effect("replays traces concurrently with concurrency > 1", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        concurrency: 3,
        driverFactory: createCounterDriverFactory(),
        stateCheck: stateCheck(
          (raw) => Schema.decodeUnknownEffect(CounterStateSchema)(raw).pipe(Effect.orDie),
          (spec, impl) => spec.count === impl.count
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
      expect(result.seed).toBe("1")
    }), { timeout: 30000 })

  it.effect("replays traces without stateCheck and without getState", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: createStatelessCounterDriverFactory()
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
      expect(result.seed).toBe("1")
    }), { timeout: 30000 })

  it.effect("fails with TraceReplayError on unknown action", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driverFactory: {
          create: () => Effect.succeed(createCounterDriverWithoutActions())
        }
      }).pipe(
        Effect.match({
          onFailure: (error) => error,
          onSuccess: () => undefined
        })
      )

      expect(result).toBeInstanceOf(TraceReplayError)
      if (result instanceof TraceReplayError) {
        expect(result.message).toContain("Unknown action")
      }
    }), { timeout: 30000 })
})

describe("Integration: typed dispatch", () => {
  it("simple API dispatches decoded action picks", { timeout: 30000 }, async () => {
    const amounts: Array<bigint> = []
    const result = await run({
      spec: path.join(specDir, "counter.qnt"),
      nTraces: 1,
      maxSamples: 2,
      maxSteps: 3,
      seed: "1",
      driver: defineDriverSimple(
        { init: {}, Increment: { amount: ITFBigIntZod } },
        () => ({
          init: () => {},
          Increment: ({ amount }) => {
            amounts.push(amount)
          }
        })
      )
    })

    expect(result.tracesReplayed).toBeGreaterThan(0)
    expect(amounts.length).toBeGreaterThan(0)
    expect(typeof amounts[0]).toBe("bigint")
  })

  it.effect("effect API dispatches decoded action picks", () =>
    Effect.gen(function*() {
      const amounts: Array<bigint> = []
      yield* quintRun({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driverFactory: defineDriver(
          { init: {}, Increment: { amount: ITFBigInt } },
          () => ({
            init: () => Effect.void,
            Increment: ({ amount }) =>
              Effect.sync(() => {
                amounts.push(amount)
              })
          })
        )
      })

      expect(amounts.length).toBeGreaterThan(0)
      expect(typeof amounts[0]).toBe("bigint")
    }), { timeout: 30000 })
})

const NestedStateSchema = Schema.Struct({
  count: ITFBigInt
})

const nestedConfig: Config = {
  statePath: ["routingState"],
  nondetPath: []
}

const createNestedDriverFactory = () =>
  defineDriver(
    { init: {}, Increment: { amount: ITFBigInt } },
    () => {
      let count = 0n
      return {
        init: () => Effect.void,
        Increment: ({ amount }) =>
          Effect.sync(() => {
            count += amount
          }),
        getState: () => Effect.succeed({ count }),
        config: () => nestedConfig
      }
    }
  )

describe("Integration: nested state spec with statePath", () => {
  it.effect("replays traces using statePath to extract nested state", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "nested.qnt"),
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: createNestedDriverFactory(),
        stateCheck: stateCheck(
          (raw) => Schema.decodeUnknownEffect(NestedStateSchema)(raw).pipe(Effect.orDie),
          (spec, impl) => spec.count === impl.count
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
      expect(result.seed).toBe("1")
    }), { timeout: 30000 })
})

// ---------------------------------------------------------------------------
// Multi-module spec: module-qualified state keys
// ---------------------------------------------------------------------------

const MultimodStateSchema = Schema.Struct({
  "multimod::ctr::count": ITFBigInt
})

describe("Integration: multi-module spec with qualified state keys", () => {
  it.effect("instance state keys are fully qualified (mainModule::alias::var)", () =>
    Effect.gen(function*() {
      const rawStates: Array<Record<string, unknown>> = []
      const actions: Array<string> = []

      yield* quintRun({
        spec: path.join(specDir, "multimod.qnt"),
        main: "multimod",
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driverFactory: defineDriver(
          { init: {}, Increment: { amount: ITFBigInt } },
          () => ({
            init: () => Effect.void,
            Increment: () =>
              Effect.sync(() => {
                actions.push("Increment")
              }),
            getState: () => Effect.succeed({})
          })
        ),
        stateCheck: stateCheck(
          (raw) => {
            if (typeof raw === "object" && raw !== null) {
              rawStates.push({ ...raw as Record<string, unknown> })
            }
            return Effect.succeed(raw)
          },
          () => true
        )
      })

      expect(rawStates.length).toBeGreaterThan(0)

      const firstState = rawStates[0]
      const keys = Object.keys(firstState)
      // Metadata should be stripped
      expect(keys.some(k => k === "#meta" || k.startsWith("mbt::"))).toBe(false)
      // Instance state keys are fully qualified: "mainModule::alias::variable"
      expect(keys).toContain("multimod::ctr::count")
      // Actions are NOT qualified
      expect(actions.length).toBeGreaterThan(0)
      expect(actions[0]).toBe("Increment")
    }), { timeout: 30000 })

  it.effect("full replay with state check using qualified keys", () =>
    Effect.gen(function*() {
      const factory = defineDriver(
        { init: {}, Increment: { amount: ITFBigInt } },
        () => {
          let count = 0n
          return {
            init: () => Effect.void,
            Increment: ({ amount }) =>
              Effect.sync(() => {
                count += amount
              }),
            getState: () => Effect.succeed({ "multimod::ctr::count": count })
          }
        }
      )

      const result = yield* quintRun({
        spec: path.join(specDir, "multimod.qnt"),
        main: "multimod",
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: factory,
        stateCheck: stateCheck(
          (raw) => Schema.decodeUnknownEffect(MultimodStateSchema)(raw).pipe(Effect.orDie),
          (spec, impl) => spec["multimod::ctr::count"] === impl["multimod::ctr::count"]
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
    }), { timeout: 30000 })
})

// ---------------------------------------------------------------------------
// statePath with module-qualified keys (mirrors Rust quint-connect pattern)
// ---------------------------------------------------------------------------

const MultimodNestedInnerSchema = Schema.Struct({
  count: ITFBigInt,
  label: Schema.String
})

describe("Integration: statePath through qualified key", () => {
  it.effect("statePath extracts inner record from qualified key", () =>
    Effect.gen(function*() {
      const rawStates: Array<Record<string, unknown>> = []

      const factory = defineDriver(
        { init: {}, Increment: { amount: ITFBigInt } },
        () => {
          let count = 0n
          let label = "start"
          return {
            init: () => Effect.void,
            Increment: ({ amount }) =>
              Effect.sync(() => {
                count += amount
                label = "incremented"
              }),
            getState: () => Effect.succeed({ count, label }),
            config: () => ({ statePath: ["multimod_nested::rc::state"] })
          }
        }
      )

      const result = yield* quintRun({
        spec: path.join(specDir, "multimod_nested.qnt"),
        main: "multimod_nested",
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: factory,
        stateCheck: stateCheck(
          (raw) => {
            if (typeof raw === "object" && raw !== null) {
              rawStates.push({ ...raw as Record<string, unknown> })
            }
            return Schema.decodeUnknownEffect(MultimodNestedInnerSchema)(raw).pipe(Effect.orDie)
          },
          (spec, impl) => spec.count === impl.count
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)

      // deserializeState should receive inner record without qualified keys
      expect(rawStates.length).toBeGreaterThan(0)
      const keys = Object.keys(rawStates[0])
      expect(keys).toContain("count")
      expect(keys).toContain("label")
      expect(keys.some(k => k.includes("::"))).toBe(false)
    }), { timeout: 30000 })
})

const createPartialConfigDriverFactory = () =>
  defineDriver(
    { init: {}, Increment: { amount: ITFBigInt } },
    () => {
      let count = 0n
      return {
        init: () => Effect.void,
        Increment: ({ amount }) =>
          Effect.sync(() => {
            count += amount
          }),
        getState: () => Effect.succeed({ count }),
        config: () => ({ statePath: ["routingState"] })
      }
    }
  )

describe("Integration: partial config", () => {
  it.effect("works with config that only sets statePath (no nondetPath)", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "nested.qnt"),
        nTraces: 3,
        maxSamples: 3,
        maxSteps: 5,
        seed: "1",
        driverFactory: createPartialConfigDriverFactory(),
        stateCheck: stateCheck(
          (raw) => Schema.decodeUnknownEffect(NestedStateSchema)(raw).pipe(Effect.orDie),
          (spec, impl) => spec.count === impl.count
        )
      })

      expect(result.tracesReplayed).toBeGreaterThan(0)
      expect(result.seed).toBe("1")
    }), { timeout: 30000 })
})

describe("Integration: QuintError includes stderr", () => {
  it.effect("includes stderr in error message for nonexistent spec", () =>
    Effect.gen(function*() {
      const result = yield* quintRun({
        spec: path.join(specDir, "nonexistent.qnt"),
        nTraces: 1,
        maxSteps: 3,
        seed: "1",
        driverFactory: createStatelessCounterDriverFactory()
      }).pipe(
        Effect.match({
          onFailure: (error) => error,
          onSuccess: () => undefined
        })
      )

      expect(result).toBeInstanceOf(QuintError)
      if (result instanceof QuintError) {
        expect(result.message).toContain("quint run failed with exit code")
        expect(result.message.length).toBeGreaterThan("quint run failed with exit code 1".length)
      }
    }), { timeout: 30000 })
})

describe("Simple API: error unwrapping", () => {
  it("TraceReplayError instanceof works after run() rejects", { timeout: 30000 }, async () => {
    try {
      await run({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driver: () => ({
          actions: {}
        })
      })
      expect.unreachable("run() should have thrown")
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(SimpleTraceReplayError)
      if (e instanceof SimpleTraceReplayError) {
        expect(e._tag).toBe("TraceReplayError")
        expect(e.message).toContain("Unknown action")
      }
    }
  })

  it("StateMismatchError instanceof works after run() rejects", { timeout: 30000 }, async () => {
    try {
      await run({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driver: defineDriverSimple(
          { init: {}, Increment: { amount: ITFBigIntZod } },
          () => ({
            init: () => {},
            Increment: () => {
              // intentionally do nothing — state will mismatch
            },
            getState: () => ({ count: 999n })
          })
        ),
        stateCheck: simpleStateCheck(
          (raw) => z.object({ count: ITFBigIntZod }).parse(raw),
          (spec, impl) => spec.count === impl.count
        )
      })
      expect.unreachable("run() should have thrown")
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(SimpleStateMismatchError)
      if (e instanceof SimpleStateMismatchError) {
        expect(e._tag).toBe("StateMismatchError")
        expect(e.message).toContain("State mismatch")
      }
    }
  })

  it("handler throw is wrapped in TraceReplayError", { timeout: 30000 }, async () => {
    try {
      await run({
        spec: path.join(specDir, "counter.qnt"),
        nTraces: 1,
        maxSamples: 2,
        maxSteps: 3,
        seed: "1",
        driver: defineDriverSimple(
          { init: {}, Increment: { amount: ITFBigIntZod } },
          () => ({
            init: () => {},
            Increment: () => {
              throw new Error("handler crash")
            }
          })
        )
      })
      expect.unreachable("run() should have thrown")
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(SimpleTraceReplayError)
      if (e instanceof SimpleTraceReplayError) {
        expect(e._tag).toBe("TraceReplayError")
        expect(e.message).toContain("handler crash")
        expect(e.traceIndex).toBeDefined()
        expect(e.stepIndex).toBeDefined()
        expect(e.action).toBeDefined()
      }
    }
  })
})

const hasRustEvaluator = Option.isSome(Effect.runSync(Effect.option(locateRustEvaluator())))

// CI machines have no Rust evaluator, and these tests do not download one. They then show up
// as skipped. Install it with `quint run --backend rust` to run them.
describe.skipIf(!hasRustEvaluator)("Integration: compiledCacheDir (requires an installed Rust evaluator)", () => {
  let dir: string
  let cacheDir: string

  const write = (name: string, content: string): string => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, content)
    return file
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qc real cache "))
    cacheDir = path.join(dir, "cache")
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("replays from a cache that the first run creates and the second one hits", { timeout: 30000 }, async () => {
    const replay = async () => {
      const amounts: Array<bigint> = []
      const startedAt = performance.now()
      const { tracesReplayed } = await run({
        spec: path.join(specDir, "counter.qnt"),
        compiledCacheDir: cacheDir,
        nTraces: 4,
        maxSamples: 8,
        maxSteps: 6,
        seed: "1",
        driver: defineDriverSimple(
          { init: {}, Increment: { amount: ITFBigIntZod } },
          () => {
            let count = 0n
            return {
              init: () => {},
              Increment: ({ amount }) => {
                amounts.push(amount)
                count += amount
              },
              getState: () => ({ count })
            }
          }
        ),
        stateCheck: simpleStateCheck(
          (raw) => z.object({ count: ITFBigIntZod }).parse(raw),
          (spec, impl) => spec.count === impl.count
        )
      })
      return { amounts, tracesReplayed, elapsed: performance.now() - startedAt }
    }

    const cold = await replay()
    const [entry, ...others] = fs.readdirSync(cacheDir)
    const written = fs.statSync(path.join(cacheDir, entry)).mtimeMs
    const warm = await replay()
    // The bound is about skipped work, so one scheduling hiccup on a busy host should not fail it.
    const fastest = Math.min(warm.elapsed, (await replay()).elapsed)

    expect(others).toEqual([])
    expect(entry).toMatch(/^counter-[0-9a-f]{16}\.rust-evaluator-v[\d.]+\.json$/)
    expect(cold.tracesReplayed).toBe(4)
    expect(cold.amounts).toHaveLength(24)
    expect(warm.tracesReplayed).toBe(4)
    expect(warm.amounts).toEqual(cold.amounts)
    expect(fs.readdirSync(cacheDir)).toEqual([entry])
    expect(fs.statSync(path.join(cacheDir, entry)).mtimeMs).toBe(written)
    expect(fastest).toBeLessThan(500)
  })

  it.effect(
    "generates the traces of the Quint CLI with all defaults and a newer evaluator installed",
    () =>
      Effect.gen(function*() {
        const home = path.join(dir, "home")
        const evaluator = yield* locateRustEvaluator()
        fs.mkdirSync(path.join(home, "rust-evaluator-v999.0.0"), { recursive: true })
        fs.writeFileSync(path.join(home, "rust-evaluator-v999.0.0", path.basename(evaluator)), "")
        const installed = path.resolve(evaluator, "../..")
        for (const name of fs.readdirSync(installed).filter((entry) => entry.startsWith("rust-evaluator-"))) {
          fs.symlinkSync(path.join(installed, name), path.join(home, name), "junction")
        }
        vi.stubEnv("QUINT_HOME", home)
        const opts = { spec: path.join(specDir, "counter.qnt"), seed: "42" }
        const direct = yield* generateTraces({ ...opts, backend: "rust" })
        const missed = yield* generateTraces({ ...opts, compiledCacheDir: cacheDir })
        const hit = yield* generateTraces({ ...opts, compiledCacheDir: cacheDir })

        // Per-state #meta and the order of vars come from whichever program wrote the file.
        const semantics = (traces: typeof direct) =>
          traces.map(({ states, vars }) => ({
            states: states.map(({ "#meta": _meta, ...values }) => values),
            vars: [...vars].sort()
          }))
        expect(direct).toHaveLength(10)
        expect(semantics(missed)).toEqual(semantics(direct))
        expect(semantics(hit)).toEqual(semantics(direct))
      }),
    { timeout: 30000 }
  )

  it.effect("runs the edited spec after a change to a transitive import", () =>
    Effect.gen(function*() {
      const spec = write(
        "main.qnt",
        `module main {
  import middle.* from "./middle"
  var count: int
  action init = count' = 0
  action Bump = count' = count + amount
  action step = any { Bump }
}
`
      )
      write("middle.qnt", "module middle {\n  import leaf.* from \"./leaf\"\n  pure val amount = base\n}\n")
      const setBase = (base: string) => write("leaf.qnt", `module leaf { pure val base = ${base} }\n`)
      const firstBump = Effect.gen(function*() {
        const traces = yield* generateTraces({
          spec,
          compiledCacheDir: cacheDir,
          nTraces: 1,
          maxSamples: 1,
          maxSteps: 1,
          seed: "1"
        })
        return traces[0]?.states[1]?.["count"]
      })

      // Neither integer survives a round trip through a double.
      setBase("9007199254740993")
      expect(yield* firstBump).toEqual({ "#bigint": "9007199254740993" })
      setBase("900719925474099312345678901234567891")
      expect(yield* firstBump).toEqual({ "#bigint": "900719925474099312345678901234567891" })
      expect(fs.readdirSync(cacheDir)).toHaveLength(2)
    }), { timeout: 30000 })

  it.effect("reports a violated invariant and a spec that does not compile", () =>
    Effect.gen(function*() {
      const opts = { compiledCacheDir: cacheDir, nTraces: 1, maxSamples: 5, maxSteps: 5, seed: "1" }
      const violation = yield* Effect.flip(generateTraces({
        ...opts,
        spec: path.join(specDir, "counter.qnt"),
        invariants: ["count < 2"]
      }))
      expect(violation).toMatchObject({
        _tag: "QuintError",
        message: expect.stringContaining("invariant violation")
      })

      const entries = fs.readdirSync(cacheDir)
      const broken = yield* Effect.flip(generateTraces({
        ...opts,
        spec: write("broken.qnt", "module broken { action init = missing }\n")
      }))
      expect(broken).toMatchObject({ _tag: "QuintError", message: expect.stringContaining("missing") })
      expect(fs.readdirSync(cacheDir)).toEqual(entries)
    }), { timeout: 30000 })
})
