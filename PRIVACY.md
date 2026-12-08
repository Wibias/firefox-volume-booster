# Privacy information

**Status:** Source-based draft for public-release review. Applies to the code under review, not to the existing XPI. Do not treat this document as an approved AMO data declaration.

## Data handled

- Domain names and volume/limiter preferences are processed to apply global and per-domain volume settings. Preferences are stored in Firefox extension local storage.
- The extension runs media-related scripts on websites and frames so it can process supported audio elements locally.
- The optional display-sharing feature asks Firefox for a capture source after an explicit Start action. The chosen source may contain screen/video as well as audio. Audio is processed using Web Audio and the captured stream is shown in a local preview.
- The capture target's tab ID, title and URL are stored locally to configure the capture page. These may contain sensitive browsing information.
- Debug snapshots and console logs may include page or media URLs, player state and configuration details. Do not publish unredacted diagnostics.

## Control and retention

Adjust or reset domain volume settings in the popup. Stop an active share using the capture controls or Firefox's sharing controls. The capture track must be released on stop or setup failure. Firefox can revoke website access; existing documents may require a reload after an extension update. Debug logging can be turned off.

## Release verification still required

Verify the packaged code and live traffic, capture cleanup, target-state retention, private-window handling and the manifest data declaration. Test compatibility with other media extensions. No developer analytics or media upload service has been identified in the reviewed paths, but that is not a completed full-code or network audit.
