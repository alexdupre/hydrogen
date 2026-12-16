import {
  inTemporaryDirectory,
  readFile,
  writeFile,
} from '@shopify/cli-kit/node/fs';
import {joinPath} from '@shopify/cli-kit/node/path';
import {expect, it} from 'vitest';
import {addToViteOptimizeDeps} from './deps-optimizer.js';

it.each(['ts', 'mjs'])(
  'updates only ssr.optimizeDeps.include in vite.config.%s',
  async (ext) => {
    await inTemporaryDirectory(async (dir) => {
      const path = joinPath(dir, `vite.config.${ext}`);
      await writeFile(
        path,
        `export default defineConfig({
      optimizeDeps: {include: ['client']},
      ssr: {optimizeDeps: {include: ['server']}},
    });`,
      );
      await addToViteOptimizeDeps('new-dep', path, {}, 'stack');
      const result = await readFile(path);
      expect(result).toContain('include: ["client"]');
      expect(result).toContain('include: ["new-dep", "server"]');
      await expect(
        addToViteOptimizeDeps('new-dep', path, {}, 'stack'),
      ).rejects.toThrow(/couldn't be configured automatically/);
      expect(await readFile(path)).toBe(result);
    });
  },
);

it('leaves a config without an SSR include array untouched', async () => {
  await inTemporaryDirectory(async (dir) => {
    const path = joinPath(dir, 'vite.config.ts');
    const input = 'export default {optimizeDeps: {include: []}};';
    await writeFile(path, input);
    await expect(
      addToViteOptimizeDeps('new-dep', path, {}, 'stack'),
    ).rejects.toThrow(/couldn't be added/);
    expect(await readFile(path)).toBe(input);
  });
});
