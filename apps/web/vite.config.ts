import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = `http://127.0.0.1:${process.env["MDL_PORT"] ?? 8100}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5180, host: "127.0.0.1", proxy: { "/api": { target }, "/img": { target } } },
  build: { outDir: "dist", chunkSizeWarningLimit: 900 },
});
