import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// Svelte 5.60+ runes-mode deprecations staged for separate template cleanup.
const DEPRECATED_RUNES_WARNINGS = new Set([
  'class_directive_deprecated',
  'const_tag_deprecated',
  'action_deprecated',
]);

/** @type {import('@sveltejs/vite-plugin-svelte').SvelteConfig} */
export default {
  preprocess: vitePreprocess(),
  compilerOptions: {
    warningFilter: (warning) => !DEPRECATED_RUNES_WARNINGS.has(warning.code),
  },
};
