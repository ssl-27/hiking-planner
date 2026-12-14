import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base './' allows zero-config static hosting on GitHub Pages, Firebase Hosting, or Cloudflare Pages
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
  },
});
