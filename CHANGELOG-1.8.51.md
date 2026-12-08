# Safe Volume Booster 1.8.51

- Remove unsupported Firefox manifest permission `tabCapture` (Chrome-specific API). Existing optional API feature detection and manual getDisplayMedia share code retained. Removed misleading instruction to check permissions when API is absent. No new permissions or storage changes.
- The manual share path depends on browser audio-track support; not verified on native Firefox. Three existing Node test files and JS syntax checks passed, including a manifest regression assertion.
