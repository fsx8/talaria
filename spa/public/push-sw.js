/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Push + notification-click handlers for Talaria's service worker.
 *
 * This file is importScripts'd by the workbox-generated sw.js (see
 * vite.config.ts → workbox.importScripts), keeping push concerns apart from
 * the precache manifest. Payload contract (sidecar POST /push/subscribe
 * store + SSE fan-out):
 *   count-only:  { unread: number, ts: string, test?: boolean }
 *   rich (opt-in, WP 4.3): + { sender, subject, messageRef, url }
 *
 * The display decision below mirrors spa/src/composables/pushCopy.ts
 * (renderPushDisplay) — KEEP IN SYNC; this classic script cannot import
 * ES modules, and the mock harness executes THIS file's logic against
 * synthesized payloads.
 */

/** The WP 4.3 display decision (mirror of pushCopy.renderPushDisplay). */
function renderDisplay(payload) {
  const unread =
    typeof payload.unread === "number" && Number.isFinite(payload.unread) ? payload.unread : null;
  const sender = typeof payload.sender === "string" ? payload.sender : "";
  const subject = typeof payload.subject === "string" ? payload.subject : "";
  const url = typeof payload.url === "string" && payload.url.startsWith("/f/") ? payload.url : null;
  const title = unread !== null && unread > 0 ? `Talaria — ${unread} unread` : "Talaria";
  let body;
  if (sender && subject) {
    body = `${sender} — ${subject}`; // the opt-in rich body
  } else if (unread !== null && unread > 0) {
    body = payload.test
      ? `${unread} unread in the register — test notification`
      : "New mail arrived in the register";
  } else {
    body = payload.test
      ? "Test notification — the register is current"
      : "The register was updated";
  }
  return { title, body, url, unread };
}

// Exposed for the harnesses (they execute this file with a self shim and
// drive the copy branches against synthesized payloads). Harmless in the
// deployed worker.
self.__talariaPushDisplay = renderDisplay;

self.addEventListener("push", (event) => {
  let payload = { unread: null, ts: "", test: false };
  try {
    payload = event.data ? event.data.json() : payload;
  } catch {
    /* a malformed payload still deserves a visible notification */
  }
  const display = renderDisplay(payload);
  event.waitUntil(
    self.registration.showNotification(display.title, {
      body: display.body,
      tag: "talaria-mail",
      renotify: true,
      data: {
        unread: payload.unread,
        ts: payload.ts,
        test: !!payload.test,
        url: display.url, // WP 4.3: the /f/<token>/<id> deep link when present
      },
      // Icon paths are served from the app root (same directory as sw.js).
      icon: "pwa-192.png",
      badge: "pwa-192.png",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  const unread =
    typeof event.notification.data?.unread === "number" ? event.notification.data.unread : null;
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const target = typeof url === "string" ? url : "/";
      let focused = null;
      for (const client of clientList) {
        if ("focus" in client) {
          focused = await client.focus();
          break;
        }
      }
      if (focused) {
        // WP 4.3: focus() alone changes nothing — navigate the existing
        // window to the deep link, or hand it to the app when the URL
        // cannot be navigated (the SPA resolves the token; a stale one
        // degrades to All mail per the WP 2.1 contract).
        try {
          await focused.navigate(target);
        } catch {
          focused.postMessage({ type: "talaria-navigate", url: target });
        }
      } else {
        focused = await self.clients.openWindow(target);
      }
      // Badge-on-click nicety (WP 2.22's mirror, guarded — phones first).
      try {
        if (unread !== null && unread > 0 && self.navigator?.setAppBadge) {
          self.navigator.setAppBadge(unread);
        } else if (self.navigator?.clearAppBadge) {
          self.navigator.clearAppBadge();
        }
      } catch {
        /* badge APIs are absent in most desktop contexts — cosmetic only */
      }
      return focused;
    })(),
  );
});
