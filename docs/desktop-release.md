# Maniu desktop release

English | [中文](desktop-release.zh.md)

> The Chinese file `docs/desktop-release.zh.md` is the authoritative release facts text; this file is the synchronized English mirror kept at the original path as a compatibility entry, and conflicts resolve in favor of the Chinese text. The pre-merge English original is archived at [desktop-release.en-original.md](../maniu/docs/archive/release/desktop-release.en-original.md).

## 0. Purpose and authority

This document is the single source of Maniu desktop release facts: product identity, version scheme, user data, the current Windows packaging chain, the planned update source, the signing gap, the macOS adaptation backlog, release steps, and unverified boundaries. Code, packaging scripts, and release configuration implement these facts; where an upstream publishing document states a different destination or identity, this document governs Maniu releases.

The development ledger remains [tasks.yaml](tasks.yaml), and product data remains `.spec/`. The current release implementation is `packages/maniu/desktop` and `packages/maniu/client`; the legacy upstream shell `apps/desktop` was removed during pruning, and this document no longer treats its file list as current fact. All hostnames, bucket names, account IDs, and certificate subjects below are placeholders; real values live only in ignored release configuration and never in this repository.

## 1. Product identity

### 1.1 Application identity

| Field | Maniu value |
|---|---|
| Product name | Maniu |
| Windows executable | Maniu.exe |
| macOS bundle | Maniu.app (pending T-80) |
| Application identifier | ai.lansi.maniu |
| URL scheme | maniu |
| Windows installation directory | %LOCALAPPDATA%\Programs\Maniu |
| macOS bundle identifier | ai.lansi.maniu (pending T-80) |
| Icons | the Maniu icon set under `packages/maniu/desktop/resources/` |
| Updater cache directory | maniu-updater |
| Copyright line | Copyright © 2026 Maniu |

The application identifier, product name, protocol, and artifact prefix are held by `IDENTITY` in `packages/maniu/desktop/scripts/package-config.mjs` and can be overridden by validated environment inputs such as `MANIU_APP_ID`. The Windows installer, Start Menu entry, uninstall entry, tray, and executable identity all derive from the same identity values rather than being hardcoded in multiple places.

### 1.2 Version scheme

Maniu release versions are independent of the upstream engine baseline; the current main-line engine baseline is `0.3.0-rc.2`, see [UPSTREAM-BASELINE.md](../maniu/UPSTREAM-BASELINE.md). Source manifests keep the package's own version; the release version is supplied at packaging time through `MANIU_RELEASE_VERSION` and becomes the installed application version and artifact version; the current default is decided by `packages/maniu/desktop/scripts/package-win.mjs`.

```
0.1.0
0.1.1
0.1.1-nightly.20261106.1
```

Versions are never reused and never roll back within a channel. The nightly channel accepts stable versions or prerelease versions; the latest channel accepts stable versions only. The channel is embedded at packaging time; installed applications keep their own channel and do not switch it.

### 1.3 User data, logs, and migration

| Platform | Application data (Electron userData) | Logs |
|---|---|---|
| Windows | %APPDATA%\Maniu | Determined by host and desktop output locations; no separate log directory has been verified |
| macOS | ~/Library/Application Support/Maniu (unverified, pending T-80) | Unverified |

Maniu starts with fresh application data; it does not migrate, copy, rename, or delete DeepSeek Harness data, `~/.dsh`, or any machine-level installation. The packaged host home is fixed at `~/.dsh`, while development uses the repository-local `.dsh-home` (overridable by explicit `DSH_HOME`), see `packages/maniu/desktop/src/home.ts`.

Preferences live in `lcoder-preferences.json` under Electron userData; manual copies from an old application directory are unsupported and unverified.

### 1.4 Deep links and single instance

- The installer registers the `maniu` protocol through electron-builder `protocols`, but the application layer does not yet register a `maniu://` route and parses no path or arguments.
- The single-instance lock is the first lifecycle step: a second process that cannot get the lock exits, and the existing instance focuses the main window on `second-instance`.
- Windows and Linux deliver subsequent launch arguments through `second-instance`; the current listener takes no arguments, so it only focuses the owner; forwarding protocol arguments and routing are follow-up work.
- Application-side `maniu://` routing and task-level routing are not implemented and are listed under T-80 or follow-up work; release notes must not describe them as supported.

## 2. Current Windows packaging chain

Status: the first **unsigned** Windows packaging chain has landed (T-197 C3); artifacts are an NSIS per-user installer and `win-unpacked`. The first release carries **no auto-update**: `publish` is `null`, `electron-updater` is not a dependency, and artifacts are not publishable feed artifacts.

### 2.1 Commands

```sh
export pnpm_config_verify_deps_before_run=false
pnpm --filter @maniu/desktop run build
pnpm --filter @maniu/client run build
node packages/maniu/desktop/scripts/package-win.mjs
```

- The version is set by `MANIU_RELEASE_VERSION` (default `0.1.0`); neither the upstream package version nor `0.0.0` in `packages/maniu/desktop` is changed.
- The host dependency tree is produced by `pnpm --filter @maniu/desktop deploy --prod --legacy`; `MANIU_SKIP_DEPLOY=1` reuses an existing tree.
- Artifacts land in `packages/maniu/desktop/.desktop-build/artifacts/`: `maniu-<version>-win-x64-unsigned.exe` and `win-unpacked/`; the weight log is written under `maniu/logs/`.

### 2.2 Artifact layout and dependency pruning

| Location | Content |
| --- | --- |
| `app.asar` | The shell's `lib/` (main process, preload) and `package.json` |
| `resources/dsh/` | The host dependency tree produced by `pnpm deploy` (with `host-entry.js` and `@maniu/kernel`) |
| `resources/profile/` | Release profile assembly sources |
| `resources/client-dist/` | New client Vite artifacts |
| `resources/runtime/` | T-183 node-only runtime payload (`primary-runtime/` and `runtime/bin/node.exe`) |
| `resources/app.ico`, `tray.ico` | Application and tray icons |
| Outside `resources/dsh` | No libreoffice-kit, Python runtime, or experimental packages in the bundle |

The packaged host home is `~/.dsh`; development keeps the repository-local `.dsh-home`. The shell resolves no repository-relative paths: when `app.isPackaged` is true, the client, profile, host entry, tray, and runtime all use `process.resourcesPath`.

Packaging prunes the hoisted tree produced by `pnpm deploy`: it keeps only workspace links in the `@maniu/desktop` dependency closure and copies them as real directories, removes payloads the release profile never imports, and refreshes `@maniu/kernel` and `@maniu/desktop` from repository sources. The hard assertion in `assertDeployClean` fails packaging and prints the path if `libreoffice-kit*`, `dsh-desktop`, experimental packages, any symlink, or `node.exe` / `electron.exe` appear in the deployed tree.

| Item | Before pruning | After pruning (measured in this tree on 2026-11-15) |
| --- | ---: | ---: |
| Host dependency tree | 803,464,611 B | 264,974,028 B |
| win-unpacked | 1,405,675,142 B | 867,184,778 B |
| Installer | 441,893,637 B | 235,168,904 B |

`@deepseek-ai/dsh` and `@deepseek-ai/dsh-web-app` remain in the `@maniu/desktop` dependencies because host startup and API rows need them; splitting them into independent host packages has not been done, and this round excludes unrelated payloads through the dependency pruning above.

### 2.3 Install and verification

```powershell
.\maniu-0.1.0-win-x64-unsigned.exe /S
```

Silent installation lands at `%LOCALAPPDATA%\Programs\Maniu\Maniu.exe`; `win-unpacked\Maniu.exe` can also run directly. The installer is per-user (`oneClick:false`, `allowToChangeInstallationDirectory:false`); measurements show `FileVersion=0.1.0`, `ProductName=Maniu`, and the installed state passes the probes.

- In Git Bash call the installer with `//S`: `/S` is rewritten by MSYS path conversion to `S:/`, and the installer spins on CPU instead of finishing silently.
- Packaged probes point `MANIU_PROBE_EXECUTABLE` at `win-unpacked\Maniu.exe`, pass `MANIU_PROBE_PACKAGED=1` to drop development-only arguments, and keep the repository-local home without writing `%APPDATA%`.

### 2.4 Manual steps

These steps cannot be replaced by local scripts; unsigned artifacts must not enter a production feed.

| # | Step | Deliverable |
| ---: | --- | --- |
| 1 | Insert the SafeNet EV USB token and enter the PIN | Signed installer |
| 2 | Fill the Windows signing environment variables with a certificate `publisherName` matching the package | Signing-capable environment |
| 3 | Run signed packaging on the production machine and check the signing timestamp and `publisherName` | Archived package and verification record |
| 4 | Configure the download prefix and feed (`lcoder-desk/...`); the first release has no feed, so do not upload before wiring it | Feed objects and fixed download names |
| 5 | GitHub workflow dispatch and release approval | Release record |
| 6 | Install → launch → sign in → send one message → restart and read history on the signed package | Manual acceptance record |

Installer customizations (`installer.nsh`, 8-language custom copy, side images) have not been migrated to the new shell; the current 8 languages use electron-builder built-in translations. To restore the old shell's install-directory choice and branding copy, follow §6.1 of the archived plan `maniu/docs/archive/client/client-cutover-plan.md`.

### 2.5 Known limitations

- The host dependency tree is built against system Node (N-API modules share the ABI with Electron's Node); if an ABI error appears, rebuild the deploy with the Electron binary as the old shell did.
- The runtime payload comes from the old shell T-183 `win-x64` preparation; `runtime.json` still records `0.2.2-alpha.2`, the new shell does not validate that field, and it should be updated to this product's version before an official release.
- Host-side auto-update, install lock, and quit confirmation controls have not been ported; the first release exits on window close.
- macOS is not packaged; this round ships Windows only.
- The commands and byte baselines above come from T-197; engine upgrades or dependency changes require re-measuring and updating this table.

## 3. Update source and experience

Current state: the new shell's `checkUpdate` returns `unavailable` / `no-feed`, and `electron-updater` is not a dependency; the following are decided planning facts, not a wired implementation.

- **Update source**: planned to use a COS bucket and CDN public origin, with production object prefix `lcoder-desk/` and test batches under `lcoder-desk/<release-id>/`; targets cover win-x64, mac-arm64, mac-x64. Clients read only the CDN origin, never the COS endpoint.
- **Channels**: `latest` accepts stable versions only, `nightly` accepts stable or prerelease versions; the channel is embedded in the installer, and switching channels requires reinstalling.
- **Rollback**: republish the previous channel YAML, repoint fixed downloads, and submit a CDN purge; failed releases are not deleted; clients never downgrade, and upgraded users recover through a higher hotfix version.
- **Unverified**: real COS uploads, CDN caching and purge, DNS/TLS, signed auto-update, and upgrading from an older version are all unverified (T-81, T-82).

## 4. Signing gap

### 4.1 Windows unsigned

- The unsigned NSIS installer and executable carry no Authenticode signature; Windows SmartScreen warns about an unknown publisher, and some managed machines block download or launch by policy.
- The installer is per-user and needs no elevation, so users can still install and run the unsigned build after accepting the warning.
- Unsigned Windows builds are internal test artifacts, not public distribution artifacts, and must not be described as public distribution artifacts.
- The signed release path, SmartScreen reputation, and signed updates are unverified (T-82).

### 4.2 macOS unsigned

- macOS is not packaged yet (T-80); once implemented, unsigned builds still cannot pass Gatekeeper.
- Opening the app directly from a DMG may trigger App Translocation, running from a random read-only path; users must move the app to `/Applications` first.
- Users can bypass Gatekeeper through Finder's Open or remove the quarantine attribute, but release notes must state the security consequences and must not call the build notarized.
- Unsigned macOS builds can only be internal test artifacts; Developer ID and notarization required for public distribution belong to T-82.

### 4.3 T-82 exit condition

- Windows requires a code-signing certificate, Authenticode signatures on the installer and executable, and a verifiable publisher name in update metadata.
- macOS requires a Developer ID Application certificate, hardened runtime, notarization, and a stapled ticket on the distributed DMG and app.
- Acceptance requires `codesign --verify --deep --strict`, `spctl -a -vv`, and `xcrun stapler validate` to pass, a quarantined download to launch on a clean machine, and an upgrade from the previous signed version to succeed.
- Before T-82 closes, all Maniu builds circulate internally only and the settings page must say so.

## 5. macOS adaptation (T-80)

T-80 has not started; the old shell adaptation matrix became stale after pruning, and the list below keeps only the areas the current new shell must complete, accepted on a real Mac.

- Application menu and shortcuts: the macOS application, File, Edit, and Window menus must be localized while Cmd+C/V/A/Z/W/Q stay available; the current menu is Windows-oriented and needs item-by-item verification.
- Window and Dock: the frameless window must reserve space for macOS traffic lights and keep dragging; closing the last window keeps the app running; the Dock icon uses the Maniu icon.
- Directory picker and paths: project selection must use the native directory sheet and accept POSIX paths; path comparison canonicalizes with native realpath and never lowercases POSIX paths globally.
- Packaging and update formats: use `*-mac.yml` with ZIP as update payload and DMG as installer; both arm64 and x64 must be produced with the build host coverage recorded.
- Data and permissions: verify `~/Library/Application Support/Maniu` data and log directories plus microphone, screen-recording, and accessibility permission prompts.

## 6. Release process and rollback

### 6.1 Pre-release checks

- On the release commit, `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run packages/maniu`, and `pnpm run build` are all green; documentation changes must also compare the project rules' document gate item by item against the baseline without adding or worsening failures.
- A clean Windows machine installs the candidate package, opens a repository, holds one conversation, and runs one registered command; macOS candidates are accepted by T-80.
- The previous released version upgrades to the candidate in the same channel, or the release notes state that the upgrade path was not exercised.
- Before announcing a release, read back the feed file, blockmap, checksums, and fixed download from the public origin.
- The package record states the source commit and whether the workspace is dirty; packages from a dirty workspace never go to latest.

### 6.2 Release steps

1. Select the channel and release version and record both in release history before packaging.
2. Package one target with the Maniu build version and target channel; never reuse an artifact built for another channel.
3. When T-82 is available, sign and notarize; otherwise mark the artifact unsigned and internal-only.
4. macOS packages a DMG for installation and a ZIP for updates; Windows packages an NSIS executable, with the blockmap beside the update payload.
5. Upload binaries and blockmaps first, then the channel YAML; verify public URLs and feed content one by one.
6. Install the published artifact on a clean machine; if the channel already has users, complete one upgrade from the previous version.
7. Finally publish or repoint the fixed download, submit the production CDN purge, and tag the release after the public read-back succeeds.

### 6.3 Rollback

- Republish the previous channel YAML and confirm it still references readable binaries; keep the newer objects in place.
- Repoint the fixed download to the previous installer and submit a CDN purge for that URL.
- Do not delete the failed version. It is evidence for the next fix and preserves the option to diagnose installed clients.
- Installed clients on the newer version cannot downgrade. Publish a higher hotfix version; rollback only serves clients that have not updated yet.

## 7. Unverified boundaries

- Unsigned Windows auto-update is unverified; SmartScreen behavior on managed machines is unknown.
- macOS packaging, launching both architectures, and unsigned distribution are all unverified (T-80).
- Real COS uploads, CDN caching, CDN purge, DNS, TLS, and bucket permissions are unverified until release credentials and the production origin exist (T-81).
- Signed Windows and macOS distribution is blocked on certificates and notarization (T-82).
- Migrating data from a DeepSeek Harness installation to Maniu is unsupported and unverified.
- macOS microphone, screen-recording, and accessibility permission prompts are unverified.
- Compatibility of packaged artifacts with the old engine version field in `runtime.json` is unverified.
- Signed acceptance of upgrading from the previous signed version and first launch on a clean machine is unverified.
