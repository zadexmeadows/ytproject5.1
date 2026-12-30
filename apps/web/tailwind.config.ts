import colors from 'tailwindcss/colors';
import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Shared surfaces and action utilities across the dashboard.
        slate: colors.neutral,
        blue: {
          ...colors.neutral,
          200: '#fafafa',
          300: '#ededed',
          400: '#c4c4c4',
          500: '#888888',
          600: '#525252',
          700: '#404040',
          900: '#383838',
          950: '#303030'
        },
        surface: {
          50: '#fafafa',
          100: '#f5f5f5',
          900: '#171717',
          950: '#101010'
        }
      },
      boxShadow: {
        panel: '0 10px 30px rgba(0, 0, 0, 0.08)'
      }
    }
  },
  plugins: []
};

export default config;
