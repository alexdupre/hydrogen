import {AbortError, BugError} from '@shopify/cli-kit/node/error';
import {renderFatalError} from '@shopify/cli-kit/node/ui';
import colors from '@shopify/cli-kit/node/colors';
import {type FormatOptions} from './format-code.js';
import {replaceFileContent} from './file.js';
import {outputInfo} from '@shopify/cli-kit/node/output';

const throttledOptimizableDeps = new Set<string>();
let debouncedBannerTimeout: NodeJS.Timeout | undefined;

export function createEntryPointErrorHandler({
  disableDepsOptimizer,
  onError = renderFatalError,
  showSuccessBanner,
  configFile,
  formatOptionsPromise,
}: {
  showSuccessBanner: () => void;
  onError?: (error: Parameters<typeof renderFatalError>[0]) => void;
  disableDepsOptimizer?: boolean;
  configFile?: string;
  formatOptionsPromise: Promise<FormatOptions>;
}) {
  return async function entryPointErrorHandler({
    optimizableDependency,
    stack,
  }: {
    optimizableDependency?: string;
    stack: string;
  }) {
    const message = stack.split('\n')[0] ?? stack;
    const cleanStack = stack
      .split('\n')
      .filter((line) => !line.includes('virtual:remix'))
      .join('\n');

    const headline =
      "MiniOxygen encountered an error while running your app's entry point";

    if (optimizableDependency) {
      if (disableDepsOptimizer || !configFile) {
        const depError = new BugError(
          `${headline}:\n\n${colors.dim(message)}`,
          `Try adding '${colors.yellow(
            optimizableDependency,
          )}' to your Vite config in ssr.optimizeDeps.include`,
        );
        depError.stack = cleanStack;
        onError(depError);
      } else if (!throttledOptimizableDeps.has(optimizableDependency)) {
        // When multiple requests hit the same error, we only want to
        // to log and add the dependency to the Vite config once.
        throttledOptimizableDeps.add(optimizableDependency);
        setTimeout(
          () => throttledOptimizableDeps.delete(optimizableDependency),
          2000,
        );

        addToViteOptimizeDeps(
          optimizableDependency,
          configFile,
          await formatOptionsPromise,
          cleanStack,
        )
          .then(() => {
            setTimeout(() => {
              outputInfo(
                `\nAdded '${colors.yellow(
                  optimizableDependency,
                )}' to your Vite config in ssr.optimizeDeps.include\n`,
              );
            }, 200);

            clearTimeout(debouncedBannerTimeout);
            debouncedBannerTimeout = setTimeout(showSuccessBanner, 2000);
          })
          .catch((error) => {
            clearTimeout(debouncedBannerTimeout);
            onError(error);
          });
      }
    } else {
      const unknownError = new BugError(
        headline + ':\n\n' + colors.dim(message),
      );
      unknownError.stack = cleanStack;
      onError(unknownError);
    }
  };
}

export async function addToViteOptimizeDeps(
  dependency: string,
  configFile: string,
  formatOptions: FormatOptions,
  errorStack: string,
) {
  const {ts, parse, getProperty, findNode, applyEdits} =
    await import('./ast.js');

  await replaceFileContent(configFile, formatOptions, (content) => {
    const root = parse(configFile, content);
    const node = findNode(root, (candidate) => {
      if (!ts.isObjectLiteralExpression(candidate)) return;
      const ssr = getProperty(candidate, 'ssr');
      if (!ssr || !ts.isObjectLiteralExpression(ssr)) return;
      const optimizeDeps = getProperty(ssr, 'optimizeDeps');
      if (!optimizeDeps || !ts.isObjectLiteralExpression(optimizeDeps)) return;
      const include = getProperty(optimizeDeps, 'include');
      if (include && ts.isArrayLiteralExpression(include)) return include;
    });

    if (!node) {
      throw new AbortError(
        `The dependency '${colors.yellow(
          dependency,
        )}' needs to be optimized by Vite, but couldn't be added to the Vite config.`,
        `Add the following code manually to your Vite config:\n\n` +
          colors.yellow(`ssr: {optimizeDeps: {include: ['${dependency}']}}`),
      );
    }

    const isAlreadyAdded = node.elements.some(
      (element) =>
        ts.isStringLiteralLike(element) && element.text === dependency,
    );

    if (isAlreadyAdded) {
      // The dependency is already included in the Vite config
      // but we still get the error. This probably means that
      // what we added to optimizeDeps is wrong so we should
      // print the error stack to the user for manual fixing:
      const error = new BugError(
        `A dependency related to '${colors.yellow(
          dependency,
        )}' might need to be optimized by Vite` +
          ` but couldn't be configured automatically:\n\n${colors.dim(
            errorStack.split('\n')[0],
          )}`,
        `If your app doesn't load, check the following stack trace and try fixing the problem by adding the imported dependency to the \`ssr.optimizeDeps.include\` array in your Vite config file.`,
      );
      error.stack = errorStack;
      throw error;
    }

    return applyEdits(content, [
      {start: node.getStart() + 1, text: `${JSON.stringify(dependency)},`},
    ]);
  });
}
