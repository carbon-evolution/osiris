import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// A button that shows only an icon needs aria-label or title: a screen reader says "button" otherwise (#133).
const SYMBOL_ONLY = /^[\s×✕✖▲▼◀▶+\-–]*$/;

function hasText(node: ts.JsxElement | ts.JsxFragment): boolean {
  return node.children.some(c =>
    ts.isJsxText(c) ? !SYMBOL_ONLY.test(c.text)
      : ts.isJsxExpression(c) ? !!c.expression && !iconOnly(c.expression)
        : ts.isJsxElement(c) || ts.isJsxFragment(c) ? hasText(c)
          : false);
}
function iconOnly(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return iconOnly(e.expression);
  if (ts.isConditionalExpression(e)) return iconOnly(e.whenTrue) && iconOnly(e.whenFalse);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return iconOnly(e.right);
  if (ts.isStringLiteral(e)) return SYMBOL_ONLY.test(e.text);
  return e.kind === ts.SyntaxKind.NullKeyword || ts.isJsxSelfClosingElement(e) || (ts.isJsxElement(e) && !hasText(e));
}

it('every icon button has a name', () => {
  const root = path.join(process.cwd(), 'src');
  const unnamed: string[] = [];
  for (const f of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(n => n.endsWith('.tsx'))) {
    const src = ts.createSourceFile(f, readFileSync(path.join(root, f), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (n: ts.Node): void => {
      if (ts.isJsxElement(n) && /^(motion\.)?button$/.test(n.openingElement.tagName.getText())) {
        const named = n.openingElement.attributes.properties.some(a => a.name && /^(aria-label|title)$/.test(a.name.getText()));
        if (!named && !hasText(n)) unnamed.push(`${f}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  expect(unnamed).toEqual([]);
});
