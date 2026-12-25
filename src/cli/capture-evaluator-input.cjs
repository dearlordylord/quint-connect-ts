"use strict"

// Preloaded into the Quint CLI by compiled-evaluator-cache.ts. Records which Rust evaluator
// Quint starts, and copies the exact bytes that Quint pipes to it. The payload is never parsed
// here, because JSON.parse would round the integer literals that exceed the double range.

const childProcess = require("node:child_process")
const { writeFileSync } = require("node:fs")
const { syncBuiltinESMExports } = require("node:module")
const { resolve } = require("node:path")

const capturePath = process.env.QUINT_CONNECT_CAPTURE_TMP

const toBuffer = (chunk, encoding) =>
  typeof chunk === "string"
    ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
    // The caller may reuse its memory after the write, so take a copy.
    : Buffer.from(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))

const captureStdin = (stdin) => {
  const chunks = []
  const { end, write } = stdin

  stdin.write = function(chunk, encoding, ...rest) {
    chunks.push(toBuffer(chunk, encoding))
    return write.call(this, chunk, encoding, ...rest)
  }
  stdin.end = function(chunk, encoding, ...rest) {
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
      chunks.push(toBuffer(chunk, encoding))
    }
    stdin.write = write
    stdin.end = end
    writeFileSync(capturePath, Buffer.concat(chunks))
    return end.call(this, chunk, encoding, ...rest)
  }
}

if (capturePath) {
  const { spawn } = childProcess
  childProcess.spawn = function(command, args, ...rest) {
    const child = spawn.call(this, command, args, ...rest)
    if (Array.isArray(args) && args[0] === "simulate-from-stdin" && child.stdin) {
      writeFileSync(`${capturePath}.evaluator`, resolve(command))
      captureStdin(child.stdin)
    }
    return child
  }
  syncBuiltinESMExports()
}
