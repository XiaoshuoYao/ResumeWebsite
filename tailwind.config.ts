import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Every colour / font comes from the active theme's CSS variables
      // (see globals.css) so pages restyle themselves per project.
      colors: {
        bg: "var(--bg)",
        ink: "var(--fg)",
        muted: "var(--muted)",
        line: "var(--line)",
        accent: "var(--accent)",
        surface: "var(--surface)",
      },
      fontFamily: {
        display: "var(--font-display)",
        body: "var(--font-body)",
        hand: "var(--f-hand)",
        code: "var(--f-code)",
      },
    },
  },
  plugins: [require("@tailwindcss/typography")],
};
export default config;
