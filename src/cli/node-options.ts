/**
 * Append a `--require` to NODE_OPTIONS. Node splits the variable on spaces and, inside
 * double quotes, treats a backslash as an escape, so a Windows path needs both.
 */
export const appendNodeRequire = (nodeOptions: string | undefined, path: string): string =>
  [nodeOptions, `--require "${path.replace(/[\\"]/g, "\\$&")}"`].filter(Boolean).join(" ")
