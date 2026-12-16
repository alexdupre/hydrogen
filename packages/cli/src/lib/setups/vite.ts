import {applyEdits, type Edit, findNamedImport, parse, ts} from '../ast.js';

export function migrateViteImports(
  filepath: string,
  content: string,
  isRoot: boolean,
) {
  if (!isRoot && !content.includes('.css')) return;

  const root = parse(filepath, content);
  const edits = migrateCssImports(root);
  if (isRoot) edits.push(...removeLiveReload(root));

  let result = applyEdits(content, edits);
  if (isRoot) {
    result = result
      .replace(
        /import\s+{\s*cssBundleHref\s*}\s+from\s+['"]@remix-run\/css-bundle['"];?\r?\n/,
        '',
      )
      .replace(/\.\.\.\(\s*cssBundleHref[^)]+\),?/, '');
  }
  // Returning undefined skips both formatting and writing an unchanged file.
  return result === content ? undefined : result;
}

function migrateCssImports(root: ts.SourceFile) {
  const edits: Edit[] = [];
  for (const statement of root.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const source = statement.moduleSpecifier;
    if (
      ts.isStringLiteral(source) &&
      source.text.endsWith('.css') &&
      !source.text.endsWith('.module.css')
    ) {
      edits.push({start: source.end - 1, text: '?url'});
    }
  }
  return edits;
}

function removeLiveReload(root: ts.SourceFile): Edit[] {
  const liveReload = findNamedImport(root, '@remix-run/react', 'LiveReload');
  if (!liveReload) return [];

  const {elements, parent: clause} = liveReload.parent;
  const edits: Edit[] = [];
  if (elements.length === 1) {
    const declaration = clause.parent;
    const start = clause.name?.end ?? declaration.getStart();
    const end = clause.name ? clause.end : declaration.end;
    edits.push({start, end, text: ''});
  } else {
    const next = elements[elements.indexOf(liveReload) + 1];
    edits.push({
      start: liveReload.getStart(),
      end: next?.pos ?? elements.end,
      text: '',
    });
  }

  const name = liveReload.name.text;
  function visit(node: ts.Node) {
    const tag = ts.isJsxElement(node) ? node.openingElement : node;
    if (
      (ts.isJsxSelfClosingElement(tag) || ts.isJsxOpeningElement(tag)) &&
      ts.isIdentifier(tag.tagName) &&
      tag.tagName.text === name
    ) {
      const isChild =
        ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent);
      edits.push({
        start: node.getStart(),
        end: node.end,
        text: isChild ? '' : 'null',
      });
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(root);
  return edits;
}
