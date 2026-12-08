import { defineConfig } from "vite";

// Static-host friendly: relative asset URLs work on Vercel, Netlify, GitHub
// Pages and plain subdirectory hosting without a rewrite rule.
export default defineConfig({
  base: "./",
  build: {
    target: "es2020",
    minify: "oxc",
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three")) return "three";
          if (id.includes("node_modules/cannon-es")) return "cannon-es";
          return undefined;
        },
      },
    },
  },
});
