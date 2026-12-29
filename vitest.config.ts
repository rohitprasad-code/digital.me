import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

// Mirrors the "@/*" path alias from tsconfig.json so tests can import modules
// that use it (e.g. "@/utils/workspace").
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  // Worktrees under .claude/ and the build output in .next/ hold their own copies of the tests.
  test: { exclude: [...configDefaults.exclude, ".claude/**", ".next/**"] },
});
