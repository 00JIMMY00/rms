import { defineConfig } from "vite";

export default defineConfig({
  base: "/assets/rms/retail-pos/",
  publicDir: "licenses",
  build: {
    outDir: "../rms/public/retail-pos",
    emptyOutDir: true,
    manifest: "manifest.json",
    rollupOptions: { input: "src/main.tsx" },
  },
});
