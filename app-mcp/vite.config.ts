/* eslint-disable import/no-extraneous-dependencies */
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: {
    port: 5174,
    strictPort: true,
  },
  esbuild: {
    supported: {
      "top-level-await": true,
    },
  },
});
