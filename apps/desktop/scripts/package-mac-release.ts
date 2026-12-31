/**
 * Builds, archives, and signs the prebuilt Apple Silicon Mac app for in-app updates
 * (docs/adr/doug-0255-prebuilt-mac-updates.md).
 *
 *   bun --no-env-file apps/desktop/scripts/package-mac-release.ts \
 *     [--channel estavel] [--out release/prebuilt] \
 *     [--sign-key-file ~/.config/contobot/mac-release.key] [--publish]
 *
 * Produces three files in `<out>`:
 *   - `ContoBot_<version>_arm64.tar.gz` (packed from `ContoBot.app`, no `.dmg`, no precompressed web sidecars)
 *   - `contobot-mac-arm64.json` (version, build, revision, size, SHA-512, fixed certificate leaf, release notes)
 *   - `contobot-mac-arm64.json.sig` (Ed25519 signature over the exact bytes of `contobot-mac-arm64.json`)
 *
 * Signing key comes only from `--sign-key-file` or `CONTOBOT_MAC_SIGN_KEY` (never stored in the repository).
 * `--publish` uploads the three files to the rolling `mac-estavel` GitHub Release (requires `gh` auth).
 */
import { createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { versionLabel } from "../electron/shared/contobot-version";
import {
  MANIFEST_FILENAME,
  type MacPrebuiltManifest,
  PREBUILT_RELEASE_TAG,
  type PrebuiltChannel,
  SIGNATURE_FILENAME,
  sha512File,
  signManifestBytes,
  validateTarEntries,
  verifyArchiveFile,
  verifyManifestSignature,
} from "../electron/shared/mac-prebuilt";
import { readSignature } from "../electron/shared/mac-signing";
import pkg from "../package.json";
import { buildCount, buildRevision } from "./local-build";

const DESKTOP = resolve(import.meta.dir, "..");
const ROOT = resolve(DESKTOP, "../..");

function runChecked(cmd: string[], cwd: string, env: Record<string, string | undefined> = process.env): string {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "inherit", env });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} falhou (${result.exitCode})`);
  return result.stdout.toString().trim();
}

function readSigningKey(fileArg?: string): string {
  if (fileArg) return readFileSync(resolve(fileArg), "utf8");
  const fromEnv = process.env.CONTOBOT_MAC_SIGN_KEY?.trim();
  if (fromEnv) return fromEnv.replaceAll("\\n", "\n");
  throw new Error(
    "Informe --sign-key-file <caminho-fora-do-repo> ou a variável CONTOBOT_MAC_SIGN_KEY com a chave Ed25519.",
  );
}

function recentNotes(revision: string): string {
  const result = Bun.spawnSync(["/usr/bin/git", "log", "--no-merges", "-6", "--format=%s", revision], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "ignore",
  });
  return result.exitCode === 0 ? result.stdout.toString().trim() : "";
}

if (import.meta.main) {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("A montagem do aplicativo pronto do Mac precisa de um Mac Apple Silicon.");
  }

  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      channel: { type: "string", default: "estavel" },
      out: { type: "string" },
      "sign-key-file": { type: "string" },
      revision: { type: "string" },
      build: { type: "string" },
      notes: { type: "string" },
      "reuse-resources": { type: "boolean", default: false },
      "skip-build": { type: "boolean", default: false },
      publish: { type: "boolean", default: false },
    },
  });

  const channel: PrebuiltChannel = values.channel === "continua" ? "continua" : "estavel";
  const privateKeyPem = readSigningKey(values["sign-key-file"]);
  // Derive public key in memory to self-verify everything before exiting or publishing.
  const publicKeyPem = createPublicKey(createPrivateKey(privateKeyPem))
    .export({ type: "spki", format: "pem" })
    .toString();

  const forwardedArgs = [
    ...(values.revision ? ["--revision", values.revision] : []),
    ...(values.build ? ["--build", values.build] : []),
  ];
  const revision = buildRevision(forwardedArgs, ROOT);
  const build = buildCount(forwardedArgs, ROOT, revision);
  const version = versionLabel(pkg.version, build);

  if (!values["skip-build"]) {
    const buildArgs = [
      process.execPath,
      "--no-env-file",
      "scripts/package-mac-local.ts",
      "--app-only",
      "--require-signature",
      "--revision",
      revision,
      "--build",
      String(build),
      ...(values["reuse-resources"] ? ["--reuse-resources"] : []),
    ];
    const built = Bun.spawnSync(buildArgs, { cwd: DESKTOP, stdout: "inherit", stderr: "inherit" });
    if (built.exitCode !== 0) throw new Error("package-mac-local.ts falhou.");
  }

  const appPath = join(DESKTOP, "release/mac-arm64/ContoBot.app");
  if (!existsSync(join(appPath, "Contents/Info.plist"))) {
    throw new Error(`ContoBot.app não encontrado em ${appPath}`);
  }

  // Verify the code signature and require a fixed certificate (never ad hoc).
  runChecked(["/usr/bin/codesign", "--verify", "--deep", "--strict", appPath], DESKTOP);
  const signature = await readSignature(appPath);
  if (signature.kind !== "certificate") {
    throw new Error(`O pacote pronto exige certificado fixo de assinatura de código (encontrado: ${signature.kind}).`);
  }

  const outDir = resolve(values.out ?? join(DESKTOP, "release/prebuilt"));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const archiveFile = `ContoBot_${version}_arm64.tar.gz`;
  const archivePath = join(outDir, archiveFile);
  runChecked(["/usr/bin/tar", "-czf", archivePath, "-C", join(DESKTOP, "release/mac-arm64"), "ContoBot.app"], DESKTOP, {
    ...process.env,
    COPYFILE_DISABLE: "1",
  });

  const tarEntries = runChecked(["/usr/bin/tar", "-tzf", archivePath], DESKTOP)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const entryCheck = validateTarEntries(tarEntries);
  if (!entryCheck.ok) throw new Error(`Arquivo gerado inválido (${entryCheck.reason}): ${entryCheck.detail}`);

  const size = statSync(archivePath).size;
  const sha512 = await sha512File(archivePath);

  const manifest: MacPrebuiltManifest = {
    schema: 1,
    appId: "app.contobot.desktop",
    channel,
    version,
    build,
    revision,
    file: archiveFile,
    size,
    sha512,
    certRequirement: signature.requirement.trim(),
    notes: values.notes?.trim() || recentNotes(revision),
    publishedAt: new Date().toISOString(),
  };

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestBytes = Buffer.from(manifestText, "utf8");
  const sigText = signManifestBytes(manifestBytes, privateKeyPem);

  const manifestPath = join(outDir, MANIFEST_FILENAME);
  const sigPath = join(outDir, SIGNATURE_FILENAME);
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(sigPath, sigText);

  // Self-verify using the exact same checks the desktop app performs.
  const sigCheck = verifyManifestSignature(manifestBytes, sigText, publicKeyPem);
  if (!sigCheck.ok) throw new Error(`Auto-verificação de assinatura falhou: ${sigCheck.detail}`);
  const archiveCheck = await verifyArchiveFile(archivePath, manifest);
  if (!archiveCheck.ok) throw new Error(`Auto-verificação do pacote falhou: ${archiveCheck.detail}`);

  console.log(`Pacote pronto verificado em ${outDir}:`);
  console.log(`  - ${archiveFile} (${(size / 1_048_576).toFixed(1)} MB)`);
  console.log(`  - ${MANIFEST_FILENAME}`);
  console.log(`  - ${SIGNATURE_FILENAME}`);
  console.log(`  - Certificado: ${signature.authority} (${signature.requirement})`);

  if (values.publish) {
    const tag = channel === "estavel" ? PREBUILT_RELEASE_TAG : `mac-${channel}`;
    const exists = Bun.spawnSync(["gh", "release", "view", tag], { cwd: ROOT, stdout: "ignore", stderr: "ignore" });
    if (exists.exitCode !== 0) {
      runChecked(
        [
          "gh",
          "release",
          "create",
          tag,
          archivePath,
          manifestPath,
          sigPath,
          "--title",
          `ContoBot Mac (${channel})`,
          "--notes",
          `Pacote pronto assinado para atualização em segundo plano (${version}).`,
        ],
        ROOT,
      );
    } else {
      runChecked(["gh", "release", "upload", tag, archivePath, manifestPath, sigPath, "--clobber"], ROOT);
    }
    console.log(`Publicado na release ${tag}.`);
  }
}
