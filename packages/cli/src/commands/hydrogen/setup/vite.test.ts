import {afterEach, expect, it, vi} from 'vitest';
import * as cliFs from '@shopify/cli-kit/node/fs';
import {initializeGitRepository} from '@shopify/cli-kit/node/git';
import {installNodeModules} from '@shopify/cli-kit/node/node-package-manager';
import {captureJsonOutput} from '../../../../tests/output.js';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {migrateViteImports} from '../../../lib/setups/vite.js';
import {executeSetupVite, runSetupVite} from './vite.js';

vi.mock('@shopify/cli-kit/node/fs', async (original) => ({
  ...(await original<typeof import('@shopify/cli-kit/node/fs')>()),
}));
vi.mock('@shopify/cli-kit/node/node-package-manager', async (original) => ({
  ...(await original<
    typeof import('@shopify/cli-kit/node/node-package-manager')
  >()),
  installNodeModules: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());

it('leaves classic projects untouched when their Hydrogen package has no Vite plugin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hydrogen-classic-'));
  try {
    const packageJson = JSON.stringify({
      dependencies: {'@shopify/hydrogen': '2024.1.0'},
    });
    const remixConfig = 'module.exports = {server: "server.ts"};';
    await writeFile(join(directory, 'package.json'), packageJson);
    await writeFile(join(directory, 'remix.config.js'), remixConfig);
    const dependency = join(directory, 'node_modules/@shopify/hydrogen');
    await mkdir(dependency, {recursive: true});
    await writeFile(
      join(dependency, 'package.json'),
      JSON.stringify({
        name: '@shopify/hydrogen',
        exports: {'.': './index.js'},
      }),
    );
    await expect(executeSetupVite({directory})).rejects.toThrow(
      'does not include Vite support',
    );
    expect(await readFile(join(directory, 'package.json'), 'utf8')).toBe(
      packageJson,
    );
    expect(await readFile(join(directory, 'remix.config.js'), 'utf8')).toBe(
      remixConfig,
    );
    await expect(readFile(join(directory, 'vite.config.ts'))).rejects.toThrow();
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

async function classicProject(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'hydrogen-vite-'));
  try {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({dependencies: {'@shopify/hydrogen': '2024.4.0'}}),
    );
    await writeFile(
      join(directory, 'remix.config.js'),
      'module.exports = {server: "server.js", tailwind: true};',
    );
    await writeFile(join(directory, 'server.js'), 'export default {};');
    await mkdir(join(directory, 'app/routes'), {recursive: true});
    await writeFile(
      join(directory, 'app/root.jsx'),
      'export default function App() { return <div />; }',
    );
    const dependency = join(directory, 'node_modules/@shopify/hydrogen');
    await mkdir(dependency, {recursive: true});
    await writeFile(
      join(dependency, 'package.json'),
      JSON.stringify({
        name: '@shopify/hydrogen',
        exports: {'./vite': './vite.js'},
      }),
    );
    await writeFile(join(dependency, 'vite.js'), '');
    await run(directory);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}

it('migrates root and nested route styles and removes LiveReload', async () => {
  await classicProject(async (directory) => {
    const root = join(directory, 'app/root.jsx');
    const route = join(directory, 'app/routes/account/index.jsx');
    await mkdir(join(directory, 'app/routes/account'));
    await writeFile(
      root,
      `import {Links, LiveReload, Scripts} from '@remix-run/react';
      import styles from './root.css';
      export default function App() { return <><Links /><LiveReload /><LiveReload></LiveReload><Scripts /></>; }`,
    );
    await writeFile(
      route,
      `import './one.css';\nimport './two.css';\nimport './three.module.css';\nimport './four.css?url';`,
    );
    await captureJsonOutput(() => runSetupVite({directory}));
    const result = await readFile(root, 'utf8');
    expect(result).not.toContain('LiveReload');
    expect(result).toContain('Links, Scripts');
    expect(result).toContain('./root.css?url');
    expect(await readFile(route, 'utf8')).toBe(
      `import './one.css?url';\nimport './two.css?url';\nimport './three.module.css';\nimport './four.css?url';`,
    );
  });
});

it('migrates JavaScript modules but skips ignored and TypeScript routes', async () => {
  await classicProject(async (directory) => {
    await initializeGitRepository(directory);
    await writeFile(join(directory, '.gitignore'), 'app/routes/ignored.jsx\n');
    const routes = join(directory, 'app/routes');
    const input = `import './style.css';`;
    const changed = ['a.js', 'b.cjs', 'c.mjs'];
    const untouched = ['ignored.jsx', 'd.ts', 'e.tsx'];
    for (const file of [...changed, ...untouched]) {
      await writeFile(join(routes, file), input);
    }
    await captureJsonOutput(() => runSetupVite({directory}));
    for (const file of changed) {
      expect(await readFile(join(routes, file), 'utf8')).toBe(
        `import './style.css?url';`,
      );
    }
    for (const file of untouched) {
      expect(await readFile(join(routes, file), 'utf8')).toBe(input);
    }
  });
});

it('only migrates TSX routes for a TypeScript app', async () => {
  await classicProject(async (directory) => {
    await writeFile(
      join(directory, 'remix.config.js'),
      'module.exports = {server: "server.ts"};',
    );
    await writeFile(join(directory, 'server.ts'), 'export default {};');
    await writeFile(
      join(directory, 'app/root.tsx'),
      'export default function App() { return <div />; }',
    );
    const routes = join(directory, 'app/routes');
    const input = `import './style.css';`;
    for (const file of ['a.tsx', 'b.jsx', 'c.ts']) {
      await writeFile(join(routes, file), input);
    }
    await captureJsonOutput(() => runSetupVite({directory}));
    expect(await readFile(join(routes, 'a.tsx'), 'utf8')).toBe(
      `import './style.css?url';`,
    );
    expect(await readFile(join(routes, 'b.jsx'), 'utf8')).toBe(input);
    expect(await readFile(join(routes, 'c.ts'), 'utf8')).toBe(input);
  });
});

it('removes aliased Remix LiveReload but preserves unrelated components', async () => {
  await classicProject(async (directory) => {
    const root = join(directory, 'app/root.jsx');
    await writeFile(
      root,
      `import {Links, LiveReload as Reload,} from '@remix-run/react';
      import {LiveReload} from './custom';
      export default function App() { return <><Links /><Reload /><LiveReload /></>; }`,
    );
    await captureJsonOutput(() => runSetupVite({directory}));
    const result = await readFile(root, 'utf8');
    expect(result).not.toContain('as Reload');
    expect(result).not.toContain('<Reload');
    expect(result).toContain('import {LiveReload}');
    expect(result).toContain('<LiveReload />');
  });
});

it('removes the sole LiveReload import, standalone JSX and cssBundleHref', () => {
  const input = `import {LiveReload} from '@remix-run/react';
import {cssBundleHref} from '@remix-run/css-bundle';
export const links = () => [...(cssBundleHref ? [{href: cssBundleHref}] : []),];
export default function App() { return <LiveReload />; }`;
  const result = migrateViteImports('root.jsx', input, true);
  expect(result).not.toContain('@remix-run');
  expect(result).not.toContain('cssBundleHref');
  expect(result).toContain('return null;');
});

it('preserves a default import when removing LiveReload', () => {
  const result = migrateViteImports(
    'root.jsx',
    `import Remix, {LiveReload} from '@remix-run/react';`,
    true,
  );
  expect(result).toBe(`import Remix from '@remix-run/react';`);
});

it('does not rewrite unaffected roots or routes', () => {
  expect(
    migrateViteImports('root.tsx', 'export default () => <div/>', true),
  ).toBeUndefined();
  expect(
    migrateViteImports('route.jsx', 'export default () => null', false),
  ).toBeUndefined();
});

it('migrates a classic project with missing optional files', async () => {
  await classicProject(async (directory) => {
    const {stdout} = await captureJsonOutput(() => runSetupVite({directory}));
    expect(JSON.parse(stdout)).toMatchObject({
      status: 'success',
      changed: true,
    });
    expect(
      await readFile(join(directory, 'postcss.config.js'), 'utf8'),
    ).toContain('tailwindcss');
    expect(installNodeModules).toHaveBeenCalled();
  });
});

it.each(['remix.env.d.ts', 'postcss.config.js'])(
  'fails without success output when %s is inaccessible',
  async (filename) => {
    await classicProject(async (directory) => {
      const error = Object.assign(new Error('Permission denied'), {
        code: 'EACCES',
      });
      if (filename === 'remix.env.d.ts') {
        const original = cliFs.moveFile;
        vi.spyOn(cliFs, 'moveFile').mockImplementation((from, to, ...args) => {
          if (from === join(directory, filename)) return Promise.reject(error);
          return original(from, to, ...args);
        });
      } else {
        const original = cliFs.readFile;
        vi.spyOn(cliFs, 'readFile').mockImplementation(((path, ...args) => {
          if (path === join(directory, filename)) return Promise.reject(error);
          return original(path, ...args);
        }) as typeof cliFs.readFile);
      }
      vi.mocked(installNodeModules).mockClear();
      const {stdout} = await captureJsonOutput(async () => {
        await expect(runSetupVite({directory})).rejects.toThrow(
          'Permission denied',
        );
      });
      expect(stdout).toBe('');
      expect(installNodeModules).not.toHaveBeenCalled();
    });
  },
);
