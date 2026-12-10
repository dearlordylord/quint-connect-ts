# Migrate to version 3

Version 3 makes Effect 4 the main release line. Use Node.js 22.19.0 or newer.

1. Update the package and your Effect runtime:

   ```sh
   pnpm add @firfi/quint-connect@^3 effect@^4.1.4
   ```

2. If you use `quintIt`, update its test dependencies:

   ```sh
   pnpm add -D @effect/vitest@^4.1.4 vitest@5.1.0
   ```

3. Replace `Schema.decodeUnknown(schema)(value)` with `Schema.decodeUnknownEffect(schema)(value)` in Effect drivers and state checks.

4. Replace application service declarations that use `Context.Tag` with Effect 4's `Context.Service` API.

5. Keep action-pick codecs and codecs passed to `ItfOption` free of decoder service requirements. Driver handlers and state deserializers can still require services.

6. Run your model-based tests and check the installed dependency graph with `pnpm list effect --depth Infinity`.

The Simple API keeps its existing call shape. The Effect runtime and peer ranges are `^4.1.4`. The lockfile records the version tested in this repository.

Effect 3 projects must keep `@firfi/quint-connect@^2`. Existing version 2 packages remain available.

Development and stable releases use `master`. The separate `effect-4` branch and `effect4` prerelease channel receive no new releases.
