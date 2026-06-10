/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        bgPrimary: '#0B0E11',
        bgSecondary: '#1E2329',
        bgTertiary: '#2B3139',
        accentGold: '#F0B90B',
        accentGoldDim: 'rgba(240, 185, 11, 0.15)',
        binanceGreen: '#0ECB81',
        binanceRed: '#F6465D',
        borderLight: 'rgba(255, 255, 255, 0.06)',
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      }
    },
  },
  plugins: [],
}
