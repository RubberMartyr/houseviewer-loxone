import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  root: resolve(import.meta.dirname, "."),
  plugins: [react()],
  server: {
    host: process.env.VITE_HOST ?? "127.0.0.1",
    port: Number(process.env.SETUP_PORT ?? 5173),
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:5180" },
      "/bridge": {
        target: "http://127.0.0.1:5181",
        rewrite: (path) => path.replace(/^\/bridge/u, ""),
      },
    },
  },
  build: { outDir: resolve(import.meta.dirname, "../../dist/setup"), emptyOutDir: true },
});
