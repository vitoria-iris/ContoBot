/**
 * The Linux installers (`.deb` and `.AppImage`) built on this computer, numbered like the Mac's
 * (package-mac-local.ts): `bun run package:linux:local`. `--reuse-resources` keeps the server's files and the programs
 * an earlier run left in `resources/`. What was built is opened and checked before it is called done
 * (linux-package.ts): the name and the version inside must be the app's.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND_NAME } from "@contobot/i18n/brand";
import { AGENT_BROWSER_SHA256, agentBrowserUrl } from "../../../packages/adapters/src/machine-protocol";
import pkg from "../package.json";
import { packageProblems, readAppImage, readDeb } from "./linux-package";
import { buildCount, buildRevision, numberedConfig } from "./local-build";

if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Use um Linux x64.");
const desktop = resolve(import.meta.dir, "..");
const root = resolve(desktop, "../..");
process.chdir(desktop);
const run = (cmd: string[], cwd = desktop) => {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${cmd[0]} falhou`);
};
const bun = [process.execPath, "--no-env-file"];
const revision = buildRevision(process.argv, root);
const build = buildCount(process.argv, root, revision);
const bins = join(desktop, "resources/binaries");
if (!process.argv.includes("--reuse-resources")) {
  mkdirSync(bins, { recursive: true });
  const stage = join(desktop, "resources/native-stage");
  run([...bun, "scripts/native-package.ts", "folders", "--out", stage, "--version", "local"], root);
  rmSync("resources/native", { recursive: true, force: true });
  renameSync(join(stage, "agentes/local"), "resources/native");
  // The baseline build: some x64 CPUs lack AVX2.
  run(
    [
      ...bun,
      "build",
      "--compile",
      "--target=bun-linux-x64-baseline",
      "apps/server/runner/main.ts",
      "--outfile",
      join(bins, "agentes-runner"),
    ],
    root,
  );
  run([...bun, "scripts/fetch-agent-desktop.ts", bins, "x86_64-unknown-linux-gnu"]);
  const arch = "linux-x64";
  const response = await fetch(agentBrowserUrl(arch));
  if (!response.ok) throw new Error(`agent-browser HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== AGENT_BROWSER_SHA256[arch])
    throw new Error("agent-browser inválido");
  writeFileSync(join(bins, "agent-browser"), bytes);
  chmodSync(join(bins, "agent-browser"), 0o755);
}
for (const file of [
  "native/server/native.js",
  "native/web/index.html",
  "native/licenses/npm",
  ...["agent-browser", "agentes-runner", "agent-desktop"].map((x) => `binaries/${x}`),
]) {
  if (!existsSync(`resources/${file}`)) throw new Error(`Falta ${file}`);
}
run([...bun, "scripts/install-electron.ts"]);
run([...bun, "scripts/icons.ts"]);
run(["node_modules/.bin/electron-vite", "build"]);
run([...bun, "scripts/verify-preload.ts"]);
const settings = Bun.YAML.parse(readFileSync("electron-builder.yml", "utf8")) as Record<string, unknown>;
const config = numberedConfig(settings, pkg.version, build);
mkdirSync("release", { recursive: true });
writeFileSync("release/local-linux.json", JSON.stringify(config));
run([
  "node_modules/.bin/electron-builder",
  "--config",
  "release/local-linux.json",
  "--linux",
  "AppImage",
  "deb",
  "--x64",
  "--publish",
  "never",
]);
const { version } = config.extraMetadata;
const deb = join(desktop, `release/${BRAND_NAME}_${version}_amd64.deb`);
const appImage = join(desktop, `release/${BRAND_NAME}_${version}_x86_64.AppImage`);
const expected = { name: BRAND_NAME, version, desktopName: pkg.desktopName };
const problems = [
  ...packageProblems(readDeb(deb), expected).map((p) => `.deb: ${p}`),
  ...packageProblems(readAppImage(appImage), expected).map((p) => `.AppImage: ${p}`),
];
if (problems.length > 0) throw new Error(`O instalador não diz o que é:\n${problems.join("\n")}`);
console.log(`${BRAND_NAME} ${version} (${revision})\n${deb}\n${appImage}`);
