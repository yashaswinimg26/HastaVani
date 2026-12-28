import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: { main: "index.html" } } }, // the two build-*.html developer tools are served by `npm run dev` only, not shipped
  preview: { port: 4173, proxy: { "/api": "http://localhost:8000" } },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
});
