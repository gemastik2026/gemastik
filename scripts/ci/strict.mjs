import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { EXPECTED_TOOL_VERSIONS } from "./policy-requirements.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("Perintah CI wajib tersedia");
const windowsNpm = process.platform === "win32" && command === "npm";
const npmCli =
  process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const child = spawn(
  windowsNpm ? process.execPath : command,
  windowsNpm ? [npmCli, ...args] : args,
  {
    stdio: ["inherit", "pipe", "pipe"],
    env: {
      ...process.env,
      PYTHONWARNINGS: "error,ignore::ResourceWarning",
      npm_config_loglevel: "warn",
      npm_config_engine_strict: "true",
      npm_config_strict_peer_deps: "true",
      npm_config_legacy_peer_deps: "false",
    },
  },
);
const diagnostic =
  /^(?:npm\s+(?:warn(?:ing)?\b|err!|error\b)|(?:pip\s+)?(?:warn(?:ing)?|error|fatal)(?:\s|:|$)|\[(?:warn(?:ing)?|error)\]|(?:\(node:\d+\)\s*)?(?:\[[\w-]+\]\s*)?\w*warning:|.+:\d+:\s*\w*warning:|\u26a0|\u2718 \[ERROR\]|\u25b2 \[WARNING\])/i;
const pinnedDeprecated = new RegExp(
  "^npm warn deprecated (" +
    Object.keys(EXPECTED_TOOL_VERSIONS)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|") +
    ")@(" +
    Object.values(EXPECTED_TOOL_VERSIONS).join("|") +
    "):",
);
let failed = false;
for (const [input, output] of [
  [child.stdout, process.stdout],
  [child.stderr, process.stderr],
]) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    output.write(line + "\n");
    const clean = stripVTControlCharacters(line).trimStart();
    if (diagnostic.test(clean) && !pinnedDeprecated.test(clean)) failed = true;
  });
}
child.on("error", (error) => {
  console.error(error.message);
  failed = true;
});
child.on("close", (code) => {
  if (failed) console.error("CI menolak peringatan atau galat dari " + command);
  process.exitCode = code === 0 && failed ? 1 : (code ?? 1);
});
