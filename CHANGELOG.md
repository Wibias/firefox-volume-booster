# Changelog

## 1.9.3 (release candidate)

- Apply the player volume once. Keep independent audio contexts separate, avoid boosting prewired mixers twice and preserve the player slider when starting at 0%.
- Preserve rapid volume-reset protection in embedded players and keep zero silent when Firefox suspends Web Audio. Restore only mutes applied by the extension.
- Apply the latest volume as soon as Firefox lets the audio context run, even if the player sends no further events.
- Save volume changes in the background with the scope selected at input time. Rapid slider edits survive closing the popup and changing scopes. Edits from multiple windows are serialized.
- Refresh only affected sites after a domain edit and read temporary tab levels in one batch for shared changes.
- Start Tab-Share with the target tab's temporary level and ignore stale or unrelated capture targets.

## 1.9.2 (release candidate)

- Fix the toolbar popup collapsing into a narrow column in Firefox and Waterfox.

## 1.9.1 (release candidate)

- Publish the unsigned XPI and its SHA-256 checksum as direct GitHub Release downloads alongside the existing ZIP.

## 1.9.0 (release candidate)

- Redesign the dark popup around the saved level, audio status and global pause.

- Add observed boost-path status, temporary tab volume, editable quick presets, a domain settings list and per-domain opt-out.
- Add a global pause (with a configurable Firefox keyboard command) that preserves saved levels.

## 1.8.54 (release candidate)

- Refresh the Safe Volume Booster icon with a blue speaker and amber sound wave.
- Skip media scans on untouched pages at 100% with the limiter off. Keep the early hook and preserve the reset path after boosting.
- Consolidate icon assets and historical per-version changelogs.

Unsigned preview; not a new signed release.

## 1.8.53 (release candidate)

- Require Firefox Desktop 142 or newer; Android support is not declared.
- Review the data-transmission declaration and document its scope.

Full feature and network validation and signing remain outstanding.

## 1.8.52 (release candidate)

- Reuse one settings snapshot and normalized domain store for all tabs during a settings broadcast.
- Require an explicit display-sharing start and prevent concurrent capture prompts.
- Release captured tracks after setup failures or loss of the intended target.
- Keep capture target metadata in session storage; remove legacy persistent URLs and titles.
- Validate capture command senders and serialize target state transitions.
- Prevent silent retargeting and stop sharing after a target tab closes or changes domain.
- Limit sharing state exposed to content scripts to the affected tab.
- Stop automatically reloading streaming tabs on extension updates.
- Disable private-window execution pending verified storage isolation.
- Add reproducible unsigned builds, regression CI, English documentation and draft privacy/security information.

Native CI and reproducible unsigned builds are required for this candidate. Live Firefox validation and signing remain outstanding.

## 1.8.51

- Remove unsupported Firefox manifest permission `tabCapture` (Chrome-specific API). Existing optional API feature detection and manual getDisplayMedia share code retained. Removed misleading instruction to check permissions when API is absent. No new permissions or storage changes.
- The manual share path depends on browser audio-track support; not verified on native Firefox. Three existing Node test files and JS syntax checks passed, including a manifest regression assertion.

## 1.8.50

Focused regression fix based on the TikTok playback report. No new permissions or extension ID changes.

- Serialize and coalesce apply passes across page events, configuration and SPA scans.
- Delay proactive and fallback media-source claims until media is playing, unmuted, has current data, and its AudioContext is running.
- Do not await potentially indefinitely pending AudioContext.resume() in the apply queue. Reuse pending contexts and resume operations.
- Track hook and fallback ownership by media element. Preserve connected fallback graphs when a separate destination-hook route becomes active or an SPA detaches/reinserts media. Release only unclaimed contexts on detachment; drop detached graphs from the strong active registry.
- Retry on playback/data/unmute events. Cancel playback wait timer once complete. Do not select MES fallback while DRM capture is awaiting context resume.

Validation: three Node test scripts passed, including four new mock browser/audio routing scenarios. The new suite fails on 1.8.49 at its first regression assertion (muted preload creates a context). Native Firefox, actual TikTok playback and long-term memory use remain unverified. Existing source association / native audio resource behavior cannot be fully simulated by mocks. This change intentionally prioritizes preserving existing routes over aggressively closing their contexts.

Install as an update to the existing signed extension after signing the XPI; reload existing TikTok tabs (or close and reopen) to clear old page-world wrappers.
