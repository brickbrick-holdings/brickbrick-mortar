# Windows releases

Mortar is a portable Windows x64 executable. Version 0.6.0 is the first build that checks GitHub Releases for updates. Users of older builds download it once. The updater authenticates the release manifest with an embedded Ed25519 public key and verifies the executable size and SHA-256 before installation. Windows Authenticode signing is separate.

1. Set the same version in the root and web package manifests, Cargo.toml and tauri.conf.json. Refresh Cargo.lock. Update the README download links. Run `pnpm test`, `pnpm package:win` and the packaged desktop smoke tests.
2. On the release Windows account run `powershell -NoProfile -File scripts/sign-release.ps1` from the repository root. This reads the DPAPI CurrentUser protected PKCS#8 signing key at `%LOCALAPPDATA%/BrickBrick/MortarRelease/signing-key.dpapi`. It verifies the public key against `src-tauri/update-public-key.txt` before writing `release/vVERSION/latest.json`. Handle signing-key backup or recovery through the owner's private credential storage. A new key requires a trusted release containing its public key.
3. Tag the tested commit `vVERSION`. Create a draft GitHub release for that tag. Upload `Mortar-VERSION-windows-x64.exe`, `latest.json`, `SHA256SUMS.txt` and `THIRD-PARTY-NOTICES.txt`. Publish the complete draft as the latest stable release. Download the published executable and compare its digest to the manifest.
4. Test Settings > Check for updates on a previous updater-enabled version. Keep a project open, choose Update & Restart, and verify the edit and provider settings after relaunch. For a repeatable Windows test, run `node tests/update-windows.mjs <previous-updater-enabled.exe> <published.exe>` after publication. The test uses an isolated copy of the older executable and a fresh project library. The executable needs a writable installation folder. A failed download leaves the installed executable in place.

The signed UTF-8 payload contains four lines followed by a final LF: `mortar-windows-x64`, canonical semantic version, decimal byte count, lowercase SHA-256. The JSON signature is standard base64. The client constructs the versioned asset URL under this repository. Projects, provider credentials and application data are separate from the executable.

## Publisher credentials

Configure Actions repository secrets in Settings > Secrets and variables > Actions. Set one complete Windows group and one complete Apple group. The Windows job checks Azure, SignPath and PFX in that order. A partial selected configuration stops the build. Missing credentials produce explicitly unsigned packages.

| Target | Secrets | Values |
| --- | --- | --- |
| Azure Artifact Signing | AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET | Tenant and application IDs and credential for a certificate profile signer |
| Azure profile | AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE | Regional HTTPS endpoint, account name and public trust certificate profile |
| Windows PFX | WINDOWS_CERT_PFX_B64, WINDOWS_CERT_PASSWORD | Base64 PFX with private key, plus its password |
| Apple identity | APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY | Base64 Developer ID Application P12, password and full certificate identity |
| Apple notarization | APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID | Account email, app-specific password and developer team ID |

The workflow signs the Windows payload before packaging, then timestamps and verifies the installer. Mac builds sign the CLI and application, notarize the app archive, staple the app, then create, sign, notarize and staple the disk image. Empty signing groups produce notices and unsigned artifacts. Partial configuration fails the corresponding job. Verify the final files on clean installations. Signing identifies the publisher. SmartScreen reputation and device policies can still affect warnings.

The Linux job validates AppStream, sets the package maintainer and vendor, and checks the installed icon and metadata paths. Keep measurements under .qa/ or in CI artifacts. Describe user-visible changes in CHANGELOG.md.

[Windows reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) · [Azure action](https://github.com/Azure/artifact-signing-action) · [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

## Desktop integrations

Install the Rust wasm32-unknown-unknown target for local voice processing. Mortar uses its public Discord application ID and the mortar-mark artwork. Forks can override MORTAR_DISCORD_APP_ID at build time or launch. Rich Presence is enabled by default. Turn it off under Settings > General. Project names stay private unless separately enabled.

Local Windows signing requires SignTool on PATH, AZURE_SIGNING_DLIB pointing at Azure.CodeSigning.Dlib.dll, and the same six Azure environment variables as CI. Run scripts/sign-release.ps1 after packaging. It signs the executable before computing the updater signature. Sign the payload before creating an installer. The updater signature alone does not establish Windows publisher trust.

For distribution, substitute the tagged version and final signed SHA-256 digests in packaging/winget and packaging/homebrew. Validate the resulting YAML with winget validate and the cask with brew audit before submitting.

## SignPath

Import signpath-artifact-config.xml as a ZIP artifact configuration. Authorize the official GitHub integration for this repository and require approval for production signing. Set the submitter secret SIGNPATH_API_TOKEN and the secrets SIGNPATH_ORGANIZATION_ID, SIGNPATH_PROJECT_SLUG, SIGNPATH_SIGNING_POLICY_SLUG and SIGNPATH_ARTIFACT_CONFIGURATION_SLUG. Keep approval authority separate from the submitter.

The workflow verifies the editor and CLI before creating the installer. A separate request signs the finished installer. Publish only the final platform artifacts. Artifacts prefixed with unsigned- are signing inputs. A sponsored certificate identifies SignPath Foundation. An organization certificate identifies BrickBrick LLC. See the [code signing policy](CODE_SIGNING.md).
