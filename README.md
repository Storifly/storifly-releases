# Storifly Desktop

Install the Desktop pilot with Node.js 22.14 or later.

```sh
npx @storifly/desktop@next install
```

After the first stable release is approved, use `npx @storifly/desktop@latest install` for the stable channel. Until then, `latest` points to the package name reservation.

The CLI downloads the installer for your operating system and native CPU, verifies its size, SHA-256 and publisher, then opens it. On macOS, drag Storifly Desktop into Applications. On Windows, follow the setup wizard. The CLI leaves the verified installer in a separate folder in Downloads so the operating system can finish installing it.

The first release targets Apple Silicon and Intel Macs. Releases with Windows support also include ARM64 and x64 installers. Each release lists its supported targets. You can also download an installer directly from [GitHub Releases](https://github.com/Storifly/storifly-releases/releases).

## Pin a version or download a file

To repeat an installation, use the version number from the release. To keep an installer without opening it, run the download command in an empty directory or specify an output folder.

```sh
npx @storifly/desktop@<version> install
npx @storifly/desktop@<version> download --output ./installers
```

`download` preserves existing files. A size, digest or native signature error aborts before launch and removes the partial download. On macOS the CLI checks the Developer ID team and Gatekeeper. On Windows it checks the Authenticode publisher and timestamp. Both downloads retain operating-system origin metadata.

## Verify a direct download

Every immutable release includes `release-manifest.json`, `SHA256SUMS`, blockmaps and a CycloneDX SBOM for each installer. GitHub can verify a downloaded file against its signed release attestation. Replace the placeholders with the release tag and the local file.

```sh
gh release verify <tag> --repo Storifly/storifly-releases
gh release verify-asset <tag> <installer> --repo Storifly/storifly-releases
```

Maintainers can find instructions for testing, promotion and rollback in the [release runbook](docs/releasing.md).
