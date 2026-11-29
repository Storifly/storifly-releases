# Storifly Desktop Releases

Official signed binary distributions for **Storifly Desktop**.

## Downloads

Download the latest installers from [GitHub Releases](https://github.com/Storifly/storifly-releases/releases/latest):

- **macOS (Apple Silicon — arm64)**: `Storifly.Desktop-<version>-mac-arm64.dmg` (Developer ID signed, Apple notarized, and stapled)
- **macOS (Intel — x64)**: `Storifly.Desktop-<version>-mac-x64.dmg` (Developer ID signed, Apple notarized, and stapled)
- **Windows (x64)**: `Storifly.Desktop-Setup-<version>-x64.exe`
- **Windows (ARM64)**: `Storifly.Desktop-Setup-<version>-arm64.exe`

## Integrity & Signature Verification

Every release publishes `SHA256SUMS` and per-platform CycloneDX SBOMs (`*.cdx.json`).

### Verify SHA-256 checksum

```bash
shasum -a 256 -c SHA256SUMS --ignore-missing
```

### Verify macOS Gatekeeper notarization & signature

```bash
spctl --assess --type open --context context:primary-signature --verbose=2 Storifly.Desktop-*-mac-*.dmg
xcrun stapler validate Storifly.Desktop-*-mac-*.dmg
```
