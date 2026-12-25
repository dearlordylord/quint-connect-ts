// Runs one cache lookup from the TypeScript sources in its own Node process.
// usage: node compile-in-process.mjs <spec> <cacheDir> <quintBin>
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

const { compileEvaluatorInput } = await import("../../src/index.ts")
const [spec, cacheDir, quintBin] = process.argv.slice(2)
console.log(JSON.stringify(await compileEvaluatorInput({ spec, cacheDir, quintBin })))
