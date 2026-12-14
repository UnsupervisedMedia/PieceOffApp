// esbuild emits function-scoped var and shortens unused bindings. Normalize
// only those generator details, then apply the same rules as the fleet scanner.
// Complexity and control-flow findings must be repaired in authored source.
import { Linter } from 'eslint';
import eslintLegacy from 'eslint/use-at-your-own-risk';
const { LegacyESLint: ESLint } = eslintLegacy;
import { readFileSync, writeFileSync } from 'node:fs';

function inspect(source) {
  let code;
  const parser = new Linter({ configType: 'eslintrc' });
  parser.defineRule('capture', { create(context) { return { Program() { code = context.getSourceCode(); } }; } });
  const messages = parser.verify(source, { parserOptions: { ecmaVersion: 2022, sourceType: 'module' }, rules: { capture: 'error' } });
  if (!code) {throw new Error(JSON.stringify(messages));}
  return code;
}

export function normalizeBindings(source, messages) {
  const code = inspect(source);
  const edits = new Map();
  const add = (start, end, value) => edits.set(`${start}:${end}`, { start, end, value });
  const used = new Set(code.ast.tokens.filter((t) => t.type === 'Identifier').map((t) => t.value));
  for (const m of messages) {
    const at = code.getIndexFromLoc({ line: m.line, column: m.column - 1 });
    if (m.ruleId === 'no-var') {
      const node = code.ast.body.find((n) => n.type === 'VariableDeclaration' && n.range[0] === at);
      // The remaining vars are module bindings referenced by earlier function
      // declarations. No branch or loop binding is changed to block scope.
      if (!node || node.declarations.some((d) => d.id.type !== 'Identifier' || !d.init)) {
        throw new Error('Unexpected generated var shape');
      }
      for (const d of node.declarations) {
        const binding = code.scopeManager.scopes.flatMap((s) => s.variables)
          .find((v) => v.identifiers.includes(d.id));
        for (const ref of binding?.references ?? []) {
          if (ref.identifier.range[0] >= at) {continue;}
          let parent = ref.identifier.parent;
          while (parent && !['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(parent.type)) {
            parent = parent.parent;
          }
          if (!parent) {throw new Error('Generated binding read before module initialization');}
        }
      }
      add(at, at + 3, 'let');
    }
    if (m.ruleId === '@typescript-eslint/no-unused-vars' || m.ruleId === '@typescript-eslint/no-shadow') {
      const variable = code.scopeManager.scopes.flatMap((s) => s.variables)
        .find((v) => v.identifiers.some((id) => id.range[0] === at));
      if (!variable) {throw new Error('Cannot resolve unused generated binding');}
      let name = m.ruleId === '@typescript-eslint/no-unused-vars' ? `_${variable.name}` : `generatedBinding${at}`;
      while (used.has(name)) {name = `_${name}`;}
      used.add(name);
      for (const id of [...variable.identifiers, ...variable.references.map((r) => r.identifier)]) {
        // esbuild's minifier spells object binding properties explicitly.
        if (id.parent?.type === 'Property' && id.parent.shorthand) {throw new Error('Unexpected shorthand binding');}
        add(id.range[0], id.range[1], name);
      }
    }
    if (m.ruleId === 'no-return-await') {
      let node = code.getNodeByRangeIndex(at);
      while (node && node.type !== 'ReturnStatement') {node = node.parent;}
      if (!node || node.argument?.type !== 'AwaitExpression' || node.parent.type !== 'BlockStatement') {
        throw new Error('Unexpected generated return-await');
      }
      const name = `awaitedResult${at}`;
      if (used.has(name)) {throw new Error('Generated result name collision');}
      add(node.range[0], node.range[1], `const ${name}=${code.getText(node.argument)};return ${name};`);
    }
    if (m.ruleId === 'no-else-return') {
      const node = code.getNodeByRangeIndex(at);
      if (node.type !== 'BlockStatement') {throw new Error('Unexpected generated else');}
      // esbuild omits trailing semicolons; restore one so ESLint can safely
      // remove else even when a declaration follows on the same line.
      add(node.range[1] - 1, node.range[1] - 1, ';');
    }
    if (m.ruleId === 'default-case') {
      const node = code.getNodeByRangeIndex(at);
      if (node.type !== 'SwitchStatement') {throw new Error('Unexpected switch diagnostic');}
      add(node.range[1] - 1, node.range[1] - 1, ';default: break;');
    }
  }
  for (const e of [...edits.values()].sort((a, b) => b.start - a.start)) {
    source = source.slice(0, e.start) + e.value + source.slice(e.end);
  }
  return source;
}

export async function checkOutput(paths) {
  const lint = new ESLint({ overrideConfigFile: new URL('./.eslintrc-quality.json', import.meta.url).pathname,
    useEslintrc: false, ignore: false, fix: true });
  for (const path of paths) {
    let source = readFileSync(path, 'utf8');
    let result;
    for (let pass = 0; pass < 3; pass++) {
      [result] = await lint.lintText(source, { filePath: path });
      source = normalizeBindings(result.output ?? source, result.messages);
      writeFileSync(path, source);
    }
    [result] = await lint.lintText(source, { filePath: path });
    writeFileSync(path, result.output ?? source);
    if (result.messages.length) {
      throw new Error((await lint.loadFormatter('stylish')).format([result]));
    }
  }
}
