import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        ink: 'var(--ink)',
        muted: 'var(--muted)',
        line: 'var(--line)',
        iris: 'var(--iris)',
        wash: 'var(--wash)',
        mist: 'var(--mist)',
        midnight: '#141937',
        aqua: '#70f0d7',
      },
    },
  },
  plugins: [],
};

export default config;
