import { defineConfig } from 'vite';

// Relative base: every asset URL in the build is relative to index.html, so the output can be
// dropped into any directory of any static file server. Routing is hash-based (src/route.ts),
// so the server never has to know about page URLs.
export default defineConfig({
  base: './',
});
