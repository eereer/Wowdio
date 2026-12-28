import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { build, type InlineConfig } from 'vite';

type Target = 'chromium' | 'firefox';

const ROOT = process.cwd();

/**
 * Flattens built HTML entry paths (e.g. src/popup/popup.html -> popup.html)
 * and rewrites relative asset links to ./assets/ so both manifests load cleanly.
 */
function flattenHtmlEntries(map: Record<string, string>) {
  return {
    name: 'flatten-html-entries',
    enforce: 'post' as const,
    generateBundle(
      _options: unknown,
      bundle: Record<string, { type: string; fileName: string; source?: string | Uint8Array }>
    ) {
      for (const [key, asset] of Object.entries(bundle)) {
        if (asset.type === 'asset' && map[key]) {
          asset.fileName = map[key]!;
          if (typeof asset.source === 'string') {
            asset.source = asset.source.replace(/(src|href)="(\.\.\/)+assets\//g, '$1="./assets/');
          }
        }
      }
    },
  };
}

async function buildPages(target: Target, outDir: string): Promise<void> {
  const input: Record<string, string> = {
    popup: resolve(ROOT, 'src/popup/popup.html'),
    options: resolve(ROOT, 'src/editor/options.html'),
  };

  const flattenMap: Record<string, string> = {
    'src/popup/popup.html': 'popup.html',
    'src/editor/options.html': 'options.html',
  };

  if (target === 'chromium') {
    input.offscreen = resolve(ROOT, 'src/capture/offscreen.html');
    flattenMap['src/capture/offscreen.html'] = 'offscreen.html';
  }

  const config: InlineConfig = {
    configFile: false,
    root: ROOT,
    base: './',
    publicDir: false,
    plugins: [flattenHtmlEntries(flattenMap)],
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
      rollupOptions: {
        input,
      },
    },
    logLevel: 'warn',
  };

  await build(config);
}

async function buildStandaloneScript(
  entryPath: string,
  outDir: string,
  fileName: string,
  format: 'es' | 'iife'
): Promise<void> {
  const config: InlineConfig = {
    configFile: false,
    root: ROOT,
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: entryPath,
        name: fileName.replace(/[^a-zA-Z0-9]/g, '_'),
        formats: [format],
        fileName: () => fileName,
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
    logLevel: 'warn',
  };

  await build(config);
}

async function buildTarget(target: Target): Promise<void> {
  const outDir = resolve(ROOT, 'dist', target);
  if (existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });

  console.log(`\nBuilding AutoEQ Studio for ${target.toUpperCase()}...`);

  // 1. HTML pages (popup, options, and Chromium offscreen)
  await buildPages(target, outDir);

  // 2. Pitch-shifter AudioWorkletProcessor (zero external imports)
  await buildStandaloneScript(
    resolve(ROOT, 'src/dsp/pitch-shifter-worklet.ts'),
    outDir,
    'pitch-shifter-worklet.js',
    'iife'
  );

  // 3. Browser-specific background & content/injection scripts
  if (target === 'chromium') {
    await buildStandaloneScript(
      resolve(ROOT, 'src/capture/service_worker.ts'),
      outDir,
      'service_worker.js',
      'es'
    );
    await buildStandaloneScript(
      resolve(ROOT, 'src/capture/media-speed-controller.ts'),
      outDir,
      'media-speed-controller.js',
      'iife'
    );
  } else {
    await buildStandaloneScript(
      resolve(ROOT, 'src/capture/firefox-background.ts'),
      outDir,
      'background.js',
      'iife'
    );
    await buildStandaloneScript(
      resolve(ROOT, 'src/capture/firefox-content.ts'),
      outDir,
      'firefox-content.js',
      'iife'
    );
  }

  // 4. Copy manifest & monochrome icons
  const manifestSrc = resolve(ROOT, 'manifests', `manifest.${target}.json`);
  const manifestDest = resolve(outDir, 'manifest.json');
  mkdirSync(dirname(manifestDest), { recursive: true });
  writeFileSync(manifestDest, readFileSync(manifestSrc, 'utf8'), 'utf8');

  const iconsSrc = resolve(ROOT, 'public', 'icons');
  const iconsDest = resolve(outDir, 'icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, iconsDest, { recursive: true });
  }

  console.log(`✓ Built dist/${target} cleanly.`);
}

async function main(): Promise<void> {
  const arg = (process.argv[2] ?? 'all').toLowerCase();
  if (arg === 'chromium' || arg === 'chrome') {
    await buildTarget('chromium');
  } else if (arg === 'firefox') {
    await buildTarget('firefox');
  } else if (arg === 'all') {
    await buildTarget('chromium');
    await buildTarget('firefox');
  } else {
    throw new Error(`Unknown build target "${arg}". Use chromium, firefox, or all.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
