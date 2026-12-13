import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Builds everything into one dist/index.html, so the app can be hosted
// anywhere that serves a static file (Netlify Drop, GitHub Pages, Vercel ...).
export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
});
