// Load this module dynamically so unrelated commands don't initialize TypeScript.
import {ts} from 'ts-morph';

export {ts};

export function parse(filepath: string, content: string) {
  return ts.createSourceFile(filepath, content, ts.ScriptTarget.Latest, true);
}

export function findNode<T>(
  node: ts.Node,
  match: (node: ts.Node) => T | undefined,
): T | undefined {
  return (
    match(node) ?? ts.forEachChild(node, (child) => findNode(child, match))
  );
}

export function findNamedImport(
  root: ts.SourceFile,
  source: string,
  name: string,
) {
  for (const statement of root.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== source
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const specifier = bindings.elements.find(
      (item) => (item.propertyName ?? item.name).text === name,
    );
    if (specifier) return specifier;
  }
}

export function getProperty(object: ts.ObjectLiteralExpression, key: string) {
  for (const property of object.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === key
    ) {
      return property.initializer;
    }
  }
}

export type Edit = {start: number; end?: number; text: string};

// Apply edits from the end so offsets still refer to the original source.
export function applyEdits(content: string, edits: readonly Edit[]) {
  for (const {start, end = start, text} of [...edits].sort(
    (a, b) => b.start - a.start,
  )) {
    content = content.slice(0, start) + text + content.slice(end);
  }
  return content;
}
