# Publishing the Desktop CLI and promoting a release

## Configure the public distributor

1. Protect the default branch and the release tags. Enable immutable releases before the private Desktop workflow publishes its first candidate. Give the publisher GitHub App installation access to this repository. A published release event from the App starts the public workflow.
2. Verify ownership of the `@storifly` npm organization and package. The owner reserved `@storifly/desktop@0.0.0-bootstrap` by publishing a tarball containing only `package.json` under `--tag bootstrap --access public` with 2FA. npm also assigned `latest` to that initial reservation. Use package settings to register the trusted publishers below.
3. On npm, authorize only `Storifly/storifly-releases`, workflow `npm-release.yml`. Create one publisher for environment `npm-pilot` with direct publishing, and a second for `desktop-stable` with dist-tag management. Restrict the environments to protected release tags for pilot and the `main` branch for stable. Set `@osvaldoandrade` as required reviewer on `desktop-stable`. Protect approver and release credentials with 2FA. The jobs use GitHub-hosted runners, Node 24.24.0 and its bundled npm 11.21.3. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

## Candidate and pilot

The private build publishes the Mac or Mac/Windows candidate as an immutable release, leaving stable promotion for this workflow. The public workflow checks the tag, commit and release attestation. It packs the public CLI from the exact tag with the original verified release manifest. Each target installs this tarball into a clean prefix, downloads the signed installer, verifies its release attestation, installs Desktop and launches it with a fresh profile. A successful matrix produces a build attestation for the tested npm tarball.

The `npm-pilot` job publishes those exact bytes with npm provenance under `next`. Test `npx @storifly/desktop@next install` with the pilot. Capture the public tag, original candidate run ID, installer and package digests, pilot results and current stable tags before promotion.

npm can accept a package for processing several minutes before its version and provenance appear in the registry. The pilot job waits up to ten minutes for that metadata, then downloads the public tarball and checks its SHA-512 against the tested archive. If the download initially returns HTTP 404, it allows another ten minutes for the file to appear. If a wait expires, check `npm view @storifly/desktop@<version> dist --json` for the saved integrity and provenance before retrying the failed job. Once the matching version is visible, the retry only verifies it.

If GitHub missed the initial release event, dispatch `operation=build` **on its immutable tag**. If npm publication failed after the tarball was tested and attested, recover using the original run. This verifies the saved bytes again and accepts an existing npm version only when its integrity and provenance match. The original GitHub Actions artifact is retained for 90 days.

```sh
gh workflow run npm-release.yml --repo Storifly/storifly-releases --ref "$TAG" \
  -f operation=retry -f tested_run_id="$ORIGINAL_RUN"
```

If the npm publisher itself needs a fix, merge that fix into the protected distributor branch. Run the private candidate recovery with `npm_recovery_sha` set to the reviewed distributor commit. After re-verifying the original signed release, the publisher App creates the protected tooling tag `${TAG}-npm-recovery.g${NPM_RECOVERY_SHA}`. Dispatch the retry on that tag with `release_tag="$TAG"` and `tested_run_id="$ORIGINAL_RUN"`. The native-test attestation stays bound to the original release commit. npm records the recovery workflow in its publication provenance.

## Promote or roll back

Promotion and rollback run from `main` and require approval in `desktop-stable`. The approved workflow removes the target's GitHub pre-release flag and marks it as latest. Both operations use the original published npm tarball, check its GitHub native-test attestation against the public tag commit, and verify the embedded manifest against the immutable release. This also works after the GitHub Actions candidate artifact expires.

The private Desktop workflow `qualify-release.yml` uses the stored measurements for each published installer. Configure the release GitHub App bot's numeric user ID as the distributor repository variable `STORIFLY_RELEASE_BOT_ID`. The App sends the qualification to `record-performance.yml`, which checks each installer digest, the hardware timings and the compression decision before attesting the public manifest. Stable promotion and rollback require this attestation for their destination version. A repeat uses the existing evidence for that manifest.

Pass the current stable tag in `previous`. For the first promotion, use `none`. The job recognizes the initial npm reservation by its `bootstrap` tag and the SHA-512 integrity of the published tarball. Owner approval in `desktop-stable` is required to point `latest` at an installable version. The job updates npm and GitHub, reads both back, and tolerates one already pointing to the destination after an interruption. A third version on either channel stops the operation. Inspect concurrent promotions before choosing a new expected value.

```sh
gh workflow run npm-release.yml --repo Storifly/storifly-releases --ref main \
  -f operation=promote -f release_tag="$TAG" -f previous="$CURRENT_STABLE"
gh workflow run npm-release.yml --repo Storifly/storifly-releases --ref main \
  -f operation=rollback -f release_tag="$PREVIOUS_GOOD" -f previous="$FAULTY_STABLE"
npm view @storifly/desktop dist-tags --json
gh release view --repo Storifly/storifly-releases --json tagName,isImmutable
```

When the first release needs correction, publish a notice in its release notes, pause promotion and replace it with a verified corrective version. Users on a pinned release keep their chosen version until they install another. The workflow never rewrites published binaries.

## Local checks

```sh
npm ci --ignore-scripts
npm test
actionlint .github/workflows/*.yml
```

The test suite packs a fixture, inspects `npm pack --dry-run`, installs the tarball offline into an empty prefix and exercises failure, retry and concurrent-download paths.
