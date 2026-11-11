import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Two entries: the side panel page and the MV3 service worker (fixed name, referenced by manifest.json).
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    target: "es2022",
    modulePreload: false,
    rollupOptions: {
      input: { sidepanel: "sidepanel.html", background: "src/background.ts" },
      output: {
        entryFileNames: (c) => (c.name === "background" ? "background.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
