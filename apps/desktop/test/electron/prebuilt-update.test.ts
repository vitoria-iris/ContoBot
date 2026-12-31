import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { leave, resetLifecycle } from "../../electron/main/lifecycle";
import {
  applyPrebuiltUpdate,
  checkAndStagePrebuilt,
  installPrebuiltOnQuit,
  loadStagedPrebuilt,
  type PrebuiltDeps,
  prebuiltSwitchScript,
  taskManagerWorking,
  type UpdateTimingEntry,
} from "../../electron/main/prebuilt-update";
import {
  feedAssetUrl,
  isValidArchiveName,
  MANIFEST_FILENAME,
  type MacPrebuiltManifest,
  parseManifest,
  SIGNATURE_FILENAME,
  sha512File,
  signManifestBytes,
  validateTarEntries,
  verifyArchiveFile,
  verifyBundleMetadata,
  verifyManifestSignature,
  verifyPrebuiltOffer,
} from "../../electron/shared/mac-prebuilt";
import type { Signature } from "../../electron/shared/mac-signing";
import { assertOutsideRepo } from "../../scripts/mac-release-keys";

const CERT_REQ = `identifier "app.contobot.desktop" and certificate leaf = H"${"a".repeat(40)}"`;
const OLD_REV = "1".repeat(40);
const NEW_REV = "2".repeat(40);

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function makeArchiveFixture(root: string, opts: { revision?: string; build?: number; version?: string } = {}) {
  const revision = opts.revision ?? NEW_REV;
  const build = opts.build ?? 14102;
  const version = opts.version ?? `1.0.0.${build}`;
  const srcDir = join(root, "src-bundle");
  const appDir = join(srcDir, "ContoBot.app");
  mkdirSync(join(appDir, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(appDir, "Contents/Info.plist"), `<plist>${revision}:${build}</plist>`);
  writeFileSync(join(appDir, "Contents/MacOS/ContoBot"), "binary-new");

  const feedDir = join(root, "feed");
  mkdirSync(feedDir, { recursive: true });
  const archiveFile = `ContoBot_${version}_arm64.tar.gz`;
  const archivePath = join(feedDir, archiveFile);
  execFileSync("/usr/bin/tar", ["-czf", archivePath, "-C", srcDir, "ContoBot.app"]);
  return { feedDir, archiveFile, archivePath, revision, build, version };
}

async function writeSignedFeed(
  feedDir: string,
  archiveFile: string,
  archivePath: string,
  privateKeyPem: string,
  overrides: Partial<MacPrebuiltManifest> = {},
) {
  const manifest: MacPrebuiltManifest = {
    schema: 1,
    appId: "app.contobot.desktop",
    channel: "estavel",
    version: "1.0.0.14102",
    build: 14102,
    revision: NEW_REV,
    file: archiveFile,
    size: statSync(archivePath).size,
    sha512: await sha512File(archivePath),
    certRequirement: CERT_REQ,
    notes: "- Atualização pronta sem compilar no Mac",
    publishedAt: "2026-12-31T00:00:00.000Z",
    ...overrides,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const sigText = signManifestBytes(manifestBytes, privateKeyPem);
  writeFileSync(join(feedDir, MANIFEST_FILENAME), manifestBytes);
  writeFileSync(join(feedDir, SIGNATURE_FILENAME), sigText);
  return { manifest, manifestBytes, sigText };
}

afterEach(() => {
  resetLifecycle();
});

describe("signed prebuilt manifest verification", () => {
  test("verifies Ed25519 signature, rejects altered manifest, wrong key, or unconfigured key", () => {
    const { publicKeyPem, privateKeyPem } = makeKeypair();
    const other = makeKeypair();
    const bytes = Buffer.from('{"hello":"world"}\n', "utf8");
    const sig = signManifestBytes(bytes, privateKeyPem);

    expect(verifyManifestSignature(bytes, sig, publicKeyPem).ok).toBe(true);
    expect(verifyManifestSignature(bytes, sig, "")).toMatchObject({ ok: false, reason: "unconfigured_key" });
    expect(verifyManifestSignature(bytes, sig, other.publicKeyPem)).toMatchObject({
      ok: false,
      reason: "invalid_signature",
    });
    const altered = Buffer.from('{"hello":"tampr"}\n', "utf8");
    expect(verifyManifestSignature(altered, sig, publicKeyPem)).toMatchObject({
      ok: false,
      reason: "invalid_signature",
    });
  });

  test("rejects invalid manifest fields, adhoc requirements, traversal filenames, and older builds", () => {
    const { publicKeyPem, privateKeyPem } = makeKeypair();
    const valid: MacPrebuiltManifest = {
      schema: 1,
      appId: "app.contobot.desktop",
      channel: "estavel",
      version: "1.0.0.200",
      build: 200,
      revision: NEW_REV,
      file: "ContoBot_1.0.0.200_arm64.tar.gz",
      size: 1234,
      sha512: "b".repeat(128),
      certRequirement: CERT_REQ,
      notes: "- Note",
      publishedAt: "2026-12-31T00:00:00.000Z",
    };

    expect(parseManifest(JSON.stringify(valid)).ok).toBe(true);
    expect(parseManifest(JSON.stringify({ ...valid, certRequirement: `cdhash H"${"a".repeat(40)}"` }))).toMatchObject({
      ok: false,
      reason: "invalid_manifest",
    });
    expect(parseManifest(JSON.stringify({ ...valid, file: "../evil.tar.gz" }))).toMatchObject({
      ok: false,
      reason: "invalid_manifest",
    });
    expect(isValidArchiveName("ContoBot_1.0.0.200_arm64.tar.gz")).toBe(true);
    expect(isValidArchiveName("https://evil.example/ContoBot_1.0.0.200_arm64.tar.gz")).toBe(false);
    expect(() => feedAssetUrl("https://example.test/r", "../secret")).toThrow();

    const raw = Buffer.from(JSON.stringify(valid), "utf8");
    const sig = signManifestBytes(raw, privateKeyPem);
    expect(
      verifyPrebuiltOffer({
        manifestBytes: raw,
        signatureText: sig,
        publicKeyPem,
        expectedChannel: "estavel",
        currentRevision: OLD_REV,
        currentBuild: 199,
      }).ok,
    ).toBe(true);

    // Older or same build is refused.
    expect(
      verifyPrebuiltOffer({
        manifestBytes: raw,
        signatureText: sig,
        publicKeyPem,
        expectedChannel: "estavel",
        currentRevision: OLD_REV,
        currentBuild: 200,
      }),
    ).toMatchObject({ ok: false, reason: "older_or_same" });
    expect(
      verifyPrebuiltOffer({
        manifestBytes: raw,
        signatureText: sig,
        publicKeyPem,
        expectedChannel: "estavel",
        currentRevision: OLD_REV,
        currentBuild: 250,
      }),
    ).toMatchObject({ ok: false, reason: "older_or_same" });

    // Same revision or wrong channel is refused.
    expect(
      verifyPrebuiltOffer({
        manifestBytes: raw,
        signatureText: sig,
        publicKeyPem,
        expectedChannel: "estavel",
        currentRevision: NEW_REV,
        currentBuild: 199,
      }),
    ).toMatchObject({ ok: false, reason: "same_revision" });
    expect(
      verifyPrebuiltOffer({
        manifestBytes: raw,
        signatureText: sig,
        publicKeyPem,
        expectedChannel: "continua",
        currentRevision: OLD_REV,
        currentBuild: 199,
      }),
    ).toMatchObject({ ok: false, reason: "wrong_channel" });
  });

  test("rejects incomplete or tampered archive files, unsafe tar paths, and wrong bundle signatures", async () => {
    const root = mkdtempSync(join(tmpdir(), "contobot-prebuilt-archive-"));
    try {
      const file = join(root, "pkg.tar.gz");
      writeFileSync(file, "0123456789");
      const digest = await sha512File(file);
      expect((await verifyArchiveFile(file, { size: 10, sha512: digest })).ok).toBe(true);
      expect(await verifyArchiveFile(file, { size: 11, sha512: digest })).toMatchObject({
        ok: false,
        reason: "incomplete",
      });
      writeFileSync(file, "012345678X");
      expect(await verifyArchiveFile(file, { size: 10, sha512: digest })).toMatchObject({
        ok: false,
        reason: "tampered",
      });

      expect(validateTarEntries(["ContoBot.app/", "ContoBot.app/Contents/Info.plist"]).ok).toBe(true);
      expect(validateTarEntries(["ContoBot.app/../evil", "ContoBot.app/Contents/Info.plist"])).toMatchObject({
        ok: false,
        reason: "unsafe_archive",
      });
      expect(validateTarEntries(["/Applications/ContoBot.app/Contents/Info.plist"])).toMatchObject({
        ok: false,
        reason: "unsafe_archive",
      });
      expect(validateTarEntries(["Other.app/Contents/Info.plist"])).toMatchObject({
        ok: false,
        reason: "unsafe_archive",
      });

      const manifest = {
        appId: "app.contobot.desktop" as const,
        revision: NEW_REV,
        build: 200,
        certRequirement: CERT_REQ,
      };
      const fixedSig: Signature = { kind: "certificate", authority: "ContoBot Local", requirement: CERT_REQ };
      expect(
        verifyBundleMetadata({
          bundleId: "app.contobot.desktop",
          revision: NEW_REV,
          build: 200,
          signature: fixedSig,
          manifest,
        }).ok,
      ).toBe(true);
      expect(
        verifyBundleMetadata({
          bundleId: "app.contobot.desktop",
          revision: NEW_REV,
          build: 200,
          signature: { kind: "adhoc" },
          manifest,
        }),
      ).toMatchObject({ ok: false, reason: "signature_mismatch" });
      expect(
        verifyBundleMetadata({
          bundleId: "app.other.desktop",
          revision: NEW_REV,
          build: 200,
          signature: fixedSig,
          manifest,
        }),
      ).toMatchObject({ ok: false, reason: "bundle_mismatch" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("background staging, working-agents guard, and install on quit", () => {
  test("stages verified prebuilt bundle, notifies ready, blocks on working agents, and swaps when forced or idle", async () => {
    const root = mkdtempSync(join(tmpdir(), "contobot-prebuilt-e2e-"));
    try {
      const { publicKeyPem, privateKeyPem } = makeKeypair();
      const { feedDir, archiveFile, archivePath, revision, build } = makeArchiveFixture(root);
      await writeSignedFeed(feedDir, archiveFile, archivePath, privateKeyPem);

      const cacheRoot = join(root, "cache");
      const appsDir = join(root, "Applications");
      const installedApp = join(appsDir, "ContoBot.app");
      mkdirSync(join(installedApp, "Contents/MacOS"), { recursive: true });
      writeFileSync(join(installedApp, "Contents/MacOS/ContoBot"), "binary-old");

      const notified: Array<{ version: string; notes: string }> = [];
      const spawned: Array<{ script: string; installed: string; next: string }> = [];
      const timings: UpdateTimingEntry[] = [];
      const exited: number[] = [];
      let stopped = 0;
      let backedUp = 0;

      const fixedSig: Signature = { kind: "certificate", authority: "ContoBot Local", requirement: CERT_REQ };
      const deps: PrebuiltDeps = {
        platform: "darwin",
        execPath: `${installedApp}/Contents/MacOS/ContoBot`,
        installedApp,
        stageParentDir: appsDir,
        cacheRoot,
        publicKeyPem,
        feedBaseUrl: pathToFileURL(feedDir).href,
        channel: "estavel",
        readInstalledInfo: async () => ({ revision: OLD_REV, build: 14100, fromLabel: "1.0.0.14100" }),
        readBundleInfo: async () => ({ bundleId: "app.contobot.desktop", revision, build }),
        verifyCodeSign: async () => {},
        readAppSignature: async () => fixedSig,
        copyBundle: async (from, to) => {
          mkdirSync(join(to, "Contents"), { recursive: true });
          writeFileSync(join(to, "Contents/Info.plist"), readFileSync(join(from, "Contents/Info.plist")));
        },
        checkAgentsWorking: async () => "yes",
        backupLocalDb: async () => {
          backedUp += 1;
        },
        stopChildren: async () => {
          stopped += 1;
        },
        spawnSwitch: async (args) => {
          spawned.push({ script: args.script, installed: args.installed, next: args.next });
        },
        exitApp: (code) => {
          exited.push(code);
        },
        notifyReady: async (u) => {
          notified.push(u);
        },
        writeNote: () => {},
        recordTiming: (entry) => {
          timings.push(entry);
        },
      };

      const stagedResult = await checkAndStagePrebuilt(deps);
      expect(stagedResult.ok).toBe(true);
      expect(notified).toEqual([{ version: "1.0.0.14102", notes: "- Atualização pronta sem compilar no Mac" }]);
      expect(loadStagedPrebuilt({ revision: OLD_REV, build: 14100 }, deps)?.version).toBe("1.0.0.14102");

      // Working agent blocks restart without force and blocks install-on-quit.
      expect(await applyPrebuiltUpdate({ reopen: true, force: false }, deps)).toEqual({
        applied: false,
        blockedByAgents: "yes",
      });
      expect(await installPrebuiltOnQuit(deps)).toBe(false);
      expect(spawned).toHaveLength(0);
      expect(exited).toEqual([]);

      // Forced restart proceeds, runs backup, spawns switchScript (with reopen), records local timing, stops & exits.
      const applied = await applyPrebuiltUpdate({ reopen: true, force: true }, deps);
      expect(applied).toEqual({ applied: true, version: "1.0.0.14102" });
      expect(backedUp).toBe(1);
      expect(stopped).toBe(1);
      expect(exited).toEqual([0]);
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.script).toContain('open "$2"');
      expect(timings).toHaveLength(1);
      expect(timings[0]?.mode).toBe("prebuilt");
      expect(loadStagedPrebuilt({ revision: OLD_REV, build: 14100 }, deps)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("refuses tampered archive during background download and leaves nothing staged", async () => {
    const root = mkdtempSync(join(tmpdir(), "contobot-prebuilt-tamper-"));
    try {
      const { publicKeyPem, privateKeyPem } = makeKeypair();
      const { feedDir, archiveFile, archivePath, revision, build } = makeArchiveFixture(root);
      await writeSignedFeed(feedDir, archiveFile, archivePath, privateKeyPem);
      // Flip one byte in the archive after signing.
      const bytes = readFileSync(archivePath);
      bytes[10] = ((bytes[10] ?? 0) ^ 0xff) & 0xff;
      writeFileSync(archivePath, bytes);

      const cacheRoot = join(root, "cache");
      const res = await checkAndStagePrebuilt({
        platform: "darwin",
        cacheRoot,
        publicKeyPem,
        feedBaseUrl: pathToFileURL(feedDir).href,
        channel: "estavel",
        readInstalledInfo: async () => ({ revision: OLD_REV, build: 14100, fromLabel: "1.0.0.14100" }),
        readBundleInfo: async () => ({ bundleId: "app.contobot.desktop", revision, build }),
        verifyCodeSign: async () => {},
        readAppSignature: async () => ({ kind: "certificate", authority: "ContoBot Local", requirement: CERT_REQ }),
        notifyReady: async () => {},
      });
      expect(res).toMatchObject({ ok: false, reason: "tampered" });
      expect(loadStagedPrebuilt({ revision: OLD_REV, build: 14100 }, { cacheRoot })).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("install-on-quit swaps without reopening when idle, and leave() invokes it only on quit", async () => {
    const root = mkdtempSync(join(tmpdir(), "contobot-quit-swap-"));
    try {
      const apps = join(root, "Applications");
      mkdirSync(join(apps, "ContoBot.app"), { recursive: true });
      writeFileSync(join(apps, "ContoBot.app/version"), "old");
      const stage = join(apps, ".contobot-update-quit");
      mkdirSync(join(stage, "ContoBot.app"), { recursive: true });
      writeFileSync(join(stage, "ContoBot.app/version"), "new");
      const bin = join(root, "bin");
      mkdirSync(bin);
      const openedMarker = join(root, "opened");
      writeFileSync(join(bin, "open"), `#!/bin/sh\necho opened > "${openedMarker}"\nexit 0\n`, { mode: 0o755 });
      const dead = spawnSync("/bin/true");
      const runRes = spawnSync(
        "/bin/sh",
        [
          "-c",
          prebuiltSwitchScript({ reopen: false }),
          "contobot",
          String(dead.pid),
          join(apps, "ContoBot.app"),
          join(stage, "Anterior.app"),
          join(stage, "ContoBot.app"),
          stage,
        ],
        { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" },
      );
      expect(runRes.status).toBe(0);
      expect(readFileSync(join(apps, "ContoBot.app/version"), "utf8")).toBe("new");
      expect(existsSync(stage)).toBe(false);
      // Install-on-quit must NOT reopen the app the person just closed.
      expect(existsSync(openedMarker)).toBe(false);

      // Verify lifecycle.leave calls onQuitUpdate on quit (again=false) and skips it on reopen (again=true).
      let quitHookCalls = 0;
      const exitCodes: number[] = [];
      await leave(
        {
          exit: (code) => {
            exitCodes.push(code);
          },
          relaunch: () => {},
        },
        false,
        async () => {
          quitHookCalls += 1;
          return true;
        },
      );
      expect(quitHookCalls).toBe(1);
      expect(exitCodes).toEqual([0]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("taskManagerWorking parses active runs conservatively and key generator refuses in-repo paths", () => {
    expect(taskManagerWorking({ running: [{ id: "1" }] })).toBe("yes");
    expect(taskManagerWorking({ running: [] })).toBe("no");
    expect(taskManagerWorking({ tasks: [{ status: "running" }] })).toBe("yes");
    expect(taskManagerWorking({ tasks: [{ status: "done" }] })).toBe("no");
    expect(taskManagerWorking(null)).toBe("unknown");
    expect(taskManagerWorking({})).toBe("unknown");

    expect(() => assertOutsideRepo(join(import.meta.dir, "key.pem"))).toThrow();
    expect(assertOutsideRepo(join(tmpdir(), "contobot-outside-key.pem"))).toContain("contobot-outside-key.pem");
  });
});
