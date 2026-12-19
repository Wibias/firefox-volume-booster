# Safe Volume Booster

From version 1.9.2, download the unsigned XPI directly from [GitHub prereleases](https://github.com/Wibias/firefox-volume-booster/releases). To test it temporarily, choose **Load Temporary Add-on** in `about:debugging#/runtime/this-firefox` and select the downloaded XPI. Permanent installation in standard Firefox still requires a Mozilla signature.
A Firefox extension for per-domain and global media-volume control, including Web Audio amplification for supported players.

[Deutsch](README.de.md) | [Privacy](PRIVACY.md) | [Security](SECURITY.md) | [Changelog](CHANGELOG.md)

## Features

- Per-domain or global volume settings, up to 500%.
- At 100%, the player keeps its original level. A 50% player at 150% boost gives a 75% signal before limiting. Setting the booster to zero preserves the player's slider.
- Temporary tab volume stays separate from saved domain and global levels. Changes follow the scope selected when you move the slider, even if you immediately switch scopes or close the popup.
- Optional audio limiter.
- Media-player integration for supported MSE/DASH and other HTML media.
- An optional Firefox display-sharing path for cases where ordinary amplification is unavailable.
- Local diagnostics for troubleshooting audio routing.

High amplification can cause clipping, uncomfortable listening levels or damage to hearing and equipment. Start at a low volume. Compatibility with every player or protected media source is not guaranteed. Firefox determines the capture source; choose the intended source explicitly and stop sharing when finished.

## Installation and development

Requires Firefox Desktop 142 or later. Android is not supported. Private-window execution is disabled in this release candidate. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json`. A permanent installation in standard Firefox requires signing.

The existing extension ID is retained: `safe-volume-booster@magenta-compatible.local`. Existing open pages may need a manual reload after an update.

## Permissions and privacy

Website and frame access lets the extension find and process media on arbitrary supported sites. Storage retains volume preferences; tab and navigation APIs support per-site routing and capture. Display sharing requires the user to select a source in Firefox. See [PRIVACY.md](PRIVACY.md) for retention, diagnostics and the remaining verification.

## Testing

Requires Node.js 22+. Run all regression scripts individually:

```powershell
Get-ChildItem scripts -Filter 'test-*.mjs' | ForEach-Object { node $_.FullName; if ($LASTEXITCODE -ne 0) { throw "Test failed: $_" } }
```

## Reproducible unsigned build

Requires Python 3.9+ (standard library only):

```sh
python scripts/build_xpi.py
```

The versioned XPI and SHA-256 checksum are written to `dist/`. The builder reads the version from the manifest, refuses overwrites and uses the explicit `build-files.json` allowlist. Identical source bytes produce identical unsigned packages. Signing is a separate step. Versioned packages are generated from source; obsolete tracked XPIs are removed from the current tree.

With `geckodriver` on PATH, run the optional signal check in a disposable Firefox profile. Append `--binary` followed by the browser executable path to select Waterfox.

```sh
python scripts/test_firefox_smoke.py dist/firefox-volume-booster-1.9.3.xpi --audio
```

The test uses a loopback page with a muted output sink. It measures four player levels before installation, then at 100% and 150% boost.

## Release status and licensing

Version 1.9.3 is a release candidate. See the [CI runs](https://github.com/Wibias/firefox-volume-booster/actions) for native regression and package verification. Live Firefox testing, signing and final privacy/provenance review remain outstanding. The project's original code is licensed under [MIT](LICENSE). Separately licensed third-party material retains its applicable license. Public source availability is not approval of a packaged release.
