# Safe Volume Booster 1.8.50

Focused regression fix based on the TikTok playback report. No new permissions or extension ID changes.

- Serialize and coalesce apply passes across page events, configuration and SPA scans.
- Delay proactive and fallback media-source claims until media is playing, unmuted, has current data, and its AudioContext is running.
- Do not await potentially indefinitely pending AudioContext.resume() in the apply queue. Reuse pending contexts and resume operations.
- Track hook and fallback ownership by media element. Preserve connected fallback graphs when a separate destination-hook route becomes active or an SPA detaches/reinserts media. Release only unclaimed contexts on detachment; drop detached graphs from the strong active registry.
- Retry on playback/data/unmute events. Cancel playback wait timer once complete. Do not select MES fallback while DRM capture is awaiting context resume.

Validation: three Node test scripts passed, including four new mock browser/audio routing scenarios. The new suite fails on 1.8.49 at its first regression assertion (muted preload creates a context). Native Firefox, actual TikTok playback and long-term memory use remain unverified. Existing source association / native audio resource behavior cannot be fully simulated by mocks. This change intentionally prioritizes preserving existing routes over aggressively closing their contexts.

Install as an update to the existing signed extension after signing the XPI; reload existing TikTok tabs (or close and reopen) to clear old page-world wrappers.
