import {AbortError} from '@shopify/cli-kit/node/error';
import {type FormatOptions} from '../../format-code.js';
import {findFileWithExtension, replaceFileContent} from '../../file.js';

/**
 * Inserts a stylesheet link before the reset stylesheet.
 * @param appDirectory Remix app directory
 * @param formatConfig Prettier formatting options
 * @param importer Object describing the import statement and its usage
 */
export async function replaceRootLinks(
  appDirectory: string,
  formatConfig: FormatOptions,
  importer: {
    name: string;
    path: string;
    isDefault: boolean;
    isConditional?: boolean;
    isAbsolute?: boolean;
  },
) {
  const {filepath, astType} = await findFileWithExtension(appDirectory, 'root');

  if (!filepath || !astType) {
    throw new AbortError(`Could not find root file in ${appDirectory}`);
  }

  await replaceFileContent(filepath, formatConfig, async (content) => {
    const importStatement = `import ${
      importer.isDefault ? importer.name : `{${importer.name}}`
    } from '${(importer.isAbsolute ? '' : './') + importer.path}';`;

    if (content.includes(importStatement.split('from')[0]!)) {
      return; // Already installed
    }

    const {ts, parse, findNode, applyEdits} = await import('../../ast.js');
    const root = parse(filepath, content);
    const imports = root.statements.filter(ts.isImportDeclaration).reverse();
    const lastImportNode =
      imports.find(
        ({moduleSpecifier}) =>
          ts.isStringLiteral(moduleSpecifier) &&
          moduleSpecifier.text.includes('.css'),
      ) ?? imports[0];
    const layoutStyleNode = findNode(root, (node) => {
      if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return;
      if (!ts.isJsxElement(node.parent) && !ts.isJsxFragment(node.parent))
        return;
      const tag = ts.isJsxElement(node) ? node.openingElement : node;
      if (
        ts.isIdentifier(tag.tagName) &&
        tag.tagName.text === 'link' &&
        tag.attributes.properties.some((attribute) => {
          if (
            !ts.isJsxAttribute(attribute) ||
            !ts.isIdentifier(attribute.name) ||
            attribute.name.text !== 'href'
          )
            return false;
          const value = attribute.initializer;
          return (
            value &&
            ts.isJsxExpression(value) &&
            value.expression &&
            ts.isIdentifier(value.expression) &&
            value.expression.text === 'resetStyles'
          );
        })
      )
        return node;
    });

    if (!lastImportNode || !layoutStyleNode) {
      throw new AbortError(
        'Could not find a reset stylesheet link inside a JSX element or fragment in the root file.',
      );
    }

    const newLinkNode = importer.isConditional
      ? `{${importer.name} && <link rel="stylesheet" href={${importer.name}}></link>}`
      : `<link rel="stylesheet" href={${importer.name}}></link>`;

    return applyEdits(content, [
      {start: lastImportNode.end, text: `\n${importStatement}`},
      {start: layoutStyleNode.getStart(), text: `${newLinkNode}\n`},
    ]);
  });
}

/**
 * Imports and registers a plugin in the exported Vite config.
 * @param rootDirectory Root directory
 * @param formatConfig Prettier formatting options
 * @param importer Tuple of import name and import path
 */
export async function injectVitePlugin(
  rootDirectory: string,
  formatConfig: FormatOptions,
  importer: {
    name: string;
    path: string;
    isDefault: boolean;
  },
  pluginOptions?: Record<string, any>,
) {
  const {filepath, astType} = await findFileWithExtension(
    rootDirectory,
    'vite.config',
  );

  if (!filepath || !astType) {
    throw new AbortError(`Could not find vite.config file in ${rootDirectory}`);
  }

  await replaceFileContent(filepath, formatConfig, async (content) => {
    const importStatement = `import ${
      importer.isDefault ? importer.name : `{${importer.name}}`
    } from '${importer.path}';`;

    if (
      new RegExp(`['"]${importer.path.replace('/', '\\/')}['"]`).test(content)
    ) {
      return; // Already installed
    }

    const {ts, parse, findNode, getProperty, applyEdits} =
      await import('../../ast.js');
    const root = parse(filepath, content);
    const lastImportNode = root.statements.filter(ts.isImportDeclaration).pop();
    const config = root.statements.find(ts.isExportAssignment);
    const vitePluginListNode =
      config &&
      findNode(config.expression, (node) => {
        if (
          !ts.isObjectLiteralExpression(node) ||
          ts.findAncestor(node.parent, ts.isObjectLiteralExpression)
        )
          return;
        const plugins = getProperty(node, 'plugins');
        if (plugins && ts.isArrayLiteralExpression(plugins)) return plugins;
      });

    if (!lastImportNode || !vitePluginListNode) {
      throw new AbortError(
        'Could not find a "plugins" key in Vite config file. Please add one and try again.',
      );
    }

    const newVitePluginItem = `${importer.name}(${
      pluginOptions ? JSON.stringify(pluginOptions) : ''
    })`;

    return applyEdits(content, [
      {start: lastImportNode.end, text: `\n${importStatement}`},
      {start: vitePluginListNode.getStart() + 1, text: `${newVitePluginItem},`},
    ]);
  });
}
