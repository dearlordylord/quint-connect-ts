import assert from "node:assert/strict"
import test from "node:test"

import { validatePackedConsumerGraph } from "./packed-consumer-graph.mjs"

const packedManifest = {
  name: "@firfi/quint-connect",
  version: "3.0.0",
  dependencies: {
    "@firfi/itf-trace-parser": "0.2.0-effect4.1",
    effect: "^4.1.4"
  }
}

const effect = {
  path: "/consumer/node_modules/.pnpm/effect@4.1.4/node_modules/effect",
  version: "4.1.4"
}

const parser = {
  dependencies: { effect },
  path: "/consumer/node_modules/.pnpm/@firfi+itf-trace-parser@0.2.0-effect4.1_effect@4.1.4/node_modules/@firfi/itf-trace-parser",
  version: "0.2.0-effect4.1"
}

const validTree = {
  dependencies: {
    "@firfi/quint-connect": {
      dependencies: { "@firfi/itf-trace-parser": parser, effect },
      version: "3.0.0"
    },
    unrelated: {
      dependencies: { effect },
      version: "1.0.0"
    }
  }
}

test("accepts the packed package's direct dependency graph", () => {
  assert.deepEqual(validatePackedConsumerGraph(validTree, packedManifest), [])
})

test("does not accept an unrelated node that happens to contain Effect", () => {
  const unrelatedTree = {
    dependencies: {
      unrelated: validTree.dependencies.unrelated
    }
  }

  assert.deepEqual(validatePackedConsumerGraph(unrelatedTree, packedManifest), [
    "packed consumer does not contain direct dependency @firfi/quint-connect"
  ])
})

test("rejects a parser peer that resolves to a different Effect runtime", () => {
  const mismatchedParser = {
    ...parser,
    dependencies: {
      effect: {
        ...effect,
        path: "/consumer/node_modules/.pnpm/effect@4.1.3/node_modules/effect",
        version: "4.1.3"
      }
    }
  }
  const mismatchedTree = {
    dependencies: {
      "@firfi/quint-connect": {
        ...validTree.dependencies["@firfi/quint-connect"],
        dependencies: {
          "@firfi/itf-trace-parser": mismatchedParser,
          effect
        }
      }
    }
  }

  const problems = validatePackedConsumerGraph(mismatchedTree, packedManifest)
  assert.ok(problems.some((problem) => problem.includes("published parser peer resolved Effect")))
  assert.ok(problems.some((problem) => problem.includes("does not resolve to the packed package's direct Effect runtime")))
})

test("rejects missing Effect and parser peer paths before runtime identity checks", () => {
  const missingPathEffect = { ...effect, path: undefined }
  const missingPathParser = {
    ...parser,
    dependencies: {
      effect: { ...effect, path: undefined }
    }
  }
  const missingPathTree = {
    dependencies: {
      "@firfi/quint-connect": {
        ...validTree.dependencies["@firfi/quint-connect"],
        dependencies: {
          "@firfi/itf-trace-parser": missingPathParser,
          effect: missingPathEffect
        }
      }
    }
  }

  const problems = validatePackedConsumerGraph(missingPathTree, packedManifest)
  assert.ok(problems.some((problem) => problem.includes("packed package direct Effect runtime path is missing or invalid")))
  assert.ok(problems.some((problem) => problem.includes("published parser peer path is missing or invalid")))
  assert.ok(problems.some((problem) => problem.includes("Effect dependency node path is missing or invalid")))
})

const treeWithEffect = (version) => {
  const runtime = { version, path: `/consumer/node_modules/.pnpm/effect@${version}/node_modules/effect` }
  return {
    dependencies: {
      "@firfi/quint-connect": {
        version: packedManifest.version,
        dependencies: {
          effect: runtime,
          "@firfi/itf-trace-parser": { ...parser, dependencies: { effect: runtime } }
        }
      }
    }
  }
}

test("accepts a newer compatible Effect release", () => {
  assert.deepEqual(validatePackedConsumerGraph(treeWithEffect("4.2.1"), packedManifest), [])
})

test("rejects Effect releases outside the supported range", () => {
  for (const version of ["3.22.6", "4.1.3", "5.0.0", "4.2.0-rc.1"]) {
    const problems = validatePackedConsumerGraph(treeWithEffect(version), packedManifest)
    assert.ok(problems.some((problem) => problem.includes("packed package resolved Effect")), version)
  }
})

test("rejects a consumer using a different copy of the same Effect version", () => {
  const tree = {
    dependencies: {
      ...validTree.dependencies,
      effect: { ...effect, path: "/consumer/other/node_modules/effect" }
    }
  }
  assert.ok(validatePackedConsumerGraph(tree, packedManifest).includes(
    "consumer and packed package do not resolve to the same Effect runtime"
  ))
})
