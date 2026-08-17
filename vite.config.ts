import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Served from GitHub Pages under the repo name; the dev server stays at "/".
const base = process.env.GITHUB_ACTIONS ? "/panorama-viewer/" : "/";

export default defineConfig({
  base,
  build: { target: "es2022" },
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Panorama",
        short_name: "Panorama",
        description: "View your iPhone panoramas edge to edge — swipe or turn your phone.",
        start_url: base,
        scope: base,
        display: "standalone",
        orientation: "any",
        background_color: "#1a1513",
        theme_color: "#1a1513",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // Fonts are the bulk of the payload; the default 2 MB cap is fine but be explicit.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
    }),
  ],
});
