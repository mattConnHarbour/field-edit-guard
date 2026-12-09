import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 45_000,
  use: { baseURL: 'http://127.0.0.1:8769', channel: 'chrome' },
  webServer: [
    { command: 'node collaboration-server.js', port: 8768, reuseExistingServer: true },
    { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 8769 --strictPort', port: 8769 },
  ],
});
