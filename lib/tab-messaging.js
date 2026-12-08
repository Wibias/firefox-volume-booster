"use strict";

/**
 * Deliver a message to every frame in a tab that has a content script.
 * Twitch/YouTube players often live in child frames (e.g. w.twitch.tv).
 */
async function broadcastTabMessage(tabId, message) {
  if (!tabId) return 0;

  let delivered = 0;

  try {
    const frames = await browser.webNavigation.getAllFrames({ tabId });
    for (const frame of frames) {
      try {
        await browser.tabs.sendMessage(tabId, message, { frameId: frame.frameId });
        delivered += 1;
      } catch {
        // Frame may not host our content script.
      }
    }
    return delivered;
  } catch {
    try {
      await browser.tabs.sendMessage(tabId, message);
      return 1;
    } catch {
      return 0;
    }
  }
}

