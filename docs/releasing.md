# Publish version 4

Publish `@firfi/quint-connect@4.0.0` from `master`. The repository contains the release version and changelog, with Changesets prerelease mode disabled.

1. Merge the Effect 4 migration into `master` after all required checks pass.
2. Check out the merged commit and install its lockfile:

   ```sh
   pnpm install --frozen-lockfile
   ```

3. Run the release checks on that commit:

   ```sh
   pnpm run ci
   pnpm test:packed-consumer
   PACKED_CONSUMER_EFFECT=4.1.4 pnpm test:packed-consumer:built
   PACKED_CONSUMER_RUNTIME=bun pnpm test:packed-consumer:built
   ```

4. Publish through the authenticated release account:

   ```sh
   pnpm exec changeset publish --tag latest
   ```

   The publish lifecycle runs the CI and packed-consumer checks again.

5. Verify the registry metadata:

   ```sh
   pnpm view @firfi/quint-connect dist-tags --json
   pnpm view @firfi/quint-connect@4.0.0 dependencies peerDependencies engines --json
   ```

   `latest` must resolve to `4.0.0`. Both Effect ranges must be `^4.1.4`.

6. Remove the retired channel after version 4 is available:

   ```sh
   pnpm dist-tag rm @firfi/quint-connect effect4
   ```

Keep the existing version 2 releases available for Effect 3 consumers. Mark the `effect-4` branch as retired in repository workflows and stop merging new work into it.

To restore version 2 as the default install, move `latest` back to `2.1.1`. Keep both published versions available:

```sh
pnpm dist-tag add @firfi/quint-connect@2.1.1 latest
```

For later releases, add a changeset and use `pnpm local-release` to version and publish it.
