import { build, context } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
const dev = watch || process.argv.includes('--dev');

const options = {
  entryPoints: [path.join(root, 'web', 'src', 'main.jsx')],
  bundle: true,
  outdir: path.join(root, 'public', 'app'),
  entryNames: 'app',
  assetNames: 'assets/[name]-[hash]',
  format: 'esm',
  platform: 'browser',
  target: ['chrome110', 'edge110', 'firefox110', 'safari16'],
  jsx: 'automatic',
  sourcemap: dev ? 'inline' : false,
  minify: !dev,
  define: {
    'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'),
  },
  logLevel: 'info',
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build-web] watching web/src …');
} else {
  await build(options);
  console.log('[build-web] built public/app');
}
