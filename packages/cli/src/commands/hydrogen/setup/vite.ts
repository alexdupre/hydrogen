import {writeJsonResult} from '../../../lib/json-output.js';
import {jsonFlag} from '@shopify/cli-kit/node/cli';
import {setupViteJsonOutputSchema} from '../../../lib/setups/types.js';
import {joinPath, resolvePath} from '@shopify/cli-kit/node/path';
import Command from '../../../lib/hydrogen-command.js';
import {renderSuccess, renderTasks} from '@shopify/cli-kit/node/ui';
import {
  fileExists,
  glob,
  moveFile,
  readFile,
  removeFile,
  writeFile,
} from '@shopify/cli-kit/node/fs';
import {
  getPackageManager,
  installNodeModules,
  readAndParsePackageJson,
} from '@shopify/cli-kit/node/node-package-manager';
import {commonFlags, flagsToCamelObject} from '../../../lib/flags.js';
import {getRawRemixConfig} from '../../../lib/remix-config.js';
import {mergePackageJson, replaceFileContent} from '../../../lib/file.js';
import {getAssetsDir} from '../../../lib/build.js';
import {
  formatCode,
  getCodeFormatOptions,
  type FormatOptions,
} from '../../../lib/format-code.js';
import {hasViteConfig} from '../../../lib/vite-config.js';
import {AbortError} from '@shopify/cli-kit/node/error';
import {outputNewline} from '@shopify/cli-kit/node/output';
import {createRequire} from 'node:module';
import {
  checkIfIgnoredInGitRepository,
  insideGitDirectory,
} from '@shopify/cli-kit/node/git';

export default class SetupVite extends Command {
  static get jsonOutputSchema(): typeof setupViteJsonOutputSchema {
    return setupViteJsonOutputSchema;
  }

  static descriptionWithMarkdown =
    'EXPERIMENTAL: Upgrades the project to use Vite.';

  static description = this.descriptionForHelp();

  static flags = {
    ...jsonFlag,
    ...commonFlags.path,
  };

  async run(): Promise<void> {
    const {flags} = await this.parse(SetupVite);
    const directory = flags.path ? resolvePath(flags.path) : process.cwd();

    await runSetupVite(
      {
        ...flagsToCamelObject(flags),
        directory,
      },
      flags.json,
    );
  }
}

const tailwindPostCSSConfig = `export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
`;

export async function executeSetupVite({directory}: {directory: string}) {
  outputNewline();
  if (await hasViteConfig(directory)) {
    throw new AbortError('This project already has a Vite config file.');
  }

  try {
    createRequire(joinPath(directory, 'package.json')).resolve(
      '@shopify/hydrogen/vite',
    );
  } catch {
    throw new AbortError(
      'The installed Hydrogen version does not include Vite support.',
      'Upgrade Hydrogen and install your dependencies before running `shopify hydrogen setup vite`.',
    );
  }

  const [rawRemixConfig, pkgJson, formatOptions] = await Promise.all([
    getRawRemixConfig(directory),
    readAndParsePackageJson(joinPath(directory, 'package.json')),
    getCodeFormatOptions(directory),
  ]);

  const serverEntry = rawRemixConfig.server || 'server.js';
  const isTS = serverEntry.endsWith('.ts');
  const fileExt = isTS ? 'tsx' : 'jsx';
  const viteAssets = await getAssetsDir('vite');
  const usesTailwind = !!rawRemixConfig.tailwind;
  const postCssConfigPath = resolvePath(directory, 'postcss.config.js');

  const ignoreMissingFile = (error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  };

  const backgroundWorkPromise = Promise.allSettled([
    removeFile(resolvePath(directory, 'remix.config.js')).catch(
      ignoreMissingFile,
    ),

    moveFile(
      resolvePath(directory, 'remix.env.d.ts'),
      resolvePath(directory, 'env.d.ts'),
    )
      .then(() =>
        replaceFileContent(
          resolvePath(directory, 'env.d.ts'),
          false,
          (content) =>
            content.replace('types="@remix-run/dev"', 'types="vite/client"'),
        ),
      )
      .catch(ignoreMissingFile),

    moveFile(
      resolvePath(directory, '.eslintrc.js'),
      resolvePath(directory, '.eslintrc.cjs'),
    ).catch(ignoreMissingFile),

    // Adjust PostCSS configuration:
    readFile(resolvePath(directory, 'postcss.config.js'))
      .then(async (postCssContent) => {
        // Classic Remix supported tailwind without adding it
        // to the postcss.config.js file. We need to add it here now:
        const hasTailwindPlugin = postCssContent.includes('tailwindcss');
        const isCJS =
          postCssContent.includes('module.exports') ||
          postCssContent.includes('exports.') ||
          postCssContent.includes('require(');
        const postCSSFilename = isCJS
          ? postCssConfigPath.replace('.js', '.cjs')
          : postCssConfigPath;
        if (!hasTailwindPlugin && usesTailwind) {
          postCssContent = await formatCode(
            postCssContent.replace(
              /(plugins:\s+{)/,
              '$1\n    tailwindcss: {},',
            ),
            formatOptions,
            postCSSFilename,
          );
        }

        return writeFile(postCSSFilename, postCssContent);
      })
      .catch(async (error: unknown) => {
        ignoreMissingFile(error);
        // PostCSS file not found
        if (
          usesTailwind &&
          !(await fileExists(postCssConfigPath)) &&
          !(await fileExists(postCssConfigPath.replace('.js', '.cjs')))
        ) {
          return writeFile(postCssConfigPath, tailwindPostCSSConfig);
        }
      }),

    // This classic Remix migration targets Vite 5 and MiniOxygen 3.1.1.
    // vite-tsconfig-paths 5.1.4 publishes an optional `vite: "*"` peer.
    // The Vite 8 peer in this monorepo's lockfile comes from its workspace
    // override, which is not copied into the migrated project's package.json.
    mergePackageJson(viteAssets, directory, {
      onResult(pkgJson) {
        if (pkgJson.dependencies) {
          // This dependency is not needed in Vite projects:
          delete pkgJson.dependencies['@remix-run/css-bundle'];
        }

        if (pkgJson.devDependencies) {
          if (pkgJson.devDependencies['@vanilla-extract/css']) {
            // Required vanilla-extract dependency for Vite
            pkgJson.devDependencies['@vanilla-extract/vite-plugin'] = '^4.0.0';

            // Sort dependencies:
            pkgJson.devDependencies = Object.keys(pkgJson.devDependencies)
              .sort()
              .reduce(
                (acc, key) => {
                  acc[key] = pkgJson.devDependencies?.[key]!;
                  return acc;
                },
                {} as Record<string, string>,
              );
          }
        }

        return pkgJson;
      },
    }),

    // Build `vite.config.js` for the project:
    readFile(resolvePath(viteAssets, 'vite.config.js')).then(
      async (viteConfigContent) => {
        const hasVanillaExtract =
          !!pkgJson.devDependencies?.['@vanilla-extract/css'];

        if (hasVanillaExtract) {
          viteConfigContent = viteConfigContent
            .replace(
              /\n\n/g,
              `\nimport {vanillaExtractPlugin} from '@vanilla-extract/vite-plugin';\n\n`,
            )
            .replace(/^(\s+)\],/m, '$1  vanillaExtractPlugin(),\n$1],');
        }

        const {future, appDirectory, ignoredRouteFiles, routes} =
          rawRemixConfig;

        // Future flags:
        for (const flag of [
          'v3_fetcherPersist',
          'v3_throwAbortReason',
          'v3_relativeSplatPath',
        ] as const) {
          if (!future?.[flag]) {
            viteConfigContent = viteConfigContent.replace(
              `${flag}: true`,
              `${flag}: false`,
            );
          }
        }

        if (appDirectory && appDirectory !== 'app') {
          viteConfigContent = viteConfigContent.replace(
            /^(\s+)(future:)/m,
            `$1appDirectory: '${appDirectory}',\n$1$2`,
          );
        }

        if (ignoredRouteFiles) {
          viteConfigContent = viteConfigContent.replace(
            /^(\s+)(future:)/m,
            `$1ignoredRouteFiles: ${JSON.stringify(ignoredRouteFiles)},\n$1$2`,
          );
        }

        if (routes) {
          viteConfigContent = viteConfigContent.replace(
            /^(\s+)(future:)/m,
            `$1routes: ${routes.toString()},\n$1$2`,
          );
        }

        const viteConfigPath = resolvePath(
          directory,
          'vite.config.' + fileExt.slice(0, 2),
        );

        viteConfigContent = await formatCode(
          viteConfigContent,
          formatOptions,
          viteConfigPath,
        );

        return writeFile(viteConfigPath, viteConfigContent);
      },
    ),

    // Adjust server entry:
    replaceFileContent(
      resolvePath(directory, serverEntry),
      false,
      (content) =>
        (isTS ? '// @ts-ignore\n' : '') +
        content.replace(
          '@remix-run/dev/server-build',
          'virtual:remix/server-build',
        ),
    ),

    migrateAppFiles(
      resolvePath(directory, rawRemixConfig.appDirectory ?? 'app'),
      fileExt,
      formatOptions,
    ),
  ]);

  await renderTasks([
    {
      title: 'Updating files',
      task: async () => {
        const results = await backgroundWorkPromise;
        const failure = results.find((result) => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      },
    },
    {
      title: 'Installing new dependencies',
      task: async () => {
        await installNodeModules({
          directory,
          packageManager: await getPackageManager(directory),
          args: [],
        });
      },
    },
  ]);

  return {
    directory,
    viteConfig: resolvePath(directory, 'vite.config.' + fileExt.slice(0, 2)),
    serverEntryPoint: resolvePath(directory, serverEntry),
    dependenciesInstalled: true as const,
    needsMdxSetup: Boolean(rawRemixConfig.mdx),
  };
}

export async function runSetupVite(
  options: {directory: string},
  json?: boolean,
) {
  const result = await executeSetupVite(options);
  presentSetupVite(result, json);
  return result;
}

export function renderSetupVite({
  needsMdxSetup,
}: Awaited<ReturnType<typeof executeSetupVite>>) {
  renderSuccess({
    headline: `Your Vite project is ready!`,
    body: `We've modified your project to use Vite.\nPlease use Git to review the changes.`,
    nextSteps: [
      needsMdxSetup
        ? 'Setup MDX support in Vite: https://remix.run/docs/en/main/future/vite#add-mdx-plugin'
        : '',
      `See more information about Vite in Remix at https://remix.run/docs/en/main/future/vite`,
    ].filter(Boolean),
  });
}

export function presentSetupVite(
  result: Awaited<ReturnType<typeof executeSetupVite>>,
  json?: boolean,
) {
  if (
    !writeJsonResult(
      setupViteJsonOutputSchema,
      {
        status: 'success',
        changed: true,
        directory: resolvePath(result.directory),
        viteConfigPath: resolvePath(result.viteConfig),
        serverPath: resolvePath(result.serverEntryPoint),
        dependenciesInstalled: result.dependenciesInstalled,
        needsMdxSetup: result.needsMdxSetup,
      },
      json,
    )
  )
    renderSetupVite(result);
}

async function migrateAppFiles(
  appDirectory: string,
  fileExt: 'jsx' | 'tsx',
  formatOptions: FormatOptions,
) {
  const {migrateViteImports} = await import('../../../lib/setups/vite.js');
  const rootFilepath = joinPath(appDirectory, 'root.' + fileExt);
  const pattern = fileExt === 'tsx' ? '*.tsx' : '*.{js,jsx,mjs,cjs}';
  const routes = await glob(`routes/**/${pattern}`, {
    cwd: appDirectory,
    absolute: true,
    followSymbolicLinks: false,
    ignore: ['**/node_modules/**'],
  });
  const ignored = new Set(
    routes.length > 0 && (await insideGitDirectory(appDirectory))
      ? await checkIfIgnoredInGitRepository(appDirectory, routes)
      : [],
  );

  for (const filepath of [rootFilepath, ...routes]) {
    if (ignored.has(filepath)) continue;
    const isRoot = filepath === rootFilepath;
    await replaceFileContent(
      filepath,
      isRoot ? formatOptions : false,
      (content) => migrateViteImports(filepath, content, isRoot),
    );
  }
}
