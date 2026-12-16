#!/usr/bin/env node

// Generates apps/web/src/generated/helpLinks.ts: for each app page in
// config/help-pages.json, the public docs path (and heading anchor) of the guide
// that declares it with `app_page` front matter. The docs are the source of
// truth, so a renamed slug or heading changes the generated map instead of
// leaving a stale hand-written URL in the app.
//
//   pnpm docs:links           regenerate the map
//   pnpm docs:links -- --check  fail when the map or the guides are out of step

import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const REGISTRY_PATH = 'config/help-pages.json';
export const GENERATED_PATH = 'apps/web/src/generated/helpLinks.ts';
const DOCS_DIRECTORY = 'docs';
const ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** Split a markdown file into parsed YAML front matter and its body. */
export function parseFrontMatter(source) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { data: {}, body: source };
  const parsed = YAML.parse(match[1]);
  return {
    data: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {},
    body: source.slice(match[0].length),
  };
}

/**
 * The public path of a doc relative to the docs route base (Docusaurus
 * `routeBasePath: 'docs'`, `trailingSlash: true`). `relativePath` is the file
 * path inside the docs directory, such as `guides/phantom-drain.md`.
 */
export function docPublicPath(relativePath, slug) {
  const directory = posix.dirname(relativePath) === '.' ? '' : posix.dirname(relativePath);
  if (typeof slug === 'string' && slug.trim()) {
    const trimmed = slug.trim();
    const absolute = trimmed.startsWith('/') ? trimmed : posix.join('/', directory, trimmed);
    return withTrailingSlash(posix.normalize(absolute));
  }
  const segments = relativePath.replace(/\.mdx?$/i, '').split('/');
  const name = segments.pop().replace(/^\d+\s*[-_.]\s*/, '');
  const parent = segments.at(-1);
  const isIndex = /^(?:index|readme)$/i.test(name) || (parent !== undefined && name === parent);
  return withTrailingSlash(`/${[...segments, ...(isIndex ? [] : [name])].join('/')}`);
}

function withTrailingSlash(path) {
  return path.endsWith('/') ? path : `${path}/`;
}

function headingText(raw) {
  return raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*]/g, '')
    .replace(/(^|\W)_+|_+(?=\W|$)/g, '$1')
    .trim();
}

function slugifyHeading(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** Heading slugs in a markdown body, as Docusaurus publishes them (duplicates get `-1`, `-2`). */
export function headingAnchors(body) {
  const anchors = new Set();
  const counts = new Map();
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const explicit = /\s*\{#([^}\s]+)\}\s*$/.exec(heading[1]);
    if (explicit) {
      anchors.add(explicit[1]);
      continue;
    }
    const base = slugifyHeading(headingText(heading[1]));
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return anchors;
}

function markdownFiles(root, relativeDir) {
  const found = [];
  if (!existsSync(join(root, relativeDir))) return found;
  for (const entry of readdirSync(join(root, relativeDir), { withFileTypes: true })) {
    const relative = posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) found.push(...markdownFiles(root, relative));
    else if (entry.isFile() && /\.mdx?$/i.test(entry.name)) found.push(relative);
  }
  return found.sort();
}

function readRegistry(root) {
  const path = join(root, REGISTRY_PATH);
  if (!existsSync(path)) return { ids: [], failures: [`missing ${REGISTRY_PATH}`] };
  const registry = JSON.parse(readFileSync(path, 'utf8'));
  const ids = [];
  const failures = [];
  for (const page of registry.pages ?? []) {
    if (typeof page.id !== 'string' || !ID_PATTERN.test(page.id)) {
      failures.push(`${REGISTRY_PATH} has an invalid app page id: ${JSON.stringify(page.id)}`);
    } else if (ids.includes(page.id)) {
      failures.push(`${REGISTRY_PATH} lists app page "${page.id}" more than once`);
    } else {
      ids.push(page.id);
    }
  }
  return { ids, failures };
}

function declaredEntries(file, data) {
  const failures = [];
  const raw = data.app_page;
  if (raw === undefined || raw === null) return { entries: [], failures };
  const values = Array.isArray(raw) ? raw : [raw];
  const sharedAnchor = data.app_anchor;
  if (sharedAnchor !== undefined && (typeof sharedAnchor !== 'string' || !sharedAnchor.trim())) {
    failures.push(`${file}: app_anchor must be a heading slug string`);
  }
  const entries = [];
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) {
      failures.push(`${file}: app_page entries must be non-empty strings`);
      continue;
    }
    const [id, ownAnchor, ...extra] = value.trim().split('#');
    if (extra.length > 0) {
      failures.push(`${file}: app_page entry "${value}" has more than one "#"`);
      continue;
    }
    const anchor = ownAnchor?.trim() || (typeof sharedAnchor === 'string' ? sharedAnchor.trim() : '');
    entries.push({ id: id.trim(), anchor: anchor || undefined });
  }
  return { entries, failures };
}

/**
 * Read the registry and every guide's `app_page` front matter. Returns the
 * links keyed by app page id and every contract violation found.
 */
export function collectHelpLinks(root) {
  const registry = readRegistry(root);
  const failures = [...registry.failures];
  const known = new Set(registry.ids);
  const claimed = new Map();
  const links = new Map();

  for (const file of markdownFiles(root, DOCS_DIRECTORY)) {
    const source = readFileSync(join(root, file), 'utf8');
    let parsed;
    try {
      parsed = parseFrontMatter(source);
    } catch (error) {
      failures.push(`${file}: front matter is not valid YAML (${error.message.split('\n')[0]})`);
      continue;
    }
    const { entries, failures: entryFailures } = declaredEntries(file, parsed.data);
    failures.push(...entryFailures);
    if (entries.length === 0) continue;

    const path = docPublicPath(file.slice(`${DOCS_DIRECTORY}/`.length), parsed.data.slug);
    const anchors = headingAnchors(parsed.body);
    for (const { id, anchor } of entries) {
      if (!known.has(id)) {
        failures.push(`${file}: app_page "${id}" is not a known app page; add it to ${REGISTRY_PATH} or fix the id`);
        continue;
      }
      if (claimed.has(id)) {
        failures.push(`app page "${id}" is declared by both ${claimed.get(id)} and ${file}`);
        continue;
      }
      claimed.set(id, file);
      if (anchor !== undefined && !anchors.has(anchor)) {
        failures.push(`${file}: app_anchor "${anchor}" for "${id}" does not match a heading in the guide`);
        continue;
      }
      links.set(id, anchor === undefined ? { path } : { path, anchor });
    }
  }

  for (const id of registry.ids) {
    if (!claimed.has(id)) {
      failures.push(`app page "${id}" has no guide; add \`app_page: ${id}\` to the front matter of the guide that explains it`);
    }
  }
  return { ids: registry.ids, links, failures };
}

function quote(value) {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

/** The generated TypeScript module for the collected links. */
export function renderHelpLinksModule(ids, links) {
  const entries = ids
    .filter((id) => links.has(id))
    .map((id) => {
      const { path, anchor } = links.get(id);
      const anchorPart = anchor === undefined ? '' : `, anchor: ${quote(anchor)}`;
      const key = /^[a-z]+$/.test(id) ? id : quote(id);
      return `  ${key}: { path: ${quote(path)}${anchorPart} },`;
    });
  return [
    '// Generated by scripts/generate-help-links.mjs from the `app_page` front matter in docs/.',
    '// Do not edit by hand; run `pnpm docs:links` after changing a guide or config/help-pages.json.',
    '',
    'export interface HelpLink {',
    '  /** Public docs path under the docs base URL, with a trailing slash. */',
    '  readonly path: string;',
    '  /** Heading slug within the guide, when the page maps to one section. */',
    '  readonly anchor?: string;',
    '}',
    '',
    'export const HELP_LINKS = {',
    ...entries,
    '} as const satisfies Record<string, HelpLink>;',
    '',
    'export type HelpPageId = keyof typeof HELP_LINKS;',
    '',
  ].join('\n');
}

/** Every reason `docs:check` should fail for help links: contract violations and a stale generated file. */
export function helpLinkFailures(root) {
  const { ids, links, failures } = collectHelpLinks(root);
  if (failures.length > 0) return failures;
  const generated = join(root, GENERATED_PATH);
  const expected = renderHelpLinksModule(ids, links);
  if (!existsSync(generated) || readFileSync(generated, 'utf8') !== expected) {
    return [`${GENERATED_PATH} is stale; run \`pnpm docs:links\` and commit the result`];
  }
  return [];
}

function main(root) {
  const check = process.argv.includes('--check');
  if (check) {
    const failures = helpLinkFailures(root);
    if (failures.length > 0) {
      console.error(failures.map((failure) => `help links: ${failure}`).join('\n'));
      process.exit(1);
    }
    console.log('help links are in sync with the docs');
    return;
  }
  const { ids, links, failures } = collectHelpLinks(root);
  if (failures.length > 0) {
    console.error(failures.map((failure) => `help links: ${failure}`).join('\n'));
    process.exit(1);
  }
  const target = join(root, GENERATED_PATH);
  mkdirSync(dirname(target), { recursive: true });
  const next = renderHelpLinksModule(ids, links);
  if (existsSync(target) && readFileSync(target, 'utf8') === next) {
    console.log(`${GENERATED_PATH} is already up to date`);
    return;
  }
  writeFileSync(target, next);
  console.log(`wrote ${GENERATED_PATH} (${links.size} app pages)`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  main(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
}
