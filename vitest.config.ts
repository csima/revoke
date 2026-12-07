import { defineConfig } from "vitest/config";

// Unit tests cover the pure logic in src/lib. Browser behaviour is covered by
// the Playwright suites under e2e/.
export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
