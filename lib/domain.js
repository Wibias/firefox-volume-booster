"use strict";

/**
 * Canonical domain key for volume storage (hostname without www.).
 */
function isDrmMediaHost(hostname) {
  const host = normalizeDomain(hostname);
  if (!host) return false;
  return /(^|\.)(netflix\.com|disneyplus\.com|primevideo\.com|amazon\.com|hulu\.com|max\.com|hbomax\.com|paramountplus\.com|peacocktv\.com|apple\.com)$/i.test(host);
}

function normalizeDomain(hostname) {
  if (!hostname || typeof hostname !== "string") return null;

  let host = hostname.trim().toLowerCase();
  if (!host) return null;

  if (host.startsWith("www.")) {
    host = host.slice(4);
  }

  return host || null;
}

function normalizeDomainEntry(entry, maxVolume, fallbackVolume = 100) {
  if (entry == null) return null;
  if (typeof entry === "number") {
    return { volume: clampDomainVolume(entry, maxVolume, fallbackVolume), useGlobal: false };
  }
  if (typeof entry !== "object") return null;

  return {
    volume: clampDomainVolume(entry.volume ?? fallbackVolume, maxVolume, fallbackVolume),
    useGlobal: Boolean(entry.useGlobal)
  };
}

function clampDomainVolume(volume, maxVolume, fallbackVolume = 100) {
  const parsed = Number.parseInt(String(volume), 10);
  if (Number.isNaN(parsed)) return fallbackVolume;
  return Math.min(Math.max(parsed, 0), maxVolume);
}

function mergeDomainEntry(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  if (existing.useGlobal && !incoming.useGlobal) return incoming;
  if (!existing.useGlobal && incoming.useGlobal) return existing;

  return existing.volume >= incoming.volume ? existing : incoming;
}

function canonicalizeDomainStore(rawDomains, maxVolume, fallbackVolume = 100) {
  const domains = {};

  for (const [host, entry] of Object.entries(rawDomains ?? {})) {
    const canonical = normalizeDomain(host);
    const normalized = normalizeDomainEntry(entry, maxVolume, fallbackVolume);
    if (!canonical || !normalized) continue;
    domains[canonical] = mergeDomainEntry(domains[canonical], normalized);
  }

  return domains;
}

if (typeof globalThis !== "undefined") {
  globalThis.isDrmMediaHost = isDrmMediaHost;
  globalThis.normalizeDomain = normalizeDomain;
  globalThis.normalizeDomainEntry = normalizeDomainEntry;
  globalThis.clampDomainVolume = clampDomainVolume;
  globalThis.canonicalizeDomainStore = canonicalizeDomainStore;
}
