/**
 * Key management and offline verification for prebuilt macOS release manifests
 * (docs/adr/doug-0255-prebuilt-mac-updates.md).
 *
 *   bun apps/desktop/scripts/mac-release-keys.ts generate --out ~/.config/contobot/mac-release.key
 *       Generates an Ed25519 keypair outside the repository, writes the private key with mode 0600,
 *       and prints the public key PEM to pin in `apps/desktop/electron/shared/mac-prebuilt.ts`.
 *
 *   bun apps/desktop/scripts/mac-release-keys.ts verify <manifest.json> <manifest.json.sig> <archive.tar.gz> [--pub <pem>]
 *       Verifies the Ed25519 signature, manifest schema, archive size and SHA-512 offline.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  parseManifest,
  resolveUpdatePublicKey,
  verifyArchiveFile,
  verifyManifestSignature,
} from "../electron/shared/mac-prebuilt";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

/** Ensures the private key file is strictly outside the repository checkout. */
export function assertOutsideRepo(targetPath: string, repoRoot: string = REPO_ROOT): string {
  const full = resolve(targetPath);
  const rel = relative(resolve(repoRoot), full);
  if (rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"))) {
    throw new Error("A chave privada deve ficar fora do repositório (ex.: ~/.config/contobot/mac-release.key).");
  }
  return full;
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      out: { type: "string" },
      pub: { type: "string" },
    },
  });
  const command = positionals[0];
  if (command === "generate") {
    if (!values.out) {
      throw new Error("Informe --out <caminho-fora-do-repo> para salvar a chave privada.");
    }
    const target = assertOutsideRepo(values.out);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, privatePem, { mode: 0o600 });
    console.log(`Chave privada salva (0600) fora do repositório em: ${target}`);
    console.log("\nChave pública para fixar em PINNED_PUBLIC_KEY_PEM (ou CONTOBOT_UPDATE_PUBLIC_KEY):\n");
    console.log(publicPem.trim());
  } else if (command === "verify") {
    const manifestPath = positionals[1];
    const sigPath = positionals[2];
    const archivePath = positionals[3];
    if (!manifestPath || !sigPath || !archivePath) {
      throw new Error("Uso: verify <manifest.json> <manifest.json.sig> <archive.tar.gz> [--pub <pem>]");
    }
    const publicKeyPem = values.pub ? readFileSync(resolve(values.pub), "utf8") : resolveUpdatePublicKey();
    const manifestBytes = readFileSync(resolve(manifestPath));
    const sigText = readFileSync(resolve(sigPath), "utf8");
    const sigCheck = verifyManifestSignature(manifestBytes, sigText, publicKeyPem);
    if (!sigCheck.ok) throw new Error(`Assinatura recusada (${sigCheck.reason}): ${sigCheck.detail}`);
    const parsed = parseManifest(manifestBytes.toString("utf8"));
    if (!parsed.ok) throw new Error(`Manifesto inválido (${parsed.reason}): ${parsed.detail}`);
    const archiveCheck = await verifyArchiveFile(resolve(archivePath), parsed.value);
    if (!archiveCheck.ok) throw new Error(`Pacote recusado (${archiveCheck.reason}): ${archiveCheck.detail}`);
    console.log(`OK: ${parsed.value.version} (${parsed.value.file}, ${parsed.value.size} bytes)`);
  } else {
    throw new Error("Uso: bun apps/desktop/scripts/mac-release-keys.ts generate|verify …");
  }
}
