/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Provider-glyph detection: an address domain → a bundled provider glyph.
 * The app makes ZERO external requests, so these are drawn SVGs
 * (IconGlyph's `provider-*` names), never fetched favicons. A custom
 * domain answers null — the caller falls back to the letter-on-chip
 * avatar; an address-less account (Local Folders) maps to "local",
 * the folder glyph.
 */

import type { IconName } from "../components/IconGlyph.vue";

export type ProviderId =
  | "gmail"
  | "outlook"
  | "yahoo"
  | "apple"
  | "proton"
  | "gmx"
  | "webde"
  | "fastmail"
  | "zoho"
  | "local";

/** Providers the icon picker offers (the folder glyph is auto-only —
 *  no one types "local folders" as an override). */
export const PICKABLE_PROVIDERS: ReadonlyArray<Exclude<ProviderId, "local">> = [
  "gmail",
  "outlook",
  "yahoo",
  "apple",
  "proton",
  "gmx",
  "webde",
  "fastmail",
  "zoho",
];

/** Human names for the picker buttons (aria-label + title). */
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  gmail: "Gmail",
  outlook: "Outlook / Microsoft",
  yahoo: "Yahoo",
  apple: "iCloud / Apple",
  proton: "Proton",
  gmx: "GMX",
  webde: "Web.de",
  fastmail: "Fastmail",
  zoho: "Zoho",
  local: "Local folders",
};

/** The drawn glyph per provider (IconGlyph's 24×24/1.6-stroke set —
 *  bundled SVG, never a fetched favicon). */
export const PROVIDER_GLYPH: Record<ProviderId, IconName> = {
  gmail: "provider-gmail",
  outlook: "provider-outlook",
  yahoo: "provider-yahoo",
  apple: "provider-apple",
  proton: "provider-proton",
  gmx: "provider-gmx",
  webde: "provider-webde",
  fastmail: "provider-fastmail",
  zoho: "provider-zoho",
  local: "provider-local",
};

/** Domain → provider, first match wins. Common regional variants of the
 *  big providers are included; anything else is a custom domain → null. */
const RULES: ReadonlyArray<readonly [ProviderId, RegExp]> = [
  ["gmail", /@(gmail|googlemail)\.com$/],
  ["yahoo", /@(yahoo|ymail)\.com$/],
  ["outlook", /@(outlook|hotmail|live)\.[a-z]{2,3}(\.[a-z]{2})?$|@msn\.com$/],
  ["apple", /@(icloud|me|mac)\.com$/],
  ["proton", /@(protonmail\.(com|ch)|proton\.me|pm\.me)$/],
  ["gmx", /@gmx\.(de|net)$/],
  ["webde", /@web\.de$/],
  ["fastmail", /@fastmail\.(com|dev)$/],
  ["zoho", /@zoho\.(com|eu|in)$/],
];

/** The provider behind an address, or null for custom domains. An
 *  address-less value never matches a provider (callers decide between
 *  the folder glyph and the letter chip). */
export function detectProvider(email?: string | null): ProviderId | null {
  if (!email) return null;
  const address = email.trim().toLowerCase();
  if (!address.includes("@")) return null;
  for (const [provider, rule] of RULES) {
    if (rule.test(address)) return provider;
  }
  return null;
}
