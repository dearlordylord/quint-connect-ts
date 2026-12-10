# Project Instructions

Rules are reflexive: when adding a rule, apply it immediately.

## Package Manager

Use `pnpm`, not npm. Prefer package.json scripts over raw commands (e.g., `pnpm typecheck` not `pnpm tsc --noEmit`).

## Branches

`master` is the Effect 4 development and release branch. The former `effect-4` branch is retired. Version 2.x packages remain available for Effect 3 consumers.

## Verification

Run before considering work complete:
1. `pnpm run ci`

## Type Safety

Type casts (`as T`) are a sin. Avoid them. All data crossing system boundaries (APIs, ITF files, CLI output) must be strongly typed with Effect Schema.

## Effect Best Practices

- Use `Effect.gen` for async/sequential composition
- Use `Schema.TaggedError` for all error types
- Use `Effect.scoped` for resource management (temp directories)
- No `as` casts — parse with Schema at boundaries
- Services via `Context.Service` when needed

## Architecture

- `src/itf/` — ITF Option/MbtMeta schemas; ITF type decoders via `@firfi/itf-trace-parser`
- `src/driver/` — Driver interface, Config, ActionDef types
- `src/cli/` — Quint CLI subprocess spawning and trace file reading
- `src/runner/` — Trace replay orchestration and state comparison
- `src/simple.ts` — Simple (non-Effect) API: `run`, `defineDriver` (Standard Schema picks)
- `src/effect.ts` — Effect API: `defineDriver` (Effect Schema picks), re-exports
- `src/index.ts` — Default entry point, re-exports simple API

Dual entry points: `@firfi/quint-connect` (simple) and `@firfi/quint-connect/effect` (Effect).

## Key Design Decisions

- **Backend**: Default is `typescript` (works everywhere, no extra deps). Known bug with non-disjunctive step actions. `rust` backend requires separate evaluator download.
- **State comparison**: Full comparison after every step (Rust feature parity)
- **Framework-agnostic**: Throws on failure, works with any test runner
- **Temp directory**: Effect-managed scoped resource, auto-cleanup
- **ITF types**: Via `@firfi/itf-trace-parser`; Quint-specific schemas (ItfOption, MbtMeta) in `src/itf/`
- **Dual API**: Simple API (default) wraps Effect internals; Effect API for advanced users
- **Releases**: Use `pnpm changeset` to describe changes, `pnpm local-release` to version + publish
