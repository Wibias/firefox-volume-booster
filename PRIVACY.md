# Privacy information

**Status:** Source-based draft for public-release review. Applies to the code under review, not to the existing XPI. Do not treat this document as an approved AMO data declaration.

## Data handled

- Domain names and volume/limiter preferences are processed to apply global and per-domain volume settings. Preferences are stored in Firefox extension local storage.
- The extension runs media-related scripts on websites and frames so it can process supported audio elements locally.
- The optional display-sharing feature asks Firefox for a capture source after an explicit Start action. The chosen source may contain screen/video as well as audio. Audio is processed using Web Audio and the captured stream is shown in a local preview.
- The capture target's tab ID, hostname and active flag are held in Firefox session storage for the current browser session. The former persistent title and URL record is removed on update or browser startup. The target record is cleared when the bound target or sharing window closes. Firefox's capture picker determines the actual media source; the extension cannot independently guarantee that the selected source is the intended target tab.
- Debug snapshots and console logs may include page or media URLs, player state and configuration details. Do not publish unredacted diagnostics.

## Control and retention

Adjust or reset domain volume settings in the popup. Stop an active share using the capture controls or Firefox's sharing controls. The capture track must be released on stop or setup failure. Firefox can revoke website access; existing documents may require a reload after an extension update. Debug logging can be turned off.

## Private browsing

The release candidate explicitly declares `incognito: not_allowed` in its manifest. Private-window execution is disabled because isolation of shared extension storage has not been verified. This is a release scope limitation, not a claim that the extension supports private browsing safely.

## Supported Firefox versions

Firefox Desktop 142 or later. Android compatibility is not declared or tested.

## Manifest data declaration

The manifest declares no data collection/transmission (`required: ["none"]`). This is based on the source review of local processing of volume settings and media; it does not mean the extension never accesses local personal information. A packaged network-traffic test is still required.

## Release verification still required

Verify the packaged code and live traffic, capture cleanup, target-state retention, private-window handling and the manifest data declaration. Test compatibility with other media extensions. No developer analytics or media upload service has been identified in the reviewed paths, but that is not a completed full-code or network audit.
