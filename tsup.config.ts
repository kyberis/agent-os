import { defineConfig } from "tsup";

/**
 * Dual ESM/CJS so the same tag can be consumed by Next 14 (trefolio) and
 * Next 16 (Clara, Will) without either app having to transpile the package.
 * Node 22 is the floor across every consuming repo.
 */
export default defineConfig({
  entry: {
    "runtime/index": "src/runtime/index.ts",
    "channels/index": "src/channels/index.ts",
    "safety/index": "src/safety/index.ts",
  },
  format: ["esm", "cjs"],
  target: "node22",
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
});
