import { satisfies } from "semver"

const dependencyEntries = (tree, entries = []) => {
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, dependency] of Object.entries(tree[section] ?? {})) {
      if (typeof dependency !== "object" || dependency === null) continue
      entries.push({
        name,
        path: dependency.path,
        overridden: dependency.overridden,
        version: dependency.version
      })
      dependencyEntries(dependency, entries)
    }
  }
  return entries
}

const directDependency = (node, name) => node?.dependencies?.[name]

const hasNonEmptyPath = (path) => typeof path === "string" && path.trim().length > 0

const requirePath = (problems, label, path) => {
  if (hasNonEmptyPath(path)) return true
  problems.push(`${label} path is missing or invalid`)
  return false
}

export const validatePackedConsumerGraph = (dependencyTree, packedManifest) => {
  const problems = []
  const packedName = packedManifest.name
  const packedVersion = packedManifest.version
  const parserName = "@firfi/itf-trace-parser"
  const expectedParserVersion = packedManifest.dependencies?.[parserName]
  const effectRange = packedManifest.dependencies?.effect
  const supportsEffect = (version) => typeof version === "string" && typeof effectRange === "string" && satisfies(version, effectRange)
  const packedNode = directDependency(dependencyTree, packedName)

  if (packedNode === undefined) {
    return [`packed consumer does not contain direct dependency ${packedName}`]
  }
  if (packedNode.version !== packedVersion) {
    problems.push(`packed consumer resolved ${packedName}@${String(packedNode.version)} instead of ${packedVersion}`)
  }

  const packedEffect = directDependency(packedNode, "effect")
  let packedEffectPathValid = false
  if (packedEffect === undefined) {
    problems.push("packed package does not expose its direct Effect dependency in the installed graph")
  } else {
    packedEffectPathValid = requirePath(problems, "packed package direct Effect runtime", packedEffect.path)
    if (!supportsEffect(packedEffect.version)) {
      problems.push(`packed package resolved Effect ${String(packedEffect.version)} instead of ${effectRange}`)
    }
  }

  const consumerEffect = directDependency(dependencyTree, "effect")
  if (consumerEffect !== undefined && packedEffectPathValid && consumerEffect.path !== packedEffect.path) {
    problems.push("consumer and packed package do not resolve to the same Effect runtime")
  }

  const packedParser = directDependency(packedNode, parserName)
  if (packedParser === undefined) {
    problems.push("packed package does not expose its direct parser dependency in the installed graph")
  } else {
    if (packedParser.version !== expectedParserVersion) {
      problems.push(`packed package resolved parser ${String(packedParser.version)} instead of ${expectedParserVersion}`)
    }
    const parserEffect = directDependency(packedParser, "effect")
    let parserEffectPathValid = false
    if (parserEffect === undefined) {
      problems.push("published parser peer is absent from the packed dependency graph")
    } else {
      parserEffectPathValid = requirePath(problems, "published parser peer", parserEffect.path)
      if (!supportsEffect(parserEffect.version)) {
        problems.push(`published parser peer resolved Effect ${String(parserEffect.version)} instead of ${effectRange}`)
      }
      if (packedEffectPathValid && parserEffectPathValid && parserEffect.path !== packedEffect.path) {
        problems.push("published parser peer does not resolve to the packed package's direct Effect runtime")
      }
    }
  }

  const entries = dependencyEntries(packedNode)
  if (entries.some((entry) => entry.overridden === true)) {
    problems.push("packed dependency graph contains an override")
  }

  const effectEntries = entries.filter(({ name }) => name === "effect")
  const effectVersions = new Set(effectEntries.map(({ version }) => version))
  const effectPaths = new Set()
  const effectPathsValid = effectEntries.every((entry) => {
    if (!requirePath(problems, "Effect dependency node", entry.path)) return false
    effectPaths.add(entry.path)
    return true
  })
  if (effectVersions.size !== 1 || !Array.from(effectVersions).every(supportsEffect)) {
    problems.push("packed package dependency graph must resolve one Effect version satisfying its manifest range")
  }
  if (effectPathsValid && effectPaths.size !== 1) {
    problems.push("packed package dependency graph resolved more than one Effect runtime path")
  }

  return problems
}
