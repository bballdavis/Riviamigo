#!/usr/bin/env node

// Generates apps/web/src/generated/settingsSearchIndex.ts: the Settings search
// index, built from the `settingsTarget(...)` and `defineSettingsTargets(...)`
// declarations that sit next to the controls they describe. The controls are
// the source of truth, so a new setting cannot be left out of search by
// forgetting a second, hand-kept list.
//
//   pnpm settings:index             regenerate the index
//   pnpm settings:index -- --check  fail when the index is stale or a control is not searchable
//
// The same check enforces coverage: inside the Settings section files, every
// form control must sit inside an element that carries a settings target, or
// opt out with `data-settings-search="skip"` and a comment saying why. See
// "Making a setting searchable" in docs/contributing.md.
//
// Source is read with the TypeScript-ESLint parser (the TypeScript compiler
// behind `pnpm lint`); declarations must be literals, because nothing is run.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@typescript-eslint/parser';

export const GENERATED_PATH = 'apps/web/src/generated/settingsSearchIndex.ts';
const WEB_SOURCE = 'apps/web/src';
const SECTIONS_FILE = `${WEB_SOURCE}/features/settings/settingsSections.ts`;
const TYPES_FILE = `${WEB_SOURCE}/features/settings/search/settingsSearchTypes.ts`;
/** The Settings page; section files are the ones it reaches inside the directories that hold settings targets. */
const PAGE_FILE = `${WEB_SOURCE}/features/settings/SettingsPage.tsx`;
const ANCHOR_ATTRIBUTE = 'data-settings-anchor';
const OPT_OUT_ATTRIBUTE = 'data-settings-search';
/** Sections whose anchor prefix is not their id. */
const PREFIX_OVERRIDES = { authentication: 'auth-' };
/** Form controls that must be searchable: shared primitives (packages/ui) and native elements. */
const CONTROL_NAMES = new Set([
  'Switch',
  'Input',
  'Textarea',
  'Select',
  'SelectPicker',
  'Checkbox',
  'RadioGroup',
  'SegmentedControl',
  'ColorPicker',
  'ChartPicker',
  'input',
  'select',
  'textarea',
]);
const SOURCE_MARKERS = ['settingsTarget', 'defineSettingsTargets', ANCHOR_ATTRIBUTE, OPT_OUT_ATTRIBUTE];
const META_KEYS = new Set(['label', 'description', 'keywords', 'requires', 'reveal', 'fallback', 'also']);
const ALIAS_KEYS = new Set([...META_KEYS, 'id']);
const HOW_TO_FIX = 'see "Making a setting searchable" in docs/contributing.md';

function sectionPrefix(sectionId) {
  return PREFIX_OVERRIDES[sectionId] ?? `${sectionId}-`;
}

// ---------------------------------------------------------------- source files

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '__tests__', 'test', 'generated']);

function sourceFiles(root, relativeDir) {
  const absolute = join(root, relativeDir);
  if (!existsSync(absolute)) return [];
  const found = [];
  for (const name of readdirSync(absolute).sort()) {
    const relative = posix.join(relativeDir, name);
    if (statSync(join(root, relative)).isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(name)) found.push(...sourceFiles(root, relative));
    } else if (/\.tsx?$/.test(name) && !/\.(?:test|stories|d)\.tsx?$/.test(name)) {
      found.push(relative);
    }
  }
  return found;
}

function createReader(root) {
  const sources = new Map();
  const parsed = new Map();
  const read = (file) => {
    if (!sources.has(file)) sources.set(file, readFileSync(join(root, file), 'utf8'));
    return sources.get(file);
  };
  const ast = (file) => {
    if (!parsed.has(file)) {
      try {
        parsed.set(file, {
          ast: parse(read(file), { jsx: true, loc: true, range: true, comment: true, filePath: file }),
        });
      } catch (error) {
        parsed.set(file, { failure: `${file}: could not be parsed (${String(error.message).split('\n')[0]})` });
      }
    }
    return parsed.get(file);
  };
  return { read, ast };
}

// -------------------------------------------------------------------- AST help

const SKIPPED_KEYS = new Set(['parent', 'loc', 'range', 'tokens', 'comments']);

/** Depth-first walk. `visit(node, ancestors)` returns false to skip the node's children. */
function walk(node, visit, ancestors = []) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, ancestors) === false) return;
  ancestors.push(node);
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) continue;
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit, ancestors));
    else if (value && typeof value === 'object') walk(value, visit, ancestors);
  }
  ancestors.pop();
}

/** The string a literal expression spells, or undefined when it is not one a generator can read. */
function staticString(node) {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  return undefined;
}

function propertyKey(property) {
  if (property.type !== 'Property' || property.computed) return undefined;
  if (property.key.type === 'Identifier') return property.key.name;
  return staticString(property.key);
}

function attributeName(attribute) {
  return attribute.type === 'JSXAttribute' && attribute.name.type === 'JSXIdentifier' ? attribute.name.name : undefined;
}

/** String literals a JSX attribute value can take: `"x"`, `{'x'}`, or either branch of `{cond ? 'x' : 'y'}`. */
function attributeLiterals(attribute) {
  const literals = [];
  const collect = (node) => {
    if (!node) return;
    if (node.type === 'JSXExpressionContainer') collect(node.expression);
    else if (node.type === 'ConditionalExpression') {
      collect(node.consequent);
      collect(node.alternate);
    } else {
      const value = staticString(node);
      if (value !== undefined) literals.push(value);
    }
  };
  collect(attribute.value);
  return literals;
}

const at = (file, node) => `${file}:${node.loc.start.line}`;

// --------------------------------------------------------------------- unions

/** The members of `export type Name = 'a' | 'b'`. */
function readStringUnion(reader, file, typeName, failures) {
  const entry = reader.ast(file);
  if (!entry.ast) {
    failures.push(entry.failure);
    return [];
  }
  const values = [];
  walk(entry.ast, (node) => {
    if (node.type !== 'TSTypeAliasDeclaration' || node.id.name !== typeName) return;
    const members = node.typeAnnotation.type === 'TSUnionType' ? node.typeAnnotation.types : [node.typeAnnotation];
    for (const member of members) {
      if (member.type === 'TSLiteralType' && typeof member.literal.value === 'string') values.push(member.literal.value);
    }
    return false;
  });
  if (values.length === 0) failures.push(`${file}: could not read the \`${typeName}\` union of string literals`);
  return values;
}

// ----------------------------------------------------------------- declarations

function readStringList(node, where, failures) {
  if (!node || node.type !== 'ArrayExpression') {
    failures.push(`${where}: keywords must be an array literal of strings`);
    return [];
  }
  const items = [];
  for (const element of node.elements) {
    const value = staticString(element);
    if (value === undefined) failures.push(`${where}: keywords must be string literals (nothing is evaluated)`);
    else items.push(value);
  }
  return items;
}

/** Read one metadata object literal. Everything must be a literal: the generator never runs code. */
function readMeta(objectNode, where, allowedKeys, failures) {
  const meta = {};
  if (!objectNode || objectNode.type !== 'ObjectExpression') {
    failures.push(`${where}: expected an object literal of search metadata (label, keywords, ...)`);
    return meta;
  }
  for (const property of objectNode.properties) {
    const key = propertyKey(property);
    if (key === undefined) {
      failures.push(`${where}: search metadata must use plain keys with literal values (no spreads or computed keys)`);
      continue;
    }
    if (!allowedKeys.has(key)) {
      failures.push(`${where}: unknown search metadata key "${key}"`);
      continue;
    }
    if (key === 'keywords') {
      meta.keywords = readStringList(property.value, where, failures);
    } else if (key === 'also') {
      if (property.value.type !== 'ArrayExpression') {
        failures.push(`${where}: "also" must be an array literal of objects`);
        continue;
      }
      meta.also = property.value.elements.map((element) => readMeta(element, `${where} (also)`, ALIAS_KEYS, failures));
    } else {
      const value = staticString(property.value);
      if (value === undefined) failures.push(`${where}: "${key}" must be a string literal (nothing is evaluated)`);
      else meta[key] = value;
    }
  }
  return meta;
}

/** Declarations, literal anchors and string literals in one parsed file. */
function analyzeFile(reader, file) {
  const result = { declarations: [], anchorLiterals: [], literals: new Set(), failures: [], hasJsxAnchor: false };
  const entry = reader.ast(file);
  if (!entry.ast) {
    result.failures.push(entry.failure);
    return result;
  }
  walk(entry.ast, (node) => {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      if (node.callee.name === 'settingsTarget') {
        const where = at(file, node);
        const anchorId = staticString(node.arguments[0]);
        if (anchorId === undefined || node.arguments[1]?.type !== 'ObjectExpression') {
          result.failures.push(`${where}: settingsTarget() needs a string-literal anchor id and an object literal of metadata`);
        } else {
          result.declarations.push({ anchorId, meta: readMeta(node.arguments[1], where, META_KEYS, result.failures), file, line: node.loc.start.line, form: 'inline' });
        }
        return false;
      }
      if (node.callee.name === 'defineSettingsTargets') {
        const where = at(file, node);
        const table = node.arguments[0];
        if (table?.type !== 'ObjectExpression') {
          result.failures.push(`${where}: defineSettingsTargets() needs an object literal keyed by anchor id`);
          return false;
        }
        for (const property of table.properties) {
          const anchorId = propertyKey(property);
          if (anchorId === undefined) {
            result.failures.push(`${at(file, property)}: defineSettingsTargets() keys must be string literals`);
            continue;
          }
          result.declarations.push({
            anchorId,
            meta: readMeta(property.value, at(file, property), META_KEYS, result.failures),
            file,
            line: property.loc.start.line,
            form: 'table',
          });
        }
        return false;
      }
    }
    if (node.type === 'JSXAttribute') {
      const name = attributeName(node);
      if (name === ANCHOR_ATTRIBUTE) {
        result.hasJsxAnchor = true;
        for (const value of attributeLiterals(node)) result.anchorLiterals.push({ value, file, line: node.loc.start.line });
      } else if (name === 'anchor') {
        for (const value of attributeLiterals(node)) result.anchorLiterals.push({ value, file, line: node.loc.start.line });
      }
    } else if (node.type === 'Property' && propertyKey(node) === 'anchor') {
      const value = staticString(node.value);
      if (value !== undefined) result.anchorLiterals.push({ value, file, line: node.loc.start.line });
    }
    if (node.type === 'Literal' && typeof node.value === 'string') result.literals.add(node.value);
    else if (node.type === 'TemplateLiteral' && node.expressions.length === 0) result.literals.add(node.quasis[0].value.cooked);
    return undefined;
  });
  return result;
}

// ------------------------------------------------------------------ section scope

function resolveImport(root, fromFile, specifier) {
  let base;
  if (specifier.startsWith('@/')) base = posix.join(WEB_SOURCE, specifier.slice(2));
  else if (specifier.startsWith('.')) base = posix.join(posix.dirname(fromFile), specifier);
  else return undefined;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (/\.tsx?$/.test(candidate) && existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile()) return candidate;
  }
  return undefined;
}

function importSpecifiers(ast) {
  const specifiers = [];
  walk(ast, (node) => {
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) {
      if (node.importKind !== 'type' && node.exportKind !== 'type') specifiers.push(node.source.value);
    } else if (node.type === 'ImportExpression' && node.source.type === 'Literal') {
      specifiers.push(node.source.value);
    }
  });
  return specifiers;
}

const isTestOrStory = (file) => /\.(?:test|stories)\.tsx?$/.test(file) || /(?:^|\/)__tests__\//.test(file);

/**
 * The Settings section files the coverage guard inspects: every file that
 * declares a settings target or carries `data-settings-anchor`, plus every file
 * the Settings page reaches inside (or below) a directory holding such files.
 */
function sectionScope(root, reader, anchorBearing) {
  const sectionRoots = new Set([...anchorBearing].map((file) => posix.dirname(file)));
  const inRoots = (file) => [...sectionRoots].some((directory) => file === directory || file.startsWith(`${directory}/`));
  const scope = new Set(anchorBearing);
  const queue = existsSync(join(root, PAGE_FILE)) ? [PAGE_FILE] : [];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const file = queue.shift();
    const entry = reader.ast(file);
    if (!entry.ast) continue;
    if (file !== PAGE_FILE || inRoots(file)) scope.add(file);
    for (const specifier of importSpecifiers(entry.ast)) {
      const target = resolveImport(root, file, specifier);
      if (!target || seen.has(target) || isTestOrStory(target) || !inRoots(posix.dirname(target))) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return [...scope].sort();
}

// ------------------------------------------------------------------ control guard

function carriesTarget(attributes, declaredIds) {
  return attributes.some((attribute) => {
    if (attribute.type === 'JSXSpreadAttribute') {
      return attribute.argument.type === 'CallExpression' && attribute.argument.callee.type === 'Identifier' && attribute.argument.callee.name === 'settingsTarget';
    }
    const name = attributeName(attribute);
    if (name === ANCHOR_ATTRIBUTE || name === 'anchor') return true;
    return attributeLiterals(attribute).some((value) => declaredIds.has(value));
  });
}

function optOutAttribute(attributes) {
  return attributes.find((attribute) => attributeName(attribute) === OPT_OUT_ATTRIBUTE);
}

/** Hidden inputs and file pickers hold no setting: a file picker feeds an action (import, restore) that has its own button. */
function nonSettingInput(opening) {
  if (opening.name.name !== 'input') return false;
  const type = opening.attributes.find((attribute) => attributeName(attribute) === 'type');
  return type !== undefined && attributeLiterals(type).some((value) => value === 'hidden' || value === 'file');
}

function controlFailures(reader, file, declaredIds) {
  const failures = [];
  const entry = reader.ast(file);
  if (!entry.ast) return failures;
  const commentLines = new Set();
  for (const comment of entry.ast.comments ?? []) {
    for (let line = comment.loc.start.line; line <= comment.loc.end.line; line += 1) commentLines.add(line);
  }
  walk(entry.ast, (node, ancestors) => {
    if (node.type !== 'JSXOpeningElement' || node.name.type !== 'JSXIdentifier' || !CONTROL_NAMES.has(node.name.name)) return;
    if (nonSettingInput(node)) return;
    const chain = [node, ...ancestors.filter((ancestor) => ancestor.type === 'JSXElement').map((ancestor) => ancestor.openingElement)];
    if (chain.some((opening) => carriesTarget(opening.attributes, declaredIds))) return;
    const skipped = chain.map((opening) => optOutAttribute(opening.attributes)).find(Boolean);
    if (skipped) {
      const [value] = attributeLiterals(skipped);
      if (value !== 'skip') {
        failures.push(`${at(file, skipped)}: ${OPT_OUT_ATTRIBUTE} must be exactly "skip"`);
        return;
      }
      const owner = chain.find((opening) => opening.attributes.includes(skipped));
      const lines = [skipped.loc.start.line, skipped.loc.start.line - 1, owner.loc.start.line, owner.loc.start.line - 1];
      if (!lines.some((line) => commentLines.has(line))) {
        failures.push(`${at(file, skipped)}: ${OPT_OUT_ATTRIBUTE}="skip" needs a comment on the same or the previous line saying why this control is not searchable`);
      }
      return;
    }
    failures.push(
      `${at(file, node)}: <${node.name.name}> is not searchable. Spread {...settingsTarget('<section>-<name>', { label, keywords })} onto it or the element that wraps it, `
        + `or mark it ${OPT_OUT_ATTRIBUTE}="skip" with a comment saying why (${HOW_TO_FIX}).`,
    );
  });
  return failures;
}

// ---------------------------------------------------------------------- collect

function entryFields(metaSource, id, anchorId, sectionId) {
  const meta = metaSource;
  return {
    id,
    sectionId,
    label: meta.label,
    ...(meta.description !== undefined ? { description: meta.description } : {}),
    keywords: meta.keywords ?? [],
    anchorId,
    ...(meta.requires ? { requires: meta.requires } : {}),
    ...(meta.reveal ? { reveal: meta.reveal } : {}),
    ...(meta.fallback ? { fallbackAnchorId: meta.fallback } : {}),
  };
}

/**
 * Read every declaration under apps/web/src and check the Settings contract.
 * Returns the index entries (sorted) and every violation found.
 */
export function collectSettingsSearchIndex(root) {
  const failures = [];
  const reader = createReader(root);
  const sections = readStringUnion(reader, SECTIONS_FILE, 'SettingsSection', failures);
  const requirements = readStringUnion(reader, TYPES_FILE, 'SettingsRequirement', failures);

  const analyses = new Map();
  for (const file of sourceFiles(root, WEB_SOURCE)) {
    if (SOURCE_MARKERS.some((marker) => reader.read(file).includes(marker))) analyses.set(file, analyzeFile(reader, file));
  }
  for (const analysis of analyses.values()) failures.push(...analysis.failures);

  const declarations = [];
  const anchorBearing = new Set();
  for (const [file, analysis] of analyses) {
    declarations.push(...analysis.declarations);
    if (analysis.declarations.length > 0 || analysis.hasJsxAnchor) anchorBearing.add(file);
  }
  const scope = sectionScope(root, reader, anchorBearing);
  for (const file of scope) {
    if (!analyses.has(file)) analyses.set(file, analyzeFile(reader, file));
  }

  const sectionFor = (id, where) => {
    const sectionId = sections.find((section) => id.startsWith(sectionPrefix(section)));
    if (!sectionId) {
      failures.push(`${where}: "${id}" does not start with a section prefix (${sections.map(sectionPrefix).join(', ')})`);
    }
    return sectionId;
  };

  const anchors = new Map();
  const ids = new Map();
  const entries = [];
  const addEntry = (id, anchorId, meta, declaration, sectionId, label) => {
    const where = `${declaration.file}:${declaration.line}`;
    if (typeof meta.label !== 'string' || meta.label.trim() === '') failures.push(`${where}: "${label}" needs a non-empty label`);
    if (!Array.isArray(meta.keywords) || meta.keywords.length === 0 || meta.keywords.some((keyword) => keyword.trim() === '')) {
      failures.push(`${where}: "${label}" needs at least one non-empty keyword`);
    }
    if (meta.requires !== undefined && !requirements.includes(meta.requires)) {
      failures.push(`${where}: "${label}" requires "${meta.requires}", which is not one of ${requirements.join(', ')}`);
    }
    if (ids.has(id)) failures.push(`${where}: search id "${id}" is also declared at ${ids.get(id)}`);
    ids.set(id, where);
    entries.push(entryFields(meta, id, anchorId, sectionId));
  };

  for (const declaration of declarations) {
    const where = `${declaration.file}:${declaration.line}`;
    const { anchorId, meta } = declaration;
    if (anchors.has(anchorId)) {
      failures.push(`${where}: anchor "${anchorId}" is also declared at ${anchors.get(anchorId).where}`);
      continue;
    }
    const sectionId = sectionFor(anchorId, where);
    anchors.set(anchorId, { where, sectionId });
    if (!sectionId) continue;
    addEntry(anchorId, anchorId, meta, declaration, sectionId, anchorId);
    for (const alias of meta.also ?? []) {
      if (typeof alias.id !== 'string') {
        failures.push(`${where}: every "also" entry needs an id`);
        continue;
      }
      if (!alias.id.startsWith(sectionPrefix(sectionId))) {
        failures.push(`${where}: "also" id "${alias.id}" must start with "${sectionPrefix(sectionId)}"`);
      }
      addEntry(alias.id, anchorId, alias, declaration, sectionId, alias.id);
    }
  }

  // reveal and fallback anchors must exist in the same section
  for (const declaration of declarations) {
    const own = anchors.get(declaration.anchorId);
    if (!own?.sectionId) continue;
    const references = [declaration.meta, ...(declaration.meta.also ?? [])].flatMap((meta) => [meta.reveal, meta.fallback]).filter(Boolean);
    for (const reference of references) {
      if (anchors.get(reference)?.sectionId !== own.sectionId) {
        failures.push(`${declaration.file}:${declaration.line}: "${reference}" (reveal or fallback of "${declaration.anchorId}") is not a declared anchor in the "${own.sectionId}" section`);
      }
    }
  }

  // anchors written in JSX or props must be declared; table declarations must be used
  const literals = new Set();
  for (const file of scope) for (const value of analyses.get(file).literals) literals.add(value);
  for (const file of scope) {
    for (const literal of analyses.get(file).anchorLiterals) {
      if (!anchors.has(literal.value)) {
        failures.push(`${literal.file}:${literal.line}: anchor "${literal.value}" has no search declaration. Add settingsTarget() or defineSettingsTargets() metadata for it (${HOW_TO_FIX}).`);
      }
    }
  }
  for (const declaration of declarations) {
    if (declaration.form === 'table' && !literals.has(declaration.anchorId)) {
      failures.push(`${declaration.file}:${declaration.line}: "${declaration.anchorId}" is declared but no Settings section file uses it as an anchor`);
    }
  }

  const declaredIds = new Set(anchors.keys());
  for (const file of scope) failures.push(...controlFailures(reader, file, declaredIds));

  const order = new Map(sections.map((section, index) => [section, index]));
  entries.sort((a, b) => order.get(a.sectionId) - order.get(b.sectionId) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { entries, failures, scope };
}

// ----------------------------------------------------------------------- render

function quote(value) {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n')}'`;
}

/** The generated TypeScript module for the collected entries. */
export function renderSettingsSearchIndexModule(entries) {
  // One entry per line keeps the generated module short and its diffs per setting.
  const lines = entries.map((item) => {
    const fields = [
      `id: ${quote(item.id)}`,
      `sectionId: ${quote(item.sectionId)}`,
      `label: ${quote(item.label)}`,
      ...(item.description !== undefined ? [`description: ${quote(item.description)}`] : []),
      `keywords: [${item.keywords.map(quote).join(', ')}]`,
      `anchorId: ${quote(item.anchorId)}`,
      ...(item.requires ? [`requires: ${quote(item.requires)}`] : []),
      ...(item.reveal ? [`reveal: ${quote(item.reveal)}`] : []),
      ...(item.fallbackAnchorId ? [`fallbackAnchorId: ${quote(item.fallbackAnchorId)}`] : []),
    ];
    return `  { ${fields.join(', ')} },`;
  });
  return [
    '// Generated by scripts/generate-settings-search-index.mjs from the settingsTarget() declarations in the Settings sections.',
    '// Do not edit by hand; run `pnpm settings:index` after adding or changing a settings control.',
    '',
    "import type { SettingsSearchEntry } from '../features/settings/search/settingsSearchTypes';",
    '',
    'export const GENERATED_SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [',
    ...lines,
    '];',
    '',
  ].join('\n');
}

/** Every reason `docs:check` should fail for Settings search: contract violations and a stale generated file. */
export function settingsSearchIndexFailures(root) {
  const { entries, failures } = collectSettingsSearchIndex(root);
  if (failures.length > 0) return failures;
  const generated = join(root, GENERATED_PATH);
  if (!existsSync(generated) || readFileSync(generated, 'utf8') !== renderSettingsSearchIndexModule(entries)) {
    return [`${GENERATED_PATH} is stale; run \`pnpm settings:index\` and commit the result`];
  }
  return [];
}

function main(root) {
  const report = (failures) => console.error(failures.map((failure) => `settings index: ${failure}`).join('\n'));
  if (process.argv.includes('--check')) {
    const failures = settingsSearchIndexFailures(root);
    if (failures.length > 0) {
      report(failures);
      process.exit(1);
    }
    console.log('settings search index is in sync with the Settings controls');
    return;
  }
  const { entries, failures } = collectSettingsSearchIndex(root);
  if (failures.length > 0) {
    report(failures);
    process.exit(1);
  }
  const target = join(root, GENERATED_PATH);
  mkdirSync(dirname(target), { recursive: true });
  const next = renderSettingsSearchIndexModule(entries);
  if (existsSync(target) && readFileSync(target, 'utf8') === next) {
    console.log(`${GENERATED_PATH} is already up to date`);
    return;
  }
  writeFileSync(target, next);
  console.log(`wrote ${GENERATED_PATH} (${entries.length} entries)`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  main(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
}
