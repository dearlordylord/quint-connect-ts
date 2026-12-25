// Stands in for the Quint CLI. It logs each start, then pipes a payload to a process named
// like Quint's evaluator call, in several writes.
//
// FAKE_QUINT_LOG      file that receives one line per start
// FAKE_QUINT_MODE     ok | fail | silent | hang | invalid | violation | edit | install
// FAKE_QUINT_VERSION  output of --version
// FAKE_QUINT_EDIT     spec to modify in "edit" mode
import { spawn } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const args = process.argv.slice(2)
const mode = process.env.FAKE_QUINT_MODE ?? "ok"

if (args[0] === "--version") {
  console.log(process.env.FAKE_QUINT_VERSION ?? "9.9.9")
  process.exit(0)
}

appendFileSync(process.env.FAKE_QUINT_LOG, `${JSON.stringify(args)}\n`)

if (mode === "fail") {
  console.error("typechecking failed")
  process.exit(2)
}
if (mode === "silent") {
  process.exit(0)
}
if (mode === "edit") {
  appendFileSync(process.env.FAKE_QUINT_EDIT, "// edited while compiling\n")
}

if (mode === "install") {
  const dir = join(process.env.QUINT_HOME, "rust-evaluator-v1.0.0")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, process.platform === "win32" ? "quint_evaluator.exe" : "quint_evaluator"), "")
}

// `node simulate-from-stdin` runs the file of that name in the working directory.
const evaluator = spawn(process.execPath, ["simulate-from-stdin"], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), "fake-evaluator"),
  stdio: ["pipe", "ignore", "inherit"]
})
const { stdin } = evaluator
if (mode === "invalid") {
  stdin.end("{\"nruns\":1")
} else {
  // 6 MB of filler, then an integer that JSON.parse would round.
  const filler = "é".repeat(1024 * 1024)
  stdin.write("{\"nruns\":1,\"nsteps\":1,\"ntraces\":1,")
  stdin.write(Buffer.from("\"nthreads\":1,\"filler\":\""))
  stdin.write(filler, "utf8", () => {})
  stdin.write(filler, () => {})
  stdin.write(Buffer.from(filler).toString("hex"), "hex")
  stdin.write(new Uint8Array(Buffer.from("\",\"huge\":")))
  stdin.end("9007199254740993,\"seed\":1}", "utf8", () => {})
}
if (mode === "hang") {
  setInterval(() => {}, 1000)
} else {
  evaluator.on("close", () => process.exit(mode === "violation" ? 1 : 0))
}
