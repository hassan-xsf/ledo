/** Same palette as the Ledo dashboard (src/app/globals.css), as RGB channel vars so alpha works. */
const v = (n) => `rgb(var(--${n}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./sidepanel.html", "./src/**/*.{ts,tsx}"],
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
        tone: {
          neutral: v("tone-neutral"), sky: v("tone-sky"), amber: v("tone-amber"), teal: v("tone-teal"),
          indigo: v("tone-indigo"), violet: v("tone-violet"), green: v("tone-green"), red: v("tone-red"),
          rose: v("tone-rose"), orange: v("tone-orange"),
        },
      },
      fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"] },
      fontSize: { "2xs": ["0.6875rem", { lineHeight: "1rem" }] },
      borderRadius: { DEFAULT: "6px" },
      boxShadow: {
        panel: "0 1px 0 0 rgb(255 255 255 / 0.03) inset, 0 1px 2px 0 rgb(0 0 0 / 0.4)",
        pop: "0 8px 24px -6px rgb(0 0 0 / 0.6), 0 0 0 1px rgb(var(--border-strong))",
      },
      keyframes: {
        "fade-in": { from: { opacity: 0, transform: "translateY(4px)" }, to: { opacity: 1, transform: "none" } },
        shimmer: { from: { backgroundPosition: "-200% 0" }, to: { backgroundPosition: "200% 0" } },
        pop: { "0%": { transform: "scale(.6)", opacity: 0 }, "60%": { transform: "scale(1.12)" }, "100%": { transform: "scale(1)", opacity: 1 } },
        glow: { "0%": { boxShadow: "0 0 0 0 rgb(52 211 153 / .45)" }, "100%": { boxShadow: "0 0 0 14px rgb(52 211 153 / 0)" } },
        indet: { from: { transform: "translateX(-100%)" }, to: { transform: "translateX(250%)" } },
      },
      animation: {
        "fade-in": "fade-in .2s ease-out both",
        shimmer: "shimmer 1.6s linear infinite",
        pop: "pop .45s cubic-bezier(.2,.8,.2,1) both",
        glow: "glow 1.2s ease-out 2",
        indet: "indet 1.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
