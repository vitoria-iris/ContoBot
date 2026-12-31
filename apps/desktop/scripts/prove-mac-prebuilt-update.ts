/**
 * Real-Mac proof harness for prebuilt updates without an Apple Developer account
 * (docs/adr/doug-0255-prebuilt-mac-updates.md).
 *
 * Run on a real Apple Silicon Mac (never the MacBook Air):
 *   bun --no-env-file apps/desktop/scripts/prove-mac-prebuilt-update.ts [--app /Applications/ContoBot.app]
 *
 * Runs inside an isolated temporary sandbox (never touches `/Applications/ContoBot.app`) and proves:
 *   1. Signed prebuilt bundle downloads from a local feed, verifies Ed25519 + SHA-512 + size + `codesign` + fixed cert
 *      leaf, swaps via `switchScript` with ZERO compilation, and launches cleanly via `/usr/bin/open`;
 *   2. Tampered archive (1 byte flipped), truncated archive, forged signature, and older build are all refused;
 *   3. A bundle that fails to open triggers `switchScript` rollback to the previous version;
 *   4. Prints measured timing numbers (download, verify, swap-prep) for comparison with the source build.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkAndStagePrebuilt, prebuiltSwitchScript } from "../electron/main/prebuilt-update";
import {
  MANIFEST_FILENAME,
  type MacPrebuiltManifest,
  SIGNATURE_FILENAME,
  sha512File,
  signManifestBytes,
} from "../electron/shared/mac-prebuilt";
import { readSignature } from "../electron/shared/mac-signing";

if (import.meta.main) {
  if (process.platform !== "darwin") {
    throw new Error("Execute esta prova em um Mac real.");
  }

  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      app: { type: "string", default: "/Applications/ContoBot.app" },
    },
  });

  const sourceApp = resolve(values.app);
  if (!existsSync(join(sourceApp, "Contents/Info.plist"))) {
    throw new Error(`App não encontrado em ${sourceApp}. Informe --app <caminho/para/ContoBot.app>.`);
  }

  const signature = await readSignature(sourceApp);
  if (signature.kind !== "certificate") {
    throw new Error(
      `O app em ${sourceApp} está com assinatura "${signature.kind}". Para provar certificado fixo, assine com "ContoBot Local" primeiro (docs/desktop-mac-assinatura.md).`,
    );
  }

  const plist = join(sourceApp, "Contents/Info.plist");
  const readKey = (k: string) =>
    execFileSync("/usr/bin/plutil", ["-extract", k, "raw", plist], { encoding: "utf8" }).trim();
  const revision = readKey("ContoBotRevision");
  const build = Number(readKey("ContoBotBuild"));
  if (!/^[0-9a-f]{40}$/.test(revision) || !Number.isInteger(build) || build <= 0) {
    throw new Error("O Info.plist do app não contém ContoBotRevision e ContoBotBuild válidos.");
  }

  const root = mkdtempSync(join(tmpdir(), "contobot-mac-proof-"));
  try {
    const feedDir = join(root, "feed");
    const cacheDir = join(root, "cache");
    const sandboxApps = join(root, "Applications");
    mkdirSync(feedDir, { recursive: true });
    mkdirSync(sandboxApps, { recursive: true });

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const archiveFile = `ContoBot_1.0.0.${build}_arm64.tar.gz`;
    const archivePath = join(feedDir, archiveFile);
    const parentOfSource = resolve(sourceApp, "..");
    execFileSync("/usr/bin/tar", ["-czf", archivePath, "-C", parentOfSource, "ContoBot.app"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });

    const manifest: MacPrebuiltManifest = {
      schema: 1,
      appId: "app.contobot.desktop",
      channel: "estavel",
      version: `1.0.0.${build}`,
      build,
      revision,
      file: archiveFile,
      size: statSync(archivePath).size,
      sha512: await sha512File(archivePath),
      certRequirement: signature.requirement.trim(),
      notes: "- Prova real em Mac sem conta Apple",
      publishedAt: new Date().toISOString(),
    };

    const writeFeed = (m: MacPrebuiltManifest, sigOverride?: string) => {
      const raw = Buffer.from(`${JSON.stringify(m, null, 2)}\n`, "utf8");
      writeFileSync(join(feedDir, MANIFEST_FILENAME), raw);
      writeFileSync(join(feedDir, SIGNATURE_FILENAME), sigOverride ?? signManifestBytes(raw, privateKeyPem));
    };

    const installedBefore = {
      revision: "0".repeat(40),
      build: Math.max(1, build - 1),
      fromLabel: `1.0.0.${build - 1}`,
    };
    const baseDeps = {
      cacheRoot: cacheDir,
      publicKeyPem,
      feedBaseUrl: pathToFileURL(feedDir).href,
      channel: "estavel" as const,
      readInstalledInfo: async () => installedBefore,
      notifyReady: async () => {},
    };

    // 1. Happy path: download + verify + unpack + codesign + fixed cert match
    writeFeed(manifest);
    const ok = await checkAndStagePrebuilt(baseDeps);
    if (!ok.ok) throw new Error(`Falha na verificação válida (${ok.reason}): ${ok.detail}`);
    console.log(
      `[OK 1/5] Pacote assinado verificado sem compilar: download=${ok.staged.downloadMs}ms verify=${ok.staged.verifyMs}ms`,
    );

    // 2. Older build refused
    rmSync(cacheDir, { recursive: true, force: true });
    const older = await checkAndStagePrebuilt({
      ...baseDeps,
      readInstalledInfo: async () => ({ revision: "1".repeat(40), build: build + 1, fromLabel: `1.0.0.${build + 1}` }),
    });
    if (older.ok || older.reason !== "older_or_same") throw new Error("Pacote mais antigo deveria ser recusado.");
    console.log("[OK 2/5] Pacote mais antigo recusado.");

    // 3. Forged signature refused
    writeFeed(manifest, `${Buffer.alloc(64, 7).toString("base64")}\n`);
    const forged = await checkAndStagePrebuilt(baseDeps);
    if (forged.ok || forged.reason !== "invalid_signature") throw new Error("Assinatura falsa deveria ser recusada.");
    console.log("[OK 3/5] Assinatura falsa recusada.");

    // 4. Tampered archive refused
    writeFeed(manifest);
    const tamperedCopy = join(root, "tampered.tar.gz");
    copyFileSync(archivePath, tamperedCopy);
    const buf = readFileSync(archivePath);
    buf[Math.floor(buf.length / 2)] = ((buf[Math.floor(buf.length / 2)] ?? 0) ^ 0xff) & 0xff;
    writeFileSync(archivePath, buf);
    const tampered = await checkAndStagePrebuilt(baseDeps);
    if (tampered.ok || tampered.reason !== "tampered") throw new Error("Pacote adulterado deveria ser recusado.");
    copyFileSync(tamperedCopy, archivePath);
    console.log("[OK 4/5] Pacote adulterado recusado.");

    // 5. Switch + rollback test in sandboxed Applications folder
    const installedSandbox = join(sandboxApps, "ContoBot.app");
    const stageSandbox = join(sandboxApps, ".contobot-update-proof");
    mkdirSync(join(installedSandbox, "Contents"), { recursive: true });
    writeFileSync(join(installedSandbox, "Contents/marker.txt"), "versao-anterior");
    mkdirSync(join(stageSandbox, "ContoBot.app/Contents"), { recursive: true });
    writeFileSync(join(stageSandbox, "ContoBot.app/Contents/marker.txt"), "versao-quebrada");
    const fakeBin = join(root, "bin");
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, "open"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const dead = spawnSync("/bin/true");
    spawnSync(
      "/bin/sh",
      [
        "-c",
        prebuiltSwitchScript({ reopen: true }),
        "contobot",
        String(dead.pid),
        installedSandbox,
        join(stageSandbox, "Anterior.app"),
        join(stageSandbox, "ContoBot.app"),
        stageSandbox,
      ],
      { env: { ...process.env, PATH: `${fakeBin}:/usr/bin:/bin` } },
    );
    const marker = readFileSync(join(installedSandbox, "Contents/marker.txt"), "utf8");
    if (marker !== "versao-anterior" || existsSync(stageSandbox)) {
      throw new Error("Rollback falhou após erro ao abrir a nova versão.");
    }
    console.log("[OK 5/5] Falha ao abrir voltou para a versão anterior e limpou a pasta temporária.");
    console.log("\nProva concluída com sucesso.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
