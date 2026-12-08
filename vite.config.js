import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { isValidSpotifyClientId } from './src/game/spotifyClientId.js';

let warnedAboutSpotifyClientId = false;

export default defineConfig(({ mode }) => {
  const clientId = loadEnv(mode, process.cwd(), 'VITE_').VITE_SPOTIFY_CLIENT_ID?.trim() || '';
  const validClientId = isValidSpotifyClientId(clientId);
  if (clientId && !validClientId && !warnedAboutSpotifyClientId) {
    console.warn(
      'VITE_SPOTIFY_CLIENT_ID is malformed; it will not be included in the browser bundle. Use the Spotify Dashboard Client ID, not the Client Secret.'
    );
    warnedAboutSpotifyClientId = true;
  }

  return {
    plugins: [react(), cloudflare({ viteEnvironment: { name: 'worker' } })],
    define: {
      'import.meta.env.VITE_SPOTIFY_CLIENT_ID': JSON.stringify(validClientId ? clientId : ''),
    },
    server: { host: '127.0.0.1' },
    environments: {
      worker: { build: { sourcemap: true } },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: './src/setupTests.js',
      restoreMocks: true,
    },
  };
});
