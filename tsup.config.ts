import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "http/index": "src/http/index.ts",
    "info/index": "src/info/index.ts",
    env: "src/env.ts",
    "testing/client": "src/testing/client.ts",
    "testing/conformance": "src/testing/conformance.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
  target: "node22",
  outDir: "dist",
});