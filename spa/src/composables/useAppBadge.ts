/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { watch } from "vue";
import { useAccountsStore } from "../stores/accounts";
import { useSettingsStore } from "../stores/settings";

/**
 * WP 2.22: the PWA unread badge. Mirrors the folio (accounts.registerUnread,
 * the same source the TopBar reads) onto the installed app's icon via
 * `navigator.setAppBadge` — feature-detected, cosmetic, opt-out. Browsers
 * without the API (and the mock harness's headless runs) simply do nothing.
 */

interface BadgeNavigator {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export function useAppBadge(): void {
  const badgeNav = navigator as Navigator & BadgeNavigator;
  if (!("setAppBadge" in navigator)) return;

  const settings = useSettingsStore();
  const accounts = useAccountsStore();

  function syncBadge() {
    const unread = accounts.registerUnread;
    try {
      if (settings.showAppBadge && unread > 0) {
        void badgeNav.setAppBadge?.(unread);
      } else {
        void badgeNav.clearAppBadge?.();
      }
    } catch {
      /* cosmetic only — Safari throws on some states */
    }
  }

  watch(() => [accounts.registerUnread, settings.showAppBadge], syncBadge);
  // Chrome clears the badge when the app is engaged; re-assert on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncBadge();
  });
}
