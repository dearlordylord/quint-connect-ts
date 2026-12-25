// Stands in for the Quint CLI. It logs each start, then pipes a payload in several writes to
// the evaluator release that it pins. Like Quint, it installs that release when it is missing.
//
// FAKE_QUINT_LOG      file that receives one line per start
// FAKE_QUINT_MODE     ok | fail | silent | hang | invalid | incomplete | violation | edit
//                     | blank-evaluator | no-evaluator (tamper with the captured evaluator path)
// FAKE_QUINT_VERSION  output of --version
// FAKE_QUINT_EDIT     spec to modify in "edit" mode
// FAKE_QUINT_EVALUATOR         evaluator release that this Quint pins
// FAKE_QUINT_EVALUATOR_BINARY  Node.js executable to install as the evaluator
// FAKE_QUINT_HOME              overrides QUINT_HOME, as a wrapper around Quint could
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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

const isWindows = process.platform === "win32"
const evaluatorDir = join(
  process.env.FAKE_QUINT_HOME ?? process.env.QUINT_HOME,
  `rust-evaluator-${process.env.FAKE_QUINT_EVALUATOR ?? "v1.0.0"}`
)
const evaluatorPath = join(evaluatorDir, isWindows ? "quint_evaluator.exe" : "quint_evaluator")
if (!existsSync(evaluatorPath)) {
  mkdirSync(evaluatorDir, { recursive: true })
  const install = isWindows ? linkSync : symlinkSync
  install(process.env.FAKE_QUINT_EVALUATOR_BINARY, evaluatorPath)
}

// The evaluator is Node.js, so this runs the file of that name in the working directory.
const evaluator = spawn(evaluatorPath, ["simulate-from-stdin"], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), "fake-evaluator"),
  stdio: ["pipe", "ignore", "inherit"]
})
const evaluatorRecord = `${process.env.QUINT_CONNECT_CAPTURE_TMP}.evaluator`
if (mode === "blank-evaluator") {
  writeFileSync(evaluatorRecord, "\n")
}
if (mode === "no-evaluator") {
  rmSync(evaluatorRecord)
}
const { stdin } = evaluator
if (mode === "invalid") {
  stdin.end("{\"nruns\":1")
} else if (mode === "incomplete") {
  stdin.end("{\"parsed\":{},\"nruns\":1,\"nsteps\":1,\"ntraces\":1}")
} else {
  // 6 MB of filler, then an integer that JSON.parse would round.
  const filler = "é".repeat(1024 * 1024)
  stdin.write("{\"parsed\":{},\"nruns\":1,\"nsteps\":1,\"ntraces\":1,")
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
