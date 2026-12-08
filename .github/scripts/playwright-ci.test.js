"use strict"

const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const { createHash } = require("node:crypto")
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { join } = require("node:path")
const { test } = require("node:test")

const workflow = readFileSync(join(__dirname, "../workflows/ci.yml"), "utf8")

function runStep(name, { cwd, env, setup = "" } = {}) {
  const step = workflow.split("      - name: " + name + "\n")[1]?.split("\n      - name: ")[0]
  const script = step?.match(/ {8}run: \|\n((?: {10}[^\n]*\n|\n)+)/)?.[1]

  assert.ok(script, "Missing shell step: " + name)
  const outputDirectory = mkdtempSync(join(tmpdir(), "playwright-ci-output-"))
  const outputPath = join(outputDirectory, "output")

  try {
    execFileSync("bash", ["-c", setup + "\n" + script.replace(/^ {10}/gm, "")], {
      cwd,
      env: { ...process.env, ...env, GITHUB_OUTPUT: outputPath },
      stdio: ["ignore", "pipe", "pipe"]
    })
    return readFileSync(outputPath, "utf8")
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true })
  }
}

test("plans runner checks independently of the browser shards", () => {
  for (const [enabled, count, shards] of [
    ["false", "4", "[0]"],
    ["true", "1", "[0,1]"],
    ["true", "4", "[0,1,2,3,4]"]
  ]) {
    assert.equal(
      runStep("Plan browser-test shards", { env: { BROWSER_TEST_SHARDS: count, RUN_BROWSER_TEST: enabled } }),
      "shards=" + shards + "\n"
    )
  }
})

test("runs browser tests with the container root user's own home so Firefox can launch", () => {
  const step = workflow.split("      - name: Run browser tests\n")[1]?.split("\n      - name: ")[0]

  assert.match(step, /\n {10}HOME: \/root\n/)
})

test("resolves the caller's locked Playwright version to an image pinned by digest", t => {
  const cwd = mkdtempSync(join(tmpdir(), "playwright-ci-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))

  const lockfilePath = join(cwd, "package-lock.json")
  const manifest = '{"schemaVersion":2,"manifests":[]}'
  const digest = createHash("sha256").update(manifest).digest("hex")
  const setup = [
    "curl() {",
    '  while [[ "$1" != --output ]]; do shift; done',
    '  [[ "${@: -1}" == https://mcr.microsoft.com/v2/playwright/manifests/v1.64.1-noble ]] || return 9',
    '  printf "%s" "$MANIFEST" > "$2"',
    "}",
    "if ! command -v sha256sum >/dev/null; then sha256sum() { shasum -a 256; }; fi"
  ].join("\n")

  writeFileSync(lockfilePath, JSON.stringify({ packages: { "node_modules/@playwright/test": { version: "1.64.1" } } }))
  assert.equal(
    runStep("Resolve Playwright image", { cwd, env: { MANIFEST: manifest }, setup }),
    "image=mcr.microsoft.com/playwright:v1.64.1-noble@sha256:" + digest + "\n"
  )

  writeFileSync(
    lockfilePath,
    JSON.stringify({ packages: { "node_modules/@playwright/test": { version: "1.64.1\n" } } })
  )
  assert.throws(
    () => runStep("Resolve Playwright image", { cwd, setup }),
    /must lock @playwright\/test to a released version/
  )
})
