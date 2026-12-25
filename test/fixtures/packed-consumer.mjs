import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const effect = await import("effect")
const environment = effect.Schema.decodeUnknownSync(effect.Schema.Struct({
  PACKED_CONSUMER_QUINT_BIN: effect.Schema.String,
  PACKED_CONSUMER_SPEC: effect.Schema.String,
  PACKED_CONSUMER_PACKAGE_VERSION: effect.Schema.String,
  PACKED_CONSUMER_PARSER_VERSION: effect.Schema.String
}))(process.env)

await assert.rejects(
  import("zod"),
  (input) => {
    const error = effect.Schema.decodeUnknownOption(effect.Schema.Struct({
      message: effect.Schema.String
    }))(input)
    return effect.Option.isSome(error) && /(?:package|module) ['"]?zod/iu.test(error.value.message)
  },
  "The Effect-only consumer unexpectedly resolved Zod"
)

const [main, effectApi, vitestApi, vitestSimpleApi] = await Promise.all([
  import("@firfi/quint-connect"),
  import("@firfi/quint-connect/effect"),
  import("@firfi/quint-connect/vitest"),
  import("@firfi/quint-connect/vitest-simple")
])

assert.equal(typeof main.run, "function")
assert.equal(typeof effectApi.quintRun, "function")
assert.equal(typeof vitestApi.quintIt, "function")
assert.equal(typeof vitestSimpleApi.quintTest, "function")

const installedManifest = effect.Schema.decodeUnknownSync(effect.Schema.fromJsonString(effect.Schema.Struct({
  version: effect.Schema.String,
  dependencies: effect.Schema.Struct({ "@firfi/itf-trace-parser": effect.Schema.String })
})))(await readFile(new URL("../package.json", import.meta.resolve("@firfi/quint-connect")), "utf8"))
assert.equal(installedManifest.version, environment.PACKED_CONSUMER_PACKAGE_VERSION)
assert.equal(installedManifest.dependencies["@firfi/itf-trace-parser"], environment.PACKED_CONSUMER_PARSER_VERSION)

const expectedAmount = 900719925474099312345678901234567890n
const amounts = []
const replay = (options) => effect.Effect.runPromise(effectApi.quintRun({
  spec: environment.PACKED_CONSUMER_SPEC,
  nTraces: 1,
  maxSamples: 2,
  maxSteps: 3,
  seed: "1",
  quintBin: environment.PACKED_CONSUMER_QUINT_BIN,
  ...options,
  driverFactory: effectApi.defineDriver(
    { init: {}, AddHuge: { amount: effectApi.ITFBigInt } },
    () => {
      let count = 0n
      return {
        init: () => effect.Effect.void,
        AddHuge: ({ amount }) => effect.Effect.sync(() => {
          amounts.push(amount)
          count += amount
        }),
        getState: () => effect.Effect.succeed({ count })
      }
    }
  ),
  stateCheck: effectApi.stateCheck(
    (raw) => effect.Schema.decodeUnknownEffect(
      effect.Schema.Struct({ count: effectApi.ITFBigInt })
    )(raw).pipe(effect.Effect.orDie),
    (specState, implementationState) => specState.count === implementationState.count
  )
}))

const result = await replay({})
assert.equal(result.seed, "1")
assert.ok(result.tracesReplayed > 0)

assert.ok(amounts.length > 0)
assert.ok(amounts.every((amount) => amount === expectedAmount))

// The capture preload is resolved relative to the installed package, so compile through it.
const quintHome = process.env.QUINT_HOME ?? join(homedir(), ".quint")
const hasRustEvaluator = existsSync(quintHome)
  && readdirSync(quintHome).some((name) => name.startsWith("rust-evaluator-"))
if (hasRustEvaluator) {
  const compiledCacheDir = join(process.cwd(), "compiled cache")
  amounts.length = 0
  assert.ok((await replay({ compiledCacheDir })).tracesReplayed > 0)
  assert.ok(amounts.length > 0)
  assert.ok(amounts.every((amount) => amount === expectedAmount))
  const cached = await main.compileEvaluatorInput({
    spec: environment.PACKED_CONSUMER_SPEC,
    cacheDir: compiledCacheDir,
    quintBin: environment.PACKED_CONSUMER_QUINT_BIN
  })
  assert.equal(cached.cacheHit, true)
  console.log("Compiled cache check passed")
} else {
  console.log(`Compiled cache check SKIPPED: no Rust evaluator in ${quintHome}`)
}
