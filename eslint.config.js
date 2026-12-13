// ESLint "flat config": recommended JS rules + TypeScript rules.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "frontend/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
