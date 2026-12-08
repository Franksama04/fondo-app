// Build simple: copia public/ a dist/ sin dependencias.
// Cloudflare Pages: Build command `npm run build`, Output `dist`.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('public', 'dist', { recursive: true });
console.log('Build listo: dist/');
