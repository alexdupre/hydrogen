import {AbortError} from '@shopify/cli-kit/node/error';
import {
  joinPath,
  resolvePath,
  dirname,
  relativePath,
  extname,
} from '@shopify/cli-kit/node/path';
import {fileExists, copyFile, readFile} from '@shopify/cli-kit/node/fs';
import {findFileWithExtension, replaceFileContent} from '../../file.js';
import type {FormatOptions} from '../../format-code.js';
import type {I18nSetupConfig} from './index.js';
import {transpileFile} from '../../transpile/index.js';

/**
 * Adds the `getLocaleFromRequest` function to createAppLoadContext method and calls it.
 */
export async function replaceContextI18n(
  {
    rootDirectory,
    contextCreate = joinPath('app', 'lib', 'context.ts'),
  }: I18nSetupConfig,
  formatConfig: FormatOptions,
  i18nStrategyFilePath: string,
) {
  const createContextMethodName = 'createAppLoadContext';
  const filepath = await findContextCreateFile({
    rootDirectory,
    contextCreate,
  });

  const localeExtractImpl = await readFile(i18nStrategyFilePath);

  const i18nFileFinalPath = await replaceI18nStrategy(
    {rootDirectory, contextCreate},
    formatConfig,
    i18nStrategyFilePath,
  );

  await replaceFileContent(filepath, formatConfig, async (content) => {
    const {ts, parse, findNode, findNamedImport, getProperty, applyEdits} =
      await import('../../ast.js');
    const root = parse(filepath, content);
    const imports = root.statements.filter(ts.isImportDeclaration);
    const parameter = findNode(root, (node) => {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === createContextMethodName
      ) {
        const name = node.parameters[0]?.name;
        if (name && ts.isObjectBindingPattern(name)) {
          return name.elements.find(({propertyName, name}) => {
            const key = propertyName ?? name;
            return ts.isIdentifier(key) && key.text === 'request';
          })?.name;
        }
        return name;
      }
    });
    const requestIdentifierName =
      parameter && ts.isIdentifier(parameter) ? parameter.text : 'request';
    const i18nFunctionName = localeExtractImpl.match(
      /^(export )?function (\w+)/m,
    )?.[2];

    if (!i18nFunctionName) {
      throw new Error('Could not find the i18n function name');
    }

    const i18nFunctionCall = `${i18nFunctionName}(${requestIdentifierName})`;

    const hydrogenImportPath = '@shopify/hydrogen';
    const hydrogenImportName = 'createHydrogenContext';

    const importName = findNamedImport(
      root,
      hydrogenImportPath,
      hydrogenImportName,
    )?.name.text;

    if (!importName) {
      throw new AbortError(
        `Could not find a Hydrogen import in ${contextCreate}`,
        `Please import "${hydrogenImportName}" from "${hydrogenImportPath}"`,
      );
    }

    // Find the argument of the Hydrogen client instantiation
    const argumentObject = findNode(root, (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === importName
      ) {
        return node.arguments.find(ts.isObjectLiteralExpression);
      }
    });

    if (!argumentObject) {
      throw new AbortError(
        `Could not find a Hydrogen client instantiation with an inline object as argument in ${contextCreate}`,
        `Please add a call to ${importName}({...})`,
      );
    }

    const i18nValue =
      getProperty(argumentObject, 'i18n') ??
      argumentObject.properties.find(
        (property) =>
          ts.isShorthandPropertyAssignment(property) &&
          property.name.text === 'i18n',
      );

    if (i18nValue?.getText().includes(i18nFunctionName)) {
      throw new AbortError(
        'An i18n strategy is already set up.',
        `Remove the existing i18n property in the ${importName}({...}) call to set up a new one.`,
      );
    }

    const {properties} = argumentObject;
    const separator =
      properties.length && !properties.hasTrailingComma ? ',' : '';
    const i18nFunctionImport = joinPath(
      '~',
      relativePath(
        joinPath(rootDirectory, 'app'),
        i18nFileFinalPath.slice(0, -extname(i18nFileFinalPath).length),
      ),
    );

    return applyEdits(content, [
      i18nValue
        ? {
            start: i18nValue.getStart(),
            end: i18nValue.end,
            text: ts.isShorthandPropertyAssignment(i18nValue)
              ? `i18n: ${i18nFunctionCall}`
              : i18nFunctionCall,
          }
        : {
            start: argumentObject.end - 1,
            text: `${separator}i18n: ${i18nFunctionCall}`,
          },
      {
        start: imports.pop()?.end ?? 0,
        text: `\nimport {${i18nFunctionName}} from "${i18nFunctionImport}";`,
      },
    ]);
  });
}

/**
 * Adds I18nLocale file and update the i18n type import
 */
async function replaceI18nStrategy(
  {
    rootDirectory,
    contextCreate = joinPath('app', 'lib', 'context.ts'),
  }: I18nSetupConfig,
  formatConfig: FormatOptions,
  i18nStrategyFilePath: string,
) {
  const isJs = contextCreate?.endsWith('.js') || false;

  const i18nPath = joinPath(
    rootDirectory,
    dirname(contextCreate),
    isJs ? 'i18n.js' : 'i18n.ts',
  );

  if (await fileExists(i18nPath)) {
    throw new AbortError(
      `${i18nPath} already exist. Renamed or remove the existing file before continue.`,
    );
  }

  await copyFile(i18nStrategyFilePath, i18nPath);

  await replaceFileContent(i18nPath, formatConfig, async (content) => {
    content = content.replace(/\.\/mock-i18n-types\.js/, '@shopify/hydrogen');

    if (isJs) {
      // transpileFile to js file
      content = await transpileFile(content, i18nStrategyFilePath);
    }

    return content;
  });

  return i18nPath;
}

async function findContextCreateFile({
  rootDirectory,
  contextCreate = joinPath('app', 'lib', 'context.ts'),
}: I18nSetupConfig) {
  if (/\.[jt]sx?$/.test(contextCreate))
    return resolvePath(rootDirectory, contextCreate);

  const {filepath, astType} = await findFileWithExtension(
    rootDirectory,
    contextCreate,
  );
  if (!filepath || !astType) {
    throw new AbortError(
      `Could not find a context create file at ${resolvePath(
        rootDirectory,
        contextCreate,
      )}`,
    );
  }

  return filepath;
}
