---
"@firfi/quint-connect": minor
---

Add `compiledCacheDir` (and the `QUINT_COMPILED_CACHE_DIR` default) to run mode. The first run compiles the spec with Quint, and later runs send the cached result straight to the Rust evaluator until the spec, a transitive import, a compile option, or the Quint version changes. A cached run uses the evaluator release that the selected Quint pins, and gives the same traces for a seed as an uncached Rust run. `compileEvaluatorInput` and, in the Effect API, `ensureCompiledEvaluatorInput` fill the cache ahead of time.

Runs from a compiled input now fail when `maxSamples` (default 10000) is below `nTraces` (default 10) instead of returning fewer traces. An evaluator that exits before it reads its input no longer crashes the host process. These runs report an invariant violation as such, accept a seed equal to the one already stored in the input, look for evaluators under `QUINT_HOME`, and prefer evaluator `v0.10.0` over `v0.9.0` and a release over its prereleases. Traces list each variable once, which Quint 0.35.0 does not.
