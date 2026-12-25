// Runs one cache lookup from the TypeScript sources in its own Node process.
// usage: node compile-in-process.mjs <spec> <cacheDir> <quintBin>
// An IPC message makes it call process.exit() in the middle of the lookup.
import { registerHooks } from "node:module"

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      specifier.startsWith(".") && context.parentURL?.includes("/src/")
        ? specifier.replace(/\.js$/, ".ts")
        : specifier,
      context
    )
})

process.once("message", () => process.exit(0))

const { compileEvaluatorInput } = await import("../../src/index.ts")
const [spec, cacheDir, quintBin] = process.argv.slice(2)
console.log(JSON.stringify(await compileEvaluatorInput({ spec, cacheDir, quintBin })))
