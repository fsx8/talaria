import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

// Same-origin deploy: the sidecar (sidecar/) serves the built
// SPA from ../sidecar/public and answers /api/* + /events itself. In dev we proxy
// those to a reachable sidecar (default http://thunderbird:8942, reachable
// from the compose_default network; override with TALARIA_ORIGIN).
const sidecarOrigin = process.env.TALARIA_ORIGIN ?? "http://thunderbird:8942";
const pkgVersion: string = (
  JSON.parse(
    readFileSync(new URL("./package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

/**
 * WP 4.5 harness fixture: preview-only middleware answering the offline
 * body cache's GET route with deterministic demo data (and the same
 * Cache-Control the real sidecar route sets). Gated on an env var —
 * production builds and deployments never set it; the real route lives
 * in the sidecar. The offline-body harness builds the SPA in mock mode,
 * previews it with this fixture, and replays a record offline through
 * the REAL workbox runtime cache.
 */
function messageFixturePlugin(): Plugin {
  return {
    name: "talaria-message-fixture",
    configurePreviewServer(server) {
      server.middlewares.use("/api/message", (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const id = url.searchParams.get("id") ?? "fixture";
        const folder = url.searchParams.get("folder") ?? "imap://fixture/INBOX";
        const payload = {
          ok: true,
          data: {
            id,
            folderPath: folder,
            subject: "Offline replay record",
            author: "Fixture Author <fixture@mail.example>",
            recipients: "",
            ccList: "",
            date: new Date().toISOString(),
            tags: [],
            body:
              "<p><strong>Offline replay record.</strong> Served from the message body cache.</p>",
            bodyIsHtml: true,
            attachments: [],
            bodyTruncated: false,
          },
        };
        res.setHeader("content-type", "application/json");
        res.setHeader("cache-control", "public, max-age=1209600");
        res.end(JSON.stringify(payload));
      });
    },
  };
}

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    ...(process.env.TALARIA_MESSAGE_FIXTURE === "1" ? [messageFixturePlugin()] : []),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Talaria",
        short_name: "Talaria",
        description:
          "Register view of your Thunderbird mail — read, search and organize from desk or phone.",
        lang: "en",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#f2f6fa",
        theme_color: "#f2f6fa",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "pwa-512-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Precache the app shell; never intercept the API or the SSE
        // stream — with ONE deliberate exception (WP 4.5): the offline
        // body cache's GET route below, opt-in via the settings flag.
        globPatterns: ["**/*.{js,css,html,svg,woff2}"],
        navigateFallback: "index.html",
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/events$/,
          /^\/health$/,
          /^\/push\//,
        ],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // Push + notification-click handlers live outside the generated
        // manifest (public/push-sw.js) so the workbox config stays plain.
        importScripts: ["/push-sw.js"],
        runtimeCaching: [
          {
            // WP 4.5: opened records replay offline. CacheFirst — a body
            // does not change once received; stale-after-move/delete is
            // handled by explicit client-side evictions (body-cache.ts).
            // (purgeOnQuotaError is not in workbox-build 7.4's option
            // schema — the 100-entry LRU keeps the cache bounded.)
            urlPattern: /\/api\/message\?/,
            handler: "CacheFirst",
            options: {
              cacheName: "talaria-message-bodies",
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: sidecarOrigin, changeOrigin: true },
      "/health": { target: sidecarOrigin, changeOrigin: true },
      "/events": { target: sidecarOrigin, changeOrigin: true, timeout: 0 },
    },
  },
  build: {
    // Deployed in place: the sidecar bind-mounts sidecar/public
    // read-only and serves it immediately — no container restart needed.
    outDir: "../sidecar/public",
    emptyOutDir: true,
    target: "es2025",
    sourcemap: false,
  },
});
