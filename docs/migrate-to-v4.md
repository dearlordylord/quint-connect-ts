# Migrate to version 4

Version 4 requires Effect `^4.1.4` and Node.js 22.19.0 or newer. Version 3 is skipped so the package and Effect major versions match.

1. Update the package and your Effect runtime:

   ```sh
   pnpm add @firfi/quint-connect@^4 effect@^4.1.4
   ```

2. If you use `quintIt`, update its test dependencies:

   ```sh
   pnpm add -D @effect/vitest@^4.1.4 vitest@5.1.0
   ```

3. Replace `Schema.decodeUnknown(schema)(value)` with `Schema.decodeUnknownEffect(schema)(value)` in Effect drivers and state checks.

4. Replace application service declarations that use `Context.Tag` with Effect 4's `Context.Service` API.

5. Keep action-pick codecs and codecs passed to `ItfOption` free of decoder service requirements. Driver handlers and state deserializers can still require services.

6. Run your model-based tests and check the installed dependency graph with `pnpm list effect --depth Infinity`.

The Simple API keeps its existing call shape. Both the runtime and peer dependency ranges are `^4.1.4`. The lockfile records the version used by repository tests.

For Effect 3 projects, use `@firfi/quint-connect@^2`. Existing version 2 packages remain available.

Development and stable releases use `master`. The separate `effect-4` branch and `effect4` prerelease channel receive no new releases.
