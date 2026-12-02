import { defineConfig } from "vitest/config";
import path from "path";

// Pin the test process (and its worker pool) to UTC so local runs always
// mirror CI/production timezone behavior. Without this, date
// arithmetic bugs that mix UTC date construction with local-timezone
// formatting pass silently on a developer machine in a negative-offset zone
// and only surface in CI. Set before Vitest forks workers so every worker
// inherits it via process.env.
process.env.TZ = "UTC";

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    coverage: {
      reporter: ["text", "lcov"],
      include: ["src/lib/**"],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
