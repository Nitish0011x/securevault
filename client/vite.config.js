import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the UI runs on :5173 and proxies API calls to the Node server on :4000,
// so cookies and CORS behave exactly like production (single origin).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:4000', changeOrigin: false } },
  },
});
