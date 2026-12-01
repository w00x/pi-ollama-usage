import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // No real network access is ever needed: the HTTP client is injected in every test.
    pool: "forks",
  },
});
