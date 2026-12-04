import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8')) as { version: string };
const buildTime = new Date().toISOString();

export default defineConfig(({ mode }) => {
  const supabaseUrl = loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  return {
  plugins: [
    react(),
    {
      // Verbindung zur Datenbank schon aufbauen, während die App lädt
      name: 'supabase-preconnect',
      transformIndexHtml() {
        if (!supabaseUrl) return [];
        const origin = new URL(supabaseUrl).origin;
        return [
          { tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: '' }, injectTo: 'head' },
          { tag: 'link', attrs: { rel: 'dns-prefetch', href: origin }, injectTo: 'head' },
        ];
      },
    },
    {
      // version.json: daran erkennt eine laufende App, dass ein neuerer Build online ist
      name: 'version-json',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ version: pkg.version, build: buildTime }),
        });
      },
    },
  ],
  // Für GitHub Pages: VITE_BASE_URL=/Sharing-app/ setzen
  base: process.env.VITE_BASE_URL ?? '/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__:  JSON.stringify(buildTime),
  },
  };
});
