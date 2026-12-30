/**
 * What every installer built on a person's computer shares (package-mac-local.ts, package-linux-local.ts): the revision
 * it is built from, its number, and the version written inside the app. `electron-builder` run by hand skips this, and
 * the app then says only the `version` of package.json, the same for every build.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { buildNumber, CLONE_FOLDERS, contobotVersion } from "../electron/shared/contobot-version";

const after = (args: readonly string[], flag: string): string | null =>
  args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? "") : null;

/** The commit being built: `--revision`, else the checkout's own. */
export function buildRevision(args: readonly string[], root: string): string {
  const revision =
    after(args, "--revision") ?? Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root }).stdout.toString().trim();
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Revisão desconhecida");
  return revision;
}

/**
 * The build's number: the revision's commit count on main (electron/shared/contobot-version.ts). The GitHub update
 * passes it (`--build`, its snapshot has no git history); otherwise it is counted here, or in the local clone.
 */
export function buildCount(args: readonly string[], root: string, revision: string): number {
  const said = after(args, "--build");
  if (said !== null) {
    const n = buildNumber(said);
    if (n !== null) return n;
    throw new Error("Número da versão desconhecido");
  }
  for (const dir of [root, ...CLONE_FOLDERS.map((parts) => join(homedir(), ...parts))]) {
    const out = Bun.spawnSync(["git", "rev-list", "--count", revision], { cwd: dir, stderr: "ignore" });
    const n = out.exitCode === 0 ? buildNumber(out.stdout.toString()) : null;
    if (n !== null) return n;
  }
  throw new Error("Número da versão desconhecido");
}

/** electron-builder's settings (`electron-builder.yml`) with this build's version in them. */
export function numberedConfig<T extends object>(
  config: T,
  base: string,
  build: number,
): T & { extraMetadata: { version: string } } {
  // The embedded server keeps one copy per version, even if upstream did not bump its version.
  return { ...config, extraMetadata: { version: contobotVersion(base, build) } };
}
