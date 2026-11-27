const config = {
  plugins: {
    // WEB-2 (card t_cfadb264): StyleX CSS extraction for the Turbopack
    // pipeline — the swc loader compiles stylex.create but Turbopack has no
    // webpack-style extractor, so the PostCSS plugin assembles the stylesheet
    // (@stylexswc/nextjs-plugin README, "Using with Turbopack"). Runs before
    // Tailwind; app-own stylex source only (node_modules is not scanned).
    "@stylexswc/postcss-plugin": {
      rsOptions: {
        dev: process.env.NODE_ENV === "development",
      },
    },
    "@tailwindcss/postcss": {},
  },
};

export default config;
