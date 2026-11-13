import type { Config } from "tailwindcss";

/** Palette lives in src/app/globals.css as RGB channel variables so alpha modifiers work. */
const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: v("bg"),
        surface: { DEFAULT: v("surface"), 2: v("surface-2"), 3: v("surface-3") },
        border: { DEFAULT: v("border"), strong: v("border-strong") },
        fg: v("fg"),
        muted: v("muted"),
        subtle: v("subtle"),
        accent: { DEFAULT: v("accent"), strong: v("accent-strong"), fg: v("accent-fg") },
        // Semantic tones used by status pills, alerts and job health.
        tone: {
          neutral: v("tone-neutral"),
          sky: v("tone-sky"),
          amber: v("tone-amber"),
          teal: v("tone-teal"),
          indigo: v("tone-indigo"),
          violet: v("tone-violet"),
          green: v("tone-green"),
          red: v("tone-red"),
          rose: v("tone-rose"),
          orange: v("tone-orange"),
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      // vh is multiplied by html zoom, so undo it (--zoom in globals.css).
      height: { screen: "calc(100vh / var(--zoom))" },
      minHeight: { screen: "calc(100vh / var(--zoom))" },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
      },
      borderRadius: {
        DEFAULT: "6px",
      },
      boxShadow: {
        panel: "0 1px 0 0 rgb(255 255 255 / 0.03) inset, 0 1px 2px 0 rgb(0 0 0 / 0.4)",
        pop: "0 8px 24px -6px rgb(0 0 0 / 0.6), 0 0 0 1px rgb(var(--border-strong))",
      },
    },
  },
  plugins: [],
};

export default config;
