/**
 * Background download, cryptographic verification, staging, and swap for prebuilt macOS updates
 * (docs/adr/doug-0255-prebuilt-mac-updates.md).
 *
 * When a promoted `estavel` build publishes a signed `ContoBot_<version>_arm64.tar.gz` alongside
 * `contobot-mac-arm64.json` and `contobot-mac-arm64.json.sig`, the Mac app downloads it in the background, verifies
 * the Ed25519 signature against the pinned public key, refuses older/incomplete/altered packages, unpacks and checks
 * the bundle's `Info.plist` and fixed code-signing certificate, and then offers "Pronto, reiniciar" on the update card.
 * It also installs on quit when no agent is actively working on this computer, reusing `switchScript` so a bundle that
 * fails to launch rolls back to the previous version.
 */
import { execFile, spawn } from "node:child_process";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildNumber, readableVersion } from "../shared/contobot-version";
import {
  feedAssetUrl,
  MANIFEST_FILENAME,
  MAX_ARCHIVE_BYTES,
  type MacPrebuiltManifest,
  type PrebuiltChannel,
  type PrebuiltRefusal,
  resolveFeedBaseUrl,
  resolveUpdatePublicKey,
  SIGNATURE_FILENAME,
  validateTarEntries,
  verifyArchiveFile,
  verifyBundleMetadata,
  verifyPrebuiltOffer,
} from "../shared/mac-prebuilt";
import { keychainOutlook, readSignature, type Signature, signingAdvice } from "../shared/mac-signing";
import { api } from "./api";
import * as appUpdate from "./app-update";
import { logLine } from "./cover";
import { leaveUpdateNote, noticeLanguage } from "./github-update-notice";
import { backupFromWindow, folder, isHere, phase } from "./local-server";
import { allServerWindows } from "./main-ref";
import { appDataDir } from "./paths";
import { runners } from "./runners";
import * as servers from "./servers";
import { sessionFor } from "./sessions";
import { updateChannel } from "./update-channel";
import { stopChildrenBeforeUpdate } from "./updater";

const run = promisify(execFile);
const INSTALLED_APP = "/Applications/ContoBot.app";
const REVISION_RE = /^[a-f0-9]{40}$/;

const EXEC_ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:/usr/local/bin:${homedir()}/.bun/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  GIT_TERMINAL_PROMPT: "0",
};

/** Whether an agent is currently doing work that restarting or quitting would cut short. */
export type WorkingState = "yes" | "no" | "unknown";

/** Metadata written next to a verified, unpacked `ContoBot.app` ready to swap in. */
export interface StagedPrebuilt {
  version: string;
  build: number;
  revision: string;
  notes: string;
  channel: PrebuiltChannel;
  appPath: string;
  certRequirement: string;
  stagedAt: string;
  downloadMs: number;
  verifyMs: number;
}

/** Local-only numeric timing entry (zero personal data, never uploaded). */
export interface UpdateTimingEntry {
  at: string;
  mode: "prebuilt" | "source";
  version: string;
  downloadMs?: number;
  verifyMs?: number;
  backupMs?: number;
  swapPrepMs?: number;
  totalBeforeExitMs?: number;
}

export interface PrebuiltDeps {
  platform?: NodeJS.Platform;
  execPath?: string;
  installedApp?: string;
  stageParentDir?: string;
  cacheRoot?: string;
  publicKeyPem?: string;
  feedBaseUrl?: string;
  channel?: PrebuiltChannel;
  now?: () => number;
  readInstalledInfo?: () => Promise<{ revision: string; build: number; fromLabel: string } | null>;
  fetchBytes?: (url: string) => Promise<Uint8Array | null>;
  downloadToFile?: (url: string, dest: string, maxBytes: number) => Promise<void>;
  listTarEntries?: (archivePath: string) => Promise<string[]>;
  extractTar?: (archivePath: string, destDir: string) => Promise<void>;
  readBundleInfo?: (appPath: string) => Promise<{ bundleId: string; revision: string; build: number | null }>;
  verifyCodeSign?: (appPath: string) => Promise<void>;
  readAppSignature?: (appPath: string) => Promise<Signature>;
  copyBundle?: (fromApp: string, toApp: string) => Promise<void>;
  checkAgentsWorking?: () => Promise<WorkingState>;
  backupLocalDb?: () => Promise<void>;
  stopChildren?: () => Promise<void>;
  spawnSwitch?: (args: {
    script: string;
    pid: number;
    installed: string;
    previous: string;
    next: string;
    stage: string;
  }) => Promise<void>;
  exitApp?: (code: number) => void;
  notifyReady?: (update: { version: string; notes: string }) => Promise<void>;
  writeNote?: typeof leaveUpdateNote;
  language?: string;
  recordTiming?: (entry: UpdateTimingEntry) => void;
}

export type StagePrebuiltResult =
  | { ok: true; staged: StagedPrebuilt; reused: boolean }
  | { ok: false; reason: PrebuiltRefusal | "not_mac" | "no_installed_info" | "not_found" | "io_error"; detail: string };

export type ApplyPrebuiltResult =
  | { applied: true; version: string }
  | { applied: false; blockedByAgents?: WorkingState; reason?: string };

const execOut = async (file: string, args: string[], timeout = 300_000): Promise<string> =>
  (await run(file, args, { env: EXEC_ENV, timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

/**
 * The shell that swaps the bundles once this process exits.
 *
 * - `reopen: true` (default, user clicked restart): moves installed -> Anterior, new -> installed, runs `open "$2"`,
 *   and if `open` fails restores Anterior and reopens it.
 * - `reopen: false` (install on quit): swaps atomically on the same filesystem without forcing the app back open,
 *   restoring Anterior if moving the new bundle into place fails.
 */
export function prebuiltSwitchScript(options: { reopen?: boolean } = {}): string {
  if (options.reopen === false) {
    return `while kill -0 "$1" 2>/dev/null; do sleep 1; done
mv "$2" "$3" || exit 1
if mv "$4" "$2"; then
  rm -rf "$5"
  exit 0
fi
mv "$3" "$2" || exit 1
rm -rf "$5"
exit 1`;
  }
  return `while kill -0 "$1" 2>/dev/null; do sleep 1; done
mv "$2" "$3" || exit 1
if mv "$4" "$2"; then
  if open "$2"; then rm -rf "$5"; exit 0; fi
  mv "$2" "$4" || exit 1
fi
mv "$3" "$2" || exit 1
rm -rf "$5"
open "$2"`;
}

/** Appends a local-only timing entry under `appDataDir()`; never throws and never sends anything over the network. */
export function recordUpdateTiming(entry: UpdateTimingEntry, dir: string = appDataDir()): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, "contobot-update-timings.jsonl"), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // Timing logs are best-effort and local only.
  }
}

const cacheDir = (deps?: PrebuiltDeps) => deps?.cacheRoot ?? join(appDataDir(), "prebuilt-update");
const readyFilePath = (deps?: PrebuiltDeps) => join(cacheDir(deps), "ready.json");

/** Reads `Info.plist` metadata from a macOS `.app` bundle using `plutil`. */
export async function readPlistBundleInfo(
  appPath: string,
): Promise<{ bundleId: string; revision: string; build: number | null }> {
  const plist = join(appPath, "Contents", "Info.plist");
  const readKey = (key: string) => execOut("/usr/bin/plutil", ["-extract", key, "raw", plist], 30_000);
  const [bundleId, revision, buildRaw] = await Promise.all([
    readKey("CFBundleIdentifier"),
    readKey("ContoBotRevision"),
    readKey("ContoBotBuild").catch(() => ""),
  ]);
  return {
    bundleId,
    revision,
    build: buildNumber(buildRaw),
  };
}

/** Reads the running Mac app's revision, numeric build, and readable version label. */
export async function readRunningMacInfo(): Promise<{ revision: string; build: number; fromLabel: string } | null> {
  try {
    const appPath = join(process.resourcesPath, "..", "..");
    const info = await readPlistBundleInfo(appPath);
    if (!REVISION_RE.test(info.revision) || info.build === null) return null;
    const fromLabel = readableVersion(api().app.getVersion());
    return { revision: info.revision, build: info.build, fromLabel };
  } catch {
    return null;
  }
}

/** Reads any staged prebuilt update from disk, validating that it is still newer than the running app and intact. */
export function loadStagedPrebuilt(
  current?: { revision: string; build: number } | null,
  deps?: PrebuiltDeps,
): StagedPrebuilt | null {
  const file = readyFilePath(deps);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (
      typeof raw.version !== "string" ||
      typeof raw.build !== "number" ||
      !Number.isInteger(raw.build) ||
      typeof raw.revision !== "string" ||
      !REVISION_RE.test(raw.revision) ||
      typeof raw.notes !== "string" ||
      (raw.channel !== "estavel" && raw.channel !== "continua") ||
      typeof raw.appPath !== "string" ||
      typeof raw.certRequirement !== "string" ||
      typeof raw.stagedAt !== "string" ||
      typeof raw.downloadMs !== "number" ||
      typeof raw.verifyMs !== "number"
    ) {
      return null;
    }
    if (!existsSync(join(raw.appPath, "Contents", "Info.plist"))) {
      clearStagedPrebuilt(deps);
      return null;
    }
    if (current && (raw.revision === current.revision || raw.build <= current.build)) {
      // Already installed or superseded: sweep the stale staging cache.
      clearStagedPrebuilt(deps);
      return null;
    }
    return raw as unknown as StagedPrebuilt;
  } catch {
    return null;
  }
}

/** Removes all staged prebuilt update files from the app's cache folder. */
export function clearStagedPrebuilt(deps?: PrebuiltDeps): void {
  try {
    rmSync(cacheDir(deps), { recursive: true, force: true });
  } catch {
    // Best-effort cleanup.
  }
}

function saveStagedPrebuilt(staged: StagedPrebuilt, deps?: PrebuiltDeps): void {
  const dir = cacheDir(deps);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(readyFilePath(deps), `${JSON.stringify(staged, null, 2)}\n`, { mode: 0o600 });
}

/** Fetches bytes from an `https://`, loopback `http://`, or `file://` URL. Returns null on 404/ENOENT. */
async function defaultFetchBytes(url: string): Promise<Uint8Array | null> {
  if (url.startsWith("file://")) {
    try {
      return new Uint8Array(await readFile(fileURLToPath(url)));
    } catch {
      return null;
    }
  }
  const response = await fetch(url, { redirect: "follow" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Streams a release archive to disk while enforcing `maxBytes` so an oversized payload aborts immediately. */
async function defaultDownloadToFile(url: string, dest: string, maxBytes: number): Promise<void> {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  if (url.startsWith("file://")) {
    const bytes = await readFile(fileURLToPath(url));
    if (bytes.byteLength > maxBytes) throw new Error("Archive exceeds expected size.");
    writeFileSync(dest, bytes, { mode: 0o600 });
    return;
  }
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} downloading update archive`);
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("Archive content-length exceeds signed manifest size.");
  }
  let received = 0;
  const out = createWriteStream(dest, { mode: 0o600 });
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        throw new Error("Archive stream exceeded signed manifest size.");
      }
      await new Promise<void>((resolve, reject) => {
        out.write(value, (err) => (err ? reject(err) : resolve()));
      });
    }
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  } catch (error) {
    out.destroy();
    rmSync(dest, { force: true });
    throw error;
  }
}

async function defaultListTarEntries(archivePath: string): Promise<string[]> {
  const out = await execOut("/usr/bin/tar", ["-tzf", archivePath], 60_000);
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

async function defaultExtractTar(archivePath: string, destDir: string): Promise<void> {
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  await execOut("/usr/bin/tar", ["--no-same-owner", "-xzf", archivePath, "-C", destDir], 180_000);
}

async function defaultVerifyCodeSign(appPath: string): Promise<void> {
  await execOut("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], 120_000);
}

async function defaultCopyBundle(fromApp: string, toApp: string): Promise<void> {
  await execOut("/usr/bin/ditto", [fromApp, toApp], 180_000);
}

async function defaultSpawnSwitch(args: {
  script: string;
  pid: number;
  installed: string;
  previous: string;
  next: string;
  stage: string;
}): Promise<void> {
  const helper = spawn(
    "/bin/sh",
    ["-c", args.script, "contobot", String(args.pid), args.installed, args.previous, args.next, args.stage],
    { detached: true, stdio: "ignore", env: EXEC_ENV },
  );
  await new Promise<void>((resolve, reject) => {
    helper.once("spawn", resolve);
    helper.once("error", reject);
  });
  helper.unref();
}

/** Reads whether a task-manager JSON payload reports any actively running agents. */
export function taskManagerWorking(payload: unknown): WorkingState {
  if (!payload || typeof payload !== "object") return "unknown";
  const record = payload as Record<string, unknown>;
  for (const key of ["running", "active", "working"]) {
    const list = record[key];
    if (Array.isArray(list)) return list.length > 0 ? "yes" : "no";
  }
  const tasks = record.tasks;
  if (Array.isArray(tasks)) {
    const active = tasks.some(
      (item) =>
        item &&
        typeof item === "object" &&
        ((item as Record<string, unknown>).status === "running" ||
          (item as Record<string, unknown>).state === "running"),
    );
    return active ? "yes" : "no";
  }
  return "unknown";
}

/** Checks whether any agent is currently working on this Mac's runners or embedded local server. */
export async function checkWorkingAgents(): Promise<WorkingState> {
  // 1. Agents using this computer's browser or desktop via paired runners.
  try {
    const activeComputerUse = await runners.computerUse();
    if (activeComputerUse.length > 0) return "yes";
  } catch {
    return "unknown";
  }

  // 2. Embedded local server runs, when the local server is active.
  const currentPhase = phase();
  if (currentPhase === "off" || currentPhase === "stopped" || currentPhase === "failing") return "no";
  if (currentPhase !== "running") return "unknown";

  const localOrigins = servers.get().servers.filter(isHere);
  for (const origin of localOrigins) {
    try {
      const cookies = await sessionFor(origin).cookies.get({ url: origin });
      const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      if (!cookieHeader) continue;
      const meRes = await fetch(`${origin}/api/app/me`, { headers: { cookie: cookieHeader } });
      if (!meRes.ok) continue;
      const me = (await meRes.json()) as { organizations?: Array<{ id?: unknown }> };
      const orgIds = (me.organizations ?? [])
        .map((o) => (typeof o.id === "string" ? o.id : null))
        .filter((id): id is string => id !== null);
      for (const orgId of orgIds) {
        const tmRes = await fetch(`${origin}/api/app/organizations/${orgId}/task-manager`, {
          headers: { cookie: cookieHeader },
        });
        if (!tmRes.ok) return "unknown";
        const state = taskManagerWorking(await tmRes.json());
        if (state !== "no") return state;
      }
      return "no";
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

let inFlightStage: Promise<StagePrebuiltResult> | null = null;

/**
 * Checks the prebuilt release feed in the background, verifies its Ed25519 signature and anti-downgrade rules,
 * downloads and verifies the archive, unpacks and verifies the `.app` bundle, and notifies open windows when ready.
 */
export function checkAndStagePrebuilt(deps: PrebuiltDeps = {}): Promise<StagePrebuiltResult> {
  if (inFlightStage) return inFlightStage;
  inFlightStage = runCheckAndStage(deps).finally(() => {
    inFlightStage = null;
  });
  return inFlightStage;
}

async function runCheckAndStage(deps: PrebuiltDeps): Promise<StagePrebuiltResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin") {
    return { ok: false, reason: "not_mac", detail: "Prebuilt updates only run on macOS." };
  }
  const channel = deps.channel ?? updateChannel();
  const publicKeyPem = deps.publicKeyPem ?? resolveUpdatePublicKey();
  if (!publicKeyPem.trim()) {
    return { ok: false, reason: "unconfigured_key", detail: "No release public key is configured." };
  }
  const installed = await (deps.readInstalledInfo ?? readRunningMacInfo)();
  if (!installed) {
    return { ok: false, reason: "no_installed_info", detail: "Running app has no revision/build metadata." };
  }

  const now = deps.now ?? Date.now;
  const baseUrl = deps.feedBaseUrl ?? resolveFeedBaseUrl();
  const fetchBytes = deps.fetchBytes ?? defaultFetchBytes;
  const downloadToFile = deps.downloadToFile ?? defaultDownloadToFile;
  const listTarEntries = deps.listTarEntries ?? defaultListTarEntries;
  const extractTar = deps.extractTar ?? defaultExtractTar;
  const readBundleInfo = deps.readBundleInfo ?? readPlistBundleInfo;
  const verifyCodeSign = deps.verifyCodeSign ?? defaultVerifyCodeSign;
  const readAppSignature = deps.readAppSignature ?? readSignature;

  let manifestBytes: Uint8Array | null;
  let sigBytes: Uint8Array | null;
  try {
    [manifestBytes, sigBytes] = await Promise.all([
      fetchBytes(feedAssetUrl(baseUrl, MANIFEST_FILENAME)),
      fetchBytes(feedAssetUrl(baseUrl, SIGNATURE_FILENAME)),
    ]);
  } catch (error) {
    return { ok: false, reason: "io_error", detail: error instanceof Error ? error.message : String(error) };
  }
  if (!manifestBytes || !sigBytes) {
    return { ok: false, reason: "not_found", detail: "No prebuilt release manifest published on feed." };
  }

  const offer = verifyPrebuiltOffer({
    manifestBytes,
    signatureText: Buffer.from(sigBytes).toString("utf8"),
    publicKeyPem,
    expectedChannel: channel,
    currentRevision: installed.revision,
    currentBuild: installed.build,
  });
  if (!offer.ok) {
    logLine(`prebuilt update refused (${offer.reason}): ${offer.detail}`);
    return offer;
  }

  const manifest: MacPrebuiltManifest = offer.value;
  const existing = loadStagedPrebuilt(installed, deps);
  if (existing && existing.revision === manifest.revision && existing.build === manifest.build) {
    await notifyWindowsReady(existing, deps);
    return { ok: true, staged: existing, reused: true };
  }

  const root = cacheDir(deps);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const partPath = join(root, `${manifest.revision}.tar.gz.part`);
  const extractDir = join(root, manifest.revision);
  rmSync(partPath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });

  const dlStart = now();
  try {
    const archiveUrl = feedAssetUrl(baseUrl, manifest.file);
    await downloadToFile(archiveUrl, partPath, Math.min(manifest.size, MAX_ARCHIVE_BYTES));
  } catch (error) {
    rmSync(partPath, { force: true });
    return { ok: false, reason: "incomplete", detail: error instanceof Error ? error.message : String(error) };
  }
  const downloadMs = Math.max(0, now() - dlStart);

  const verifyStart = now();
  try {
    const archiveCheck = await verifyArchiveFile(partPath, manifest);
    if (!archiveCheck.ok) {
      logLine(`prebuilt archive refused (${archiveCheck.reason}): ${archiveCheck.detail}`);
      return archiveCheck;
    }

    const entries = await listTarEntries(partPath);
    const entryCheck = validateTarEntries(entries);
    if (!entryCheck.ok) {
      logLine(`prebuilt archive entries refused (${entryCheck.reason}): ${entryCheck.detail}`);
      return entryCheck;
    }

    await extractTar(partPath, extractDir);
    const appPath = join(extractDir, "ContoBot.app");
    if (!existsSync(join(appPath, "Contents", "Info.plist"))) {
      return { ok: false, reason: "bundle_mismatch", detail: "Extracted archive did not contain ContoBot.app." };
    }

    await verifyCodeSign(appPath);
    const [bundleInfo, signature] = await Promise.all([readBundleInfo(appPath), readAppSignature(appPath)]);
    const bundleCheck = verifyBundleMetadata({
      bundleId: bundleInfo.bundleId,
      revision: bundleInfo.revision,
      build: bundleInfo.build,
      signature,
      manifest,
    });
    if (!bundleCheck.ok) {
      logLine(`prebuilt bundle refused (${bundleCheck.reason}): ${bundleCheck.detail}`);
      return bundleCheck;
    }

    const verifyMs = Math.max(0, now() - verifyStart);
    const staged: StagedPrebuilt = {
      version: manifest.version,
      build: manifest.build,
      revision: manifest.revision,
      notes: manifest.notes,
      channel: manifest.channel,
      appPath,
      certRequirement: manifest.certRequirement,
      stagedAt: new Date(now()).toISOString(),
      downloadMs,
      verifyMs,
    };
    saveStagedPrebuilt(staged, deps);
    // Remove any older staged revisions left behind in cacheDir.
    if (existing && existing.revision !== staged.revision) {
      rmSync(dirname(existing.appPath), { recursive: true, force: true });
    }
    await notifyWindowsReady(staged, deps);
    return { ok: true, staged, reused: false };
  } catch (error) {
    rmSync(extractDir, { recursive: true, force: true });
    return {
      ok: false,
      reason: "signature_mismatch",
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    rmSync(partPath, { force: true });
  }
}

async function notifyWindowsReady(staged: StagedPrebuilt, deps: PrebuiltDeps): Promise<void> {
  if (deps.notifyReady) {
    await deps.notifyReady({ version: staged.version, notes: staged.notes });
    return;
  }
  await appUpdate.foundReady(staged.version, staged.notes, appUpdate.callServerPages(allServerWindows));
}

/**
 * Swaps `/Applications/ContoBot.app` with the verified staged prebuilt bundle using `switchScript`, without compiling
 * anything. Refuses to interrupt working agents unless `force: true` is passed by the person.
 */
export async function applyPrebuiltUpdate(
  options: { reopen?: boolean; force?: boolean; quitManagedExternally?: boolean } = {},
  deps: PrebuiltDeps = {},
): Promise<ApplyPrebuiltResult> {
  const reopen = options.reopen !== false;
  const force = options.force === true;
  const installed = await (deps.readInstalledInfo ?? readRunningMacInfo)();
  if (!installed) return { applied: false, reason: "no_installed_info" };

  const staged = loadStagedPrebuilt(installed, deps);
  if (!staged) return { applied: false, reason: "not_ready" };

  const installedApp = deps.installedApp ?? INSTALLED_APP;
  const execPath = deps.execPath ?? process.execPath;
  if (execPath !== `${installedApp}/Contents/MacOS/ContoBot`) {
    return { applied: false, reason: "outside_applications" };
  }

  if (!force) {
    const working = await (deps.checkAgentsWorking ?? checkWorkingAgents)();
    if (working !== "no") return { applied: false, blockedByAgents: working };
  }

  const now = deps.now ?? Date.now;
  const swapStart = now();
  const readBundleInfo = deps.readBundleInfo ?? readPlistBundleInfo;
  const verifyCodeSign = deps.verifyCodeSign ?? defaultVerifyCodeSign;
  const readAppSignature = deps.readAppSignature ?? readSignature;
  const copyBundle = deps.copyBundle ?? defaultCopyBundle;
  const spawnSwitch = deps.spawnSwitch ?? defaultSpawnSwitch;

  // Re-verify right before touching /Applications so nothing altered the staged folder while waiting.
  try {
    await verifyCodeSign(staged.appPath);
    const [bundleInfo, nextSignature] = await Promise.all([
      readBundleInfo(staged.appPath),
      readAppSignature(staged.appPath),
    ]);
    const check = verifyBundleMetadata({
      bundleId: bundleInfo.bundleId,
      revision: bundleInfo.revision,
      build: bundleInfo.build,
      signature: nextSignature,
      manifest: {
        appId: "app.contobot.desktop",
        revision: staged.revision,
        build: staged.build,
        certRequirement: staged.certRequirement,
      },
    });
    if (!check.ok) {
      clearStagedPrebuilt(deps);
      return { applied: false, reason: check.reason };
    }

    const installedSignature = await readAppSignature(installedApp).catch(() => null);
    const outlook = keychainOutlook(installedSignature, nextSignature);
    const advice = signingAdvice(outlook, null);

    const stageParent = deps.stageParentDir ?? dirname(installedApp);
    const stage = mkdtempSync(join(stageParent, ".contobot-update-"));
    const next = join(stage, "ContoBot.app");
    const previous = join(stage, "Anterior.app");
    try {
      await copyBundle(staged.appPath, next);
      await verifyCodeSign(next);

      const backupStart = now();
      if (deps.backupLocalDb) {
        await deps.backupLocalDb();
      } else if (existsSync(folder().db())) {
        await backupFromWindow();
      }
      const backupMs = Math.max(0, now() - backupStart);

      const script = prebuiltSwitchScript({ reopen });
      await spawnSwitch({
        script,
        pid: process.pid,
        installed: installedApp,
        previous,
        next,
        stage,
      });

      const writeNote = deps.writeNote ?? leaveUpdateNote;
      const language =
        deps.language ??
        (() => {
          try {
            return noticeLanguage();
          } catch {
            return "pt-BR";
          }
        })();
      writeNote({
        from: installed.revision,
        to: staged.revision,
        fromLabel: installed.fromLabel,
        toLabel: staged.version,
        changes: staged.notes,
        language,
        ...(advice ? { signing: `${advice.message}.\n${advice.detail}` } : {}),
      });

      const swapPrepMs = Math.max(0, now() - swapStart);
      (deps.recordTiming ?? recordUpdateTiming)({
        at: new Date(now()).toISOString(),
        mode: "prebuilt",
        version: staged.version,
        downloadMs: staged.downloadMs,
        verifyMs: staged.verifyMs,
        backupMs,
        swapPrepMs,
        totalBeforeExitMs: swapPrepMs,
      });

      clearStagedPrebuilt(deps);

      if (!options.quitManagedExternally) {
        await (deps.stopChildren ?? stopChildrenBeforeUpdate)();
        (deps.exitApp ?? ((code) => api().app.exit(code)))(0);
      }
      return { applied: true, version: staged.version };
    } catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  } catch (error) {
    logLine(`prebuilt swap failed: ${error instanceof Error ? error.message : String(error)}`);
    return { applied: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Called during graceful quit (`lifecycle.ts`): if a verified prebuilt update is staged and no agent is working,
 * schedules the bundle swap for right after this process exits, without reopening the app the person just closed.
 */
export async function installPrebuiltOnQuit(deps: PrebuiltDeps = {}): Promise<boolean> {
  if ((deps.platform ?? process.platform) !== "darwin") return false;
  const result = await applyPrebuiltUpdate({ reopen: false, force: false, quitManagedExternally: true }, deps);
  return result.applied;
}
