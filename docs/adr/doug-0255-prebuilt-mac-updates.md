# doug-0255: Prebuilt signed macOS updates in the background

Status: accepted, 31 December 2026. This instance's own. Extends docs/adr/doug-0174-contbot-daily-update.md and docs/adr/doug-0242-stable-and-continuous.md.

## Context

On macOS, in-app updates downloaded the repository archive, installed dependencies, compiled the web app, server and
Electron bundle, packed a `.dmg`, and only then swapped `/Applications/ContoBot.app`. The progress bar budgeted
520 seconds (8 min 40 s) after the person clicked Update, and every update also packaged precompressed `.zst`/`.br`/`.gz`
web sidecars (~30 MB extra) that the embedded local server does not need.

Publishing via Apple's Developer ID + notarization costs US$ 99/year and is out of scope for now, so macOS's built-in
Squirrel updater cannot be adopted yet. However, our own bundle swap (`switchScript`) does not require an Apple
Developer account, provided we distribute a prebuilt `.app` signed with one fixed self-signed certificate and verify our
own cryptographic signature before touching `/Applications/ContoBot.app`.

## Decision

1. **Publish the prebuilt Apple Silicon `.app` on each `estavel` promotion.**
   `apps/desktop/scripts/package-mac-release.ts` builds `ContoBot.app` with `--app-only --require-signature` (no `.dmg`),
   archives it as `ContoBot_<version>_arm64.tar.gz`, writes `contobot-mac-arm64.json` (version, monotonic build number,
   revision, exact byte size, SHA-512, fixed `certificate leaf` requirement, and release notes), and signs the exact
   manifest bytes with an Ed25519 private key kept outside the repository (`contobot-mac-arm64.json.sig`).
   `.github/workflows/publish-mac-app.yml` runs on `push` to `estavel` (never on pull requests) on the standard
   GitHub-hosted `macos-15` runner (free on public repositories) and skips cleanly when signing secrets are not yet set.
2. **Cryptographic verification before swapping.**
   A SHA-512 next to the archive is not enough on its own. `apps/desktop/electron/shared/mac-prebuilt.ts` verifies:
   - the Ed25519 signature over the exact manifest bytes against the pinned public key (`PINNED_PUBLIC_KEY_PEM`);
   - matching `appId` (`app.contobot.desktop`) and channel, plus strict anti-downgrade (`build > installedBuild` and
     `revision !== installedRevision`);
   - exact byte size and constant-time SHA-512 match on the downloaded archive (refusing truncated or altered files);
   - tar entry safety (only `ContoBot.app/...`, no traversal or absolute paths);
   - unpacked `Info.plist` (`CFBundleIdentifier`, `ContoBotRevision`, `ContoBotBuild`), `codesign --verify --deep --strict`,
     and exact match against the manifest's fixed `certificate leaf` requirement (refusing unsigned or ad-hoc bundles).
3. **Background download, "Ready, restart" card, and install on quit.**
   `apps/desktop/electron/main/prebuilt-update.ts` downloads and verifies in the background, then notifies open windows
   so `AppUpdateCard` shows "Pronto, reiniciar" (with "Depois"). Restarting checks whether any agent is working on this
   Mac's runners or embedded local server and defaults to "Depois" when busy. On normal quit (`lifecycle.ts`), a
   verified staged bundle swaps via `switchScript({ reopen: false })` only when no agent is working. On restart,
   `switchScript({ reopen: true })` restores `Anterior.app` if macOS fails to open the new bundle.
4. **Smaller and faster desktop packages.**
   - `package-mac-local.ts --app-only` skips `.dmg` generation during updates and release archive builds.
   - `electron-builder.yml` excludes `**/*.{zst,br,gz}` from `resources/native/web`, and `package-mac-local.ts` sets
     `CONTOBOT_SKIP_PRECOMPRESS=1` for Vite, because `apps/server/src/http/static-assets.ts` serves plain files directly
     when precompressed sidecars are absent.
5. **Compatibility with already-installed apps.**
   `electron-builder.yml` keeps `publish: null`, `appId: app.contobot.desktop` and `productName: ContoBot`, and
   `paths.ts` keeps `SERVER_FOLDER = "contobot"`, so older installed apps still accept the bridge update (which compiles
   once on the Mac) and then use prebuilt updates from the next version onward.

## Consequences

- Until the release Ed25519 keypair is generated outside the repository and its public key is pinned, the app refuses
  unverifiable manifests and falls back to the existing source-build updater (now without `.dmg` or precompressed web
  copies).
- On a real Mac without an Apple account, the first switch from an older local certificate to the shared fixed
  certificate may prompt once for the Keychain password ("ContoBot Safe Storage", choose "Permitir Sempre"), and real
  hardware verification is run via `apps/desktop/scripts/prove-mac-prebuilt-update.ts`.
