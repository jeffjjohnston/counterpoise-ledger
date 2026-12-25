import eslintReact from "@eslint-react/eslint-plugin";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import globals from "globals";
import tseslint from "typescript-eslint";

const sourceFiles = ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"];

const reactRules = {
  ...reactHooks.configs.recommended.rules,
  "jsx-a11y-x/alt-text": ["warn", { elements: ["img"] }],
  "jsx-a11y-x/aria-props": "warn",
  "jsx-a11y-x/aria-proptypes": "warn",
  "jsx-a11y-x/aria-unsupported-elements": "warn",
  "jsx-a11y-x/role-has-required-aria-props": "warn",
  "jsx-a11y-x/role-supports-aria-props": "warn",
};

// Changes to the recommended preset of @eslint-react.
const eslintReactRules = {
  // eslint-plugin-react-hooks, the plugin of the React team, has these rules.
  // One of the two plugins must report them, not both.
  "@eslint-react/error-boundaries": "off",
  "@eslint-react/exhaustive-deps": "off",
  "@eslint-react/purity": "off",
  "@eslint-react/rules-of-hooks": "off",
  "@eslint-react/set-state-in-effect": "off",
  "@eslint-react/set-state-in-render": "off",
  "@eslint-react/static-components": "off",
  "@eslint-react/unsupported-syntax": "off",
  "@eslint-react/use-memo": "off",
  // React 19 still supports useContext, Context.Provider and forwardRef.
  "@eslint-react/no-context-provider": "off",
  "@eslint-react/no-forward-ref": "off",
  "@eslint-react/no-use-context": "off",
  // Each report in this code was a false alarm: a cleanup function with a
  // name, a socket that close() ends, unobserve() on the one element that an
  // observer has, and a short timer that does no harm after an unmount.
  "@eslint-react/web-api-no-leaked-event-listener": "off",
  "@eslint-react/web-api-no-leaked-intersection-observer": "off",
  "@eslint-react/web-api-no-leaked-timeout": "off",
  // Most lists that use an index have a fixed order, or rows with no id.
  "@eslint-react/no-array-index-key": "off",
  // Names are a matter of style. A setter that a hook wraps has another name
  // on purpose, such as setRawInvestmentPrice.
  "@eslint-react/naming-convention-id-name": "off",
  "@eslint-react/naming-convention-ref-name": "off",
  "@eslint-react/use-state": [
    "warn",
    { enforceLazyInitialization: false, enforceSetterName: false },
  ],
  // Not in the preset. It replaces react/display-name.
  "@eslint-react/no-missing-component-display-name": "warn",
};

const config = [
  // An agent worktree holds a full copy of the source. "eslint ." lints each
  // copy, and with several worktrees it runs out of memory.
  {
    ignores: [
      "node_modules", "coverage", ".claude/worktrees", "lib/wasm/generated",
      // Build output at any depth, as in .gitignore, such as the local Worker
      // bundle in rust-api/worker/build/.
      "**/build", "**/dist",
      // Local generated output (gitignored), such as analysis bundles.
      "output",
    ],
  },
  { files: sourceFiles, ...eslintReact.configs["recommended-typescript"] },
  { files: sourceFiles, rules: eslintReactRules },
  {
    // A mock of a hook keeps the name of the hook.
    files: ["tests/**"],
    rules: { "@eslint-react/no-unnecessary-use-prefix": "off" },
  },
  {
    files: sourceFiles,
    plugins: { "react-hooks": reactHooks, "jsx-a11y-x": jsxA11y },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: reactRules,
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // A name that starts with "_" is unused on purpose, for example the
      // rest parameter that gives a vi.fn() mock its call type.
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-unused-expressions": "warn",
    },
  },
  { rules: { "react-hooks/set-state-in-effect": "off" } },
  {
    files: ["**/*.ts", "**/*.tsx"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      // JSX attributes are exempt: `onClick={async () => ...}` is idiomatic
      // React here, and wrapping 61 handlers in `() => { void f() }` would
      // change no behavior.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "alert",
          message: "Use useToast() from @/components/ui/ToastProvider instead.",
        },
      ],
      // All router use goes through one module, so that a change of router
      // changes one file.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "react-router", message: "Import from @/lib/navigation instead." },
          ],
        },
      ],
    },
  },
  {
    // The shim, the route table, the layout routes and the tests of the shim
    // and of the route table use the router itself.
    files: [
      "lib/navigation.tsx", "client/**", "app/layout.tsx", "app/b/[[]bookId]/layout.tsx",
      "tests/lib/navigation.test.tsx", "tests/client/**",
    ],
    rules: { "no-restricted-imports": "off" },
  },
];

export default config;
