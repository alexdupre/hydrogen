import {
  inTemporaryDirectory,
  readFile,
  writeFile,
} from '@shopify/cli-kit/node/fs';
import {joinPath} from '@shopify/cli-kit/node/path';
import {expect, it} from 'vitest';
import {injectVitePlugin, replaceRootLinks} from './replacers.js';

it('inserts a stylesheet after the CSS imports and before the reset link', async () => {
  await inTemporaryDirectory(async (dir) => {
    const path = joinPath(dir, 'root.tsx');
    await writeFile(
      path,
      `import resetStyles from './reset.css?url';
      import {Links} from 'react-router';
      export const Layout = () => <head><link data-x="resetStyles" /><link href={resetStyles}></link><Links /></head>;`,
    );
    await replaceRootLinks(
      dir,
      {},
      {
        name: 'styles',
        path: 'styles.css?url',
        isDefault: true,
        isConditional: true,
      },
    );
    const result = await readFile(path);
    expect(result).toContain(
      'import styles from "./styles.css?url";\nimport { Links }',
    );
    expect(result).toMatch(
      /styles && <link rel="stylesheet" href=\{styles\}><\/link>}\s*<link href=\{resetStyles}/,
    );
  });
});

it('does not insert siblings next to a standalone JSX expression', async () => {
  await inTemporaryDirectory(async (dir) => {
    const path = joinPath(dir, 'root.tsx');
    const input = `import resetStyles from './reset.css?url';
      export const Reset = () => <link href={resetStyles} />;`;
    await writeFile(path, input);
    await expect(
      replaceRootLinks(
        dir,
        {},
        {name: 'styles', path: 'styles.css?url', isDefault: true},
      ),
    ).rejects.toThrow('reset stylesheet link');
    expect(await readFile(path)).toBe(input);
  });
});

it('inserts a plugin only in the exported top-level array, once', async () => {
  await inTemporaryDirectory(async (dir) => {
    const path = joinPath(dir, 'vite.config.ts');
    await writeFile(
      path,
      `import {defineConfig} from 'vite';
      export default defineConfig({build: {plugins: [nested()]}, plugins: [other()]});`,
    );
    const plugin = {
      name: 'styles',
      path: 'vite-plugin-styles',
      isDefault: false,
    };
    await injectVitePlugin(dir, {}, plugin, {dev: true});
    const result = await readFile(path);
    expect(result).toContain('import { styles } from "vite-plugin-styles";');
    expect(result).toContain('plugins: [nested()]');
    expect(result).toContain('plugins: [styles({ dev: true }), other()]');
    await injectVitePlugin(dir, {}, plugin);
    expect(await readFile(path)).toBe(result);
  });
});
