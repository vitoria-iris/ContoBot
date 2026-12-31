/**
 * Signed manifest and integrity checks for prebuilt macOS updates (docs/adr/doug-0255-prebuilt-mac-updates.md).
 *
 * A SHA-512 digest hosted next to an archive only detects accidental corruption: anyone who could alter the release
 * page could alter the digest too. Before touching `/Applications/ContoBot.app`, the app verifies an Ed25519 signature
 * made by a private key kept outside the repository against the pinned public key here, refuses older or same-build
 * packages, verifies the archive's exact byte size and SHA-512, validates every tar entry before unpacking, and checks
 * the unpacked bundle's identifier, revision, build number and fixed code-signing certificate requirement.
 */
import { createHash, createPrivateKey, createPublicKey, sign, timingSafeEqual, verify } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import type { Signature } from "./mac-signing";

/** Rolling GitHub Release holding the latest prebuilt Apple Silicon bundle for `estavel`. */
export const PREBUILT_RELEASE_TAG = "mac-estavel";
export const PREBUILT_FEED_BASE_URL = `https://github.com/vitoria-iris/ContoBot/releases/download/${PREBUILT_RELEASE_TAG}`;
export const MANIFEST_FILENAME = "contobot-mac-arm64.json";
export const SIGNATURE_FILENAME = "contobot-mac-arm64.json.sig";

/** Upper bound on a single update archive (1.5 GiB): guards against runaway downloads. */
export const MAX_ARCHIVE_BYTES = 1_536 * 1024 * 1024;

/**
 * Pinned Ed25519 SPKI public key (PEM) for verifying prebuilt macOS update manifests.
 *
 * Kept empty until the release operator generates the keypair outside the repository
 * (`bun apps/desktop/scripts/mac-release-keys.ts generate`) and commits only the public key here. While empty (and
 * without `CONTOBOT_UPDATE_PUBLIC_KEY` in the environment), prebuilt updates are refused and the app keeps its existing
 * local-build updater.
 */
export const PINNED_PUBLIC_KEY_PEM = "";

export type PrebuiltChannel = "estavel" | "continua";

export interface MacPrebuiltManifest {
  schema: 1;
  appId: "app.contobot.desktop";
  channel: PrebuiltChannel;
  /** Human-readable version, e.g. "1.0.0.14102". */
  version: string;
  /** Monotonic commit count on the branch: strictly higher than the running app's build. */
  build: number;
  /** Full 40-char lowercase Git commit SHA. */
  revision: string;
  /** Archive basename in the same release (never a path or URL). */
  file: string;
  /** Exact archive size in bytes. */
  size: number;
  /** Lowercase hex SHA-512 of the archive file. */
  sha512: string;
  /** Fixed macOS code-signing requirement (`certificate leaf = H"..."`), never ad hoc (`cdhash`). */
  certRequirement: string;
  /** Commit subjects since the previous release, one per line. */
  notes: string;
  /** ISO-8601 UTC timestamp. */
  publishedAt: string;
}

export type PrebuiltRefusal =
  | "unconfigured_key"
  | "invalid_signature"
  | "invalid_manifest"
  | "wrong_channel"
  | "same_revision"
  | "older_or_same"
  | "incomplete"
  | "tampered"
  | "unsafe_archive"
  | "bundle_mismatch"
  | "signature_mismatch";

export type CheckResult<T = void> =
  | ({ ok: true } & (T extends void ? unknown : { value: T }))
  | { ok: false; reason: PrebuiltRefusal; detail: string };

const VERSION_RE = /^\d+(?:\.\d+){1,3}$/;
const REVISION_RE = /^[0-9a-f]{40}$/;
const SHA512_RE = /^[0-9a-f]{128}$/;
const ARCHIVE_NAME_RE = /^ContoBot_[0-9A-Za-z._-]{1,80}_arm64\.tar\.gz$/;
const CERT_LEAF_RE = /\bcertificate leaf\s*=\s*H"[0-9a-fA-F]{40}"/;

/** Whether `name` is a safe release archive basename with no directory segments. */
export const isValidArchiveName = (name: string): boolean =>
  ARCHIVE_NAME_RE.test(name) && !name.includes("..") && !name.includes("/") && !name.includes("\\");

/** Resolves the Ed25519 public key used to verify manifests (pinned key, or env override for local verification). */
export function resolveUpdatePublicKey(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CONTOBOT_UPDATE_PUBLIC_KEY?.trim();
  if (override) return override.replaceAll("\\n", "\n");
  return PINNED_PUBLIC_KEY_PEM.trim();
}

/** Resolves the release feed base URL (GitHub Release by default, or `https:`/`file:` override for local testing). */
export function resolveFeedBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CONTOBOT_PREBUILT_FEED_URL?.trim();
  if (!override) return PREBUILT_FEED_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(override);
  } catch {
    return PREBUILT_FEED_BASE_URL;
  }
  if (
    parsed.protocol !== "https:" &&
    parsed.protocol !== "file:" &&
    parsed.hostname !== "127.0.0.1" &&
    parsed.hostname !== "localhost"
  ) {
    return PREBUILT_FEED_BASE_URL;
  }
  return override.replace(/\/+$/, "");
}

/** Builds a safe asset URL under `baseUrl` for `filename` (rejecting traversal or absolute URLs). */
export function feedAssetUrl(baseUrl: string, filename: string): string {
  if (filename !== MANIFEST_FILENAME && filename !== SIGNATURE_FILENAME && !isValidArchiveName(filename)) {
    throw new Error(`Invalid release asset name: ${filename}`);
  }
  return `${baseUrl.replace(/\/+$/, "")}/${filename}`;
}

/** Parses and validates a prebuilt manifest JSON document. */
export function parseManifest(raw: string): CheckResult<MacPrebuiltManifest> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid_manifest", detail: "Manifest is not valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_manifest", detail: "Manifest root must be an object." };
  }
  const m = parsed as Record<string, unknown>;
  if (m.schema !== 1) return { ok: false, reason: "invalid_manifest", detail: "Unsupported manifest schema." };
  if (m.appId !== "app.contobot.desktop") {
    return { ok: false, reason: "invalid_manifest", detail: "Manifest appId does not match ContoBot." };
  }
  if (m.channel !== "estavel" && m.channel !== "continua") {
    return { ok: false, reason: "invalid_manifest", detail: "Unknown manifest channel." };
  }
  if (typeof m.version !== "string" || !VERSION_RE.test(m.version)) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest version." };
  }
  if (typeof m.build !== "number" || !Number.isInteger(m.build) || m.build <= 0) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest build number." };
  }
  if (typeof m.revision !== "string" || !REVISION_RE.test(m.revision)) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest revision." };
  }
  if (typeof m.file !== "string" || !isValidArchiveName(m.file)) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest archive filename." };
  }
  if (typeof m.size !== "number" || !Number.isInteger(m.size) || m.size <= 0 || m.size > MAX_ARCHIVE_BYTES) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest archive size." };
  }
  if (typeof m.sha512 !== "string" || !SHA512_RE.test(m.sha512)) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest SHA-512." };
  }
  if (typeof m.certRequirement !== "string" || !CERT_LEAF_RE.test(m.certRequirement)) {
    return {
      ok: false,
      reason: "invalid_manifest",
      detail: "Manifest must require a fixed code-signing certificate leaf.",
    };
  }
  if (typeof m.notes !== "string") {
    return { ok: false, reason: "invalid_manifest", detail: "Manifest notes must be a string." };
  }
  if (typeof m.publishedAt !== "string" || Number.isNaN(Date.parse(m.publishedAt))) {
    return { ok: false, reason: "invalid_manifest", detail: "Invalid manifest publishedAt timestamp." };
  }

  return {
    ok: true,
    value: {
      schema: 1,
      appId: "app.contobot.desktop",
      channel: m.channel,
      version: m.version,
      build: m.build,
      revision: m.revision,
      file: m.file,
      size: m.size,
      sha512: m.sha512,
      certRequirement: m.certRequirement.trim(),
      notes: m.notes,
      publishedAt: m.publishedAt,
    },
  };
}

/** Signs exact manifest bytes with an Ed25519 private key (PEM) and returns base64 signature text. */
export function signManifestBytes(manifestBytes: Uint8Array | Buffer, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Release signing key must be an Ed25519 private key.");
  }
  return `${sign(null, manifestBytes, key).toString("base64")}\n`;
}

/** Verifies an Ed25519 base64 signature over the exact manifest bytes. */
export function verifyManifestSignature(
  manifestBytes: Uint8Array | Buffer,
  signatureText: string,
  publicKeyPem: string,
): CheckResult {
  const trimmedKey = publicKeyPem.trim();
  if (!trimmedKey) {
    return { ok: false, reason: "unconfigured_key", detail: "No release public key is configured." };
  }
  const trimmedSig = signatureText.trim();
  if (!trimmedSig || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmedSig)) {
    return { ok: false, reason: "invalid_signature", detail: "Signature is missing or malformed." };
  }
  const sigBytes = Buffer.from(trimmedSig, "base64");
  if (sigBytes.length !== 64) {
    return { ok: false, reason: "invalid_signature", detail: "Ed25519 signature must be 64 bytes." };
  }
  try {
    const key = createPublicKey(trimmedKey);
    if (key.asymmetricKeyType !== "ed25519") {
      return { ok: false, reason: "unconfigured_key", detail: "Configured key is not Ed25519." };
    }
    const valid = verify(null, manifestBytes, key, sigBytes);
    return valid
      ? { ok: true }
      : { ok: false, reason: "invalid_signature", detail: "Manifest signature verification failed." };
  } catch {
    return { ok: false, reason: "invalid_signature", detail: "Could not verify manifest signature." };
  }
}

/**
 * Full pre-download gate: verifies Ed25519 signature first, parses the manifest, checks the channel, and refuses
 * identical or older builds (anti-downgrade).
 */
export function verifyPrebuiltOffer(input: {
  manifestBytes: Uint8Array | Buffer;
  signatureText: string;
  publicKeyPem: string;
  expectedChannel: PrebuiltChannel;
  currentRevision: string;
  currentBuild: number;
}): CheckResult<MacPrebuiltManifest> {
  const sig = verifyManifestSignature(input.manifestBytes, input.signatureText, input.publicKeyPem);
  if (!sig.ok) return sig;

  const parsed = parseManifest(Buffer.from(input.manifestBytes).toString("utf8"));
  if (!parsed.ok) return parsed;
  const manifest = parsed.value;

  if (manifest.channel !== input.expectedChannel) {
    return {
      ok: false,
      reason: "wrong_channel",
      detail: `Manifest channel "${manifest.channel}" does not match "${input.expectedChannel}".`,
    };
  }
  if (manifest.revision === input.currentRevision) {
    return { ok: false, reason: "same_revision", detail: "Manifest matches the revision already installed." };
  }
  if (manifest.build <= input.currentBuild) {
    return {
      ok: false,
      reason: "older_or_same",
      detail: `Manifest build ${manifest.build} is not newer than installed build ${input.currentBuild}.`,
    };
  }
  return { ok: true, value: manifest };
}

/** Computes lowercase hex SHA-512 of a file by streaming it. */
export function sha512File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/** Verifies the downloaded archive's exact byte length and SHA-512 digest against the signed manifest. */
export async function verifyArchiveFile(
  filePath: string,
  manifest: Pick<MacPrebuiltManifest, "size" | "sha512">,
): Promise<CheckResult> {
  let actualSize: number;
  try {
    actualSize = statSync(filePath).size;
  } catch {
    return { ok: false, reason: "incomplete", detail: "Downloaded archive is missing." };
  }
  if (actualSize !== manifest.size) {
    return {
      ok: false,
      reason: "incomplete",
      detail: `Archive size ${actualSize} does not match expected ${manifest.size} bytes.`,
    };
  }
  const actualHash = await sha512File(filePath);
  const a = Buffer.from(actualHash, "hex");
  const b = Buffer.from(manifest.sha512, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "tampered", detail: "Archive SHA-512 digest does not match signed manifest." };
  }
  return { ok: true };
}

/**
 * Validates every entry name listed by `tar -tzf` before extraction: only `ContoBot.app` and paths underneath it are
 * allowed, with no absolute paths, backslashes or `..` traversal segments.
 */
export function validateTarEntries(entries: readonly string[]): CheckResult {
  if (entries.length === 0) {
    return { ok: false, reason: "unsafe_archive", detail: "Archive contains no entries." };
  }
  let hasInfoPlist = false;
  for (const raw of entries) {
    const entry = raw.replace(/^\.\//, "");
    if (!entry) continue;
    if (entry.startsWith("/") || entry.includes("\\")) {
      return { ok: false, reason: "unsafe_archive", detail: `Archive entry has unsafe path: ${raw}` };
    }
    const parts = entry.split("/");
    if (parts.some((p) => p === "..")) {
      return { ok: false, reason: "unsafe_archive", detail: `Archive entry traverses parent directory: ${raw}` };
    }
    if (parts[0] !== "ContoBot.app") {
      return { ok: false, reason: "unsafe_archive", detail: `Archive entry is outside ContoBot.app: ${raw}` };
    }
    if (entry === "ContoBot.app/Contents/Info.plist") hasInfoPlist = true;
  }
  if (!hasInfoPlist) {
    return {
      ok: false,
      reason: "unsafe_archive",
      detail: "Archive does not contain ContoBot.app/Contents/Info.plist.",
    };
  }
  return { ok: true };
}

/**
 * Verifies the unpacked `ContoBot.app`'s Info.plist metadata and code signature against the signed manifest before
 * allowing `switchScript` to touch `/Applications/ContoBot.app`.
 */
export function verifyBundleMetadata(input: {
  bundleId: string;
  revision: string;
  build: number | null;
  signature: Signature;
  manifest: Pick<MacPrebuiltManifest, "appId" | "revision" | "build" | "certRequirement">;
}): CheckResult {
  if (input.bundleId !== input.manifest.appId) {
    return { ok: false, reason: "bundle_mismatch", detail: `Bundle id "${input.bundleId}" does not match.` };
  }
  if (input.revision !== input.manifest.revision) {
    return { ok: false, reason: "bundle_mismatch", detail: "Bundle revision does not match signed manifest." };
  }
  if (input.build !== input.manifest.build) {
    return { ok: false, reason: "bundle_mismatch", detail: "Bundle build number does not match signed manifest." };
  }
  if (input.signature.kind !== "certificate") {
    return {
      ok: false,
      reason: "signature_mismatch",
      detail: `Bundle signature is "${input.signature.kind}", expected a fixed certificate.`,
    };
  }
  if (input.signature.requirement.trim() !== input.manifest.certRequirement.trim()) {
    return {
      ok: false,
      reason: "signature_mismatch",
      detail: "Bundle certificate requirement does not match signed manifest.",
    };
  }
  return { ok: true };
}
