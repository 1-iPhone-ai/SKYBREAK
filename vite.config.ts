/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { GAME_TITLE } from './src/config.ts';

export default defineConfig({
  // Relative base so the built game runs from any folder or local server.
  base: './',
  plugins: [
    {
      name: 'inject-game-title',
      transformIndexHtml: (html) => html.replaceAll('%GAME_TITLE%', GAME_TITLE),
    },
  ],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120_000,
  },
});
