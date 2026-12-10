/** The test page (App.tsx) exists in development, or when a build switches it on (docs/configuration.md). */
export const TEST_PAGE_ENABLED = import.meta.env.DEV || import.meta.env.VITE_ENABLE_TEST_PAGE === 'true';
