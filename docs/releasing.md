# Publish version 3

The candidate package is `@firfi/quint-connect@3.0.0`. Its version and changelog are already prepared. Changesets prerelease mode is off.

1. Merge the Effect 4 mainline pull request into `master` after all required checks pass.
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

4. Publish the prepared version through the authenticated release account:

   ```sh
   pnpm exec changeset publish --tag latest
   ```

   The publish lifecycle runs the CI and packed-consumer checks again.

5. Verify the registry metadata:

   ```sh
   pnpm view @firfi/quint-connect dist-tags --json
   pnpm view @firfi/quint-connect@3.0.0 dependencies peerDependencies engines --json
   ```

   `latest` must resolve to `3.0.0`. Both Effect ranges must be `^4.1.4`.

6. Remove the retired channel after version 3 is available:

   ```sh
   pnpm dist-tag rm @firfi/quint-connect effect4
   ```

Keep the existing version 2 releases available for Effect 3 consumers. Mark the `effect-4` branch as retired in repository workflows and stop merging new work into it.

If version 3 needs to be withdrawn from the default install path, restore the previous tag without unpublishing either version:

```sh
pnpm dist-tag add @firfi/quint-connect@2.1.1 latest
```

For later releases, add a changeset and use `pnpm local-release` to version and publish it.
