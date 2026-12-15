import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GENERATED_PATH,
  collectHelpLinks,
  docPublicPath,
  headingAnchors,
  helpLinkFailures,
  parseFrontMatter,
  renderHelpLinksModule,
} from './generate-help-links.mjs';

function fixture(pages, guides) {
  const root = mkdtempSync(join(tmpdir(), 'riviamigo-help-links-'));
  const write = (path, content) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write('config/help-pages.json', JSON.stringify({ pages: pages.map((id) => ({ id, where: id })) }));
  for (const [path, content] of Object.entries(guides)) write(path, content);
  return { root, write };
}

const guide = (frontMatter, body = '# Title\n') => `---\n${frontMatter}\n---\n\n${body}`;

test('parses front matter and leaves the body', () => {
  const { data, body } = parseFrontMatter('---\ntitle: A\napp_page:\n  - x\n  - y\n---\n\n# Hi\n');
  assert.deepEqual(data, { title: 'A', app_page: ['x', 'y'] });
  assert.equal(body.trim(), '# Hi');
  assert.deepEqual(parseFrontMatter('# No front matter\n').data, {});
});

test('resolves public paths from slugs and file paths like Docusaurus', () => {
  assert.equal(docPublicPath('guides/phantom-drain.md', '/using-riviamigo/phantom-drain/'), '/using-riviamigo/phantom-drain/');
  assert.equal(docPublicPath('guides/x.md', '/a/b'), '/a/b/');
  assert.equal(docPublicPath('guides/x.md', 'relative'), '/guides/relative/');
  assert.equal(docPublicPath('index.md', '/'), '/');
  assert.equal(docPublicPath('guides/themes.md'), '/guides/themes/');
  assert.equal(docPublicPath('guides/README.md'), '/guides/');
  assert.equal(docPublicPath('index.md'), '/');
  assert.equal(docPublicPath('guides/guides.md'), '/guides/');
  assert.equal(docPublicPath('guides/01-first.md'), '/guides/first/');
  assert.equal(docPublicPath('reference.md', '  '), '/reference/');
});

test('slugs headings, skipping code fences and numbering duplicates', () => {
  const anchors = headingAnchors([
    '# Title',
    '## Move, resize, and remove widgets',
    '## The `Edit` [button](./x.md)',
    '## Repeat',
    '## Repeat',
    '```md',
    '## Not a heading',
    '```',
    '### Custom {#custom-id}',
    '## Café au lait',
  ].join('\n'));
  for (const anchor of [
    'title',
    'move-resize-and-remove-widgets',
    'the-edit-button',
    'repeat',
    'repeat-1',
    'custom-id',
    'café-au-lait',
  ]) {
    assert.ok(anchors.has(anchor), `missing ${anchor}`);
  }
  assert.ok(!anchors.has('not-a-heading'));
});

test('collects scalar, list, shared-anchor, and per-id anchor declarations', () => {
  const { root } = fixture(['one', 'two', 'three.a', 'three.b'], {
    'docs/guides/one.md': guide('slug: /using/one/\napp_page: one\napp_anchor: details', '# One\n\n## Details\n'),
    'docs/guides/two.md': guide('app_page: two'),
    'docs/guides/three.md': guide('slug: relative-three\napp_page:\n  - three.a#first\n  - three.b', '# Three\n\n## First\n\n## Second\n'),
  });
  const { links, failures } = collectHelpLinks(root);
  assert.deepEqual(failures, []);
  assert.deepEqual(links.get('one'), { path: '/using/one/', anchor: 'details' });
  assert.deepEqual(links.get('two'), { path: '/guides/two/' });
  assert.deepEqual(links.get('three.a'), { path: '/guides/relative-three/', anchor: 'first' });
  assert.deepEqual(links.get('three.b'), { path: '/guides/relative-three/' });
});

test('fails for an app_page id that is not a known app page', () => {
  const { root } = fixture(['known'], {
    'docs/a.md': guide('app_page: known'),
    'docs/b.md': guide('app_page: nonsense'),
  });
  assert.match(collectHelpLinks(root).failures.join('\n'), /docs\/b\.md: app_page "nonsense" is not a known app page/);
});

test('fails for a known app page with no guide', () => {
  const { root } = fixture(['known', 'orphan'], { 'docs/a.md': guide('app_page: known') });
  assert.match(collectHelpLinks(root).failures.join('\n'), /app page "orphan" has no guide/);
});

test('fails for an anchor that is not a heading in the guide', () => {
  const { root } = fixture(['known'], {
    'docs/a.md': guide('app_page: known\napp_anchor: missing-heading', '# A\n\n## Present\n'),
  });
  const failures = collectHelpLinks(root).failures.join('\n');
  assert.match(failures, /app_anchor "missing-heading" for "known" does not match a heading/);
  assert.doesNotMatch(failures, /has no guide/);
});

test('fails when two guides claim one app page, and on malformed values', () => {
  const { root } = fixture(['known'], {
    'docs/a.md': guide('app_page: known'),
    'docs/b.md': guide('app_page: known'),
    'docs/c.md': guide('app_page:\n  - 5\n  - ""'),
    'docs/d.md': guide('app_page: known#a#b'),
    'docs/e.md': guide('app_page: [unterminated'),
  });
  const failures = collectHelpLinks(root).failures.join('\n');
  assert.match(failures, /declared by both docs\/a\.md and docs\/b\.md/);
  assert.match(failures, /docs\/c\.md: app_page entries must be non-empty strings/);
  assert.match(failures, /docs\/d\.md: app_page entry "known#a#b" has more than one "#"/);
  assert.match(failures, /docs\/e\.md: front matter is not valid YAML/);
});

test('fails for a missing registry or an invalid registry id', () => {
  const { root } = fixture(['Bad Id', 'ok', 'ok'], {});
  const failures = collectHelpLinks(root).failures.join('\n');
  assert.match(failures, /invalid app page id/);
  assert.match(failures, /lists app page "ok" more than once/);
});

test('fails when the registry file is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'riviamigo-help-links-'));
  assert.match(collectHelpLinks(root).failures.join('\n'), /missing config\/help-pages\.json/);
});

test('reports a stale generated file and accepts a current one', () => {
  const { root, write } = fixture(['known'], { 'docs/a.md': guide('slug: /a/\napp_page: known') });
  assert.match(helpLinkFailures(root).join('\n'), /helpLinks\.ts is stale/);

  const { ids, links } = collectHelpLinks(root);
  write(GENERATED_PATH, renderHelpLinksModule(ids, links));
  assert.deepEqual(helpLinkFailures(root), []);

  write('docs/a.md', guide('slug: /renamed/\napp_page: known'));
  assert.match(helpLinkFailures(root).join('\n'), /helpLinks\.ts is stale/);
});

test('renders a stable module with a typed id union source', () => {
  const module = renderHelpLinksModule(['a', 'b.c'], new Map([
    ['a', { path: '/x/' }],
    ['b.c', { path: '/y/', anchor: 'z' }],
  ]));
  assert.match(module, /^ {2}a: \{ path: '\/x\/' \},$/m);
  assert.match(module, /^ {2}'b\.c': \{ path: '\/y\/', anchor: 'z' \},$/m);
  assert.match(module, /export type HelpPageId = keyof typeof HELP_LINKS;/);
});

test('the checked-in registry, guides, and generated map agree', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(helpLinkFailures(root), []);
  assert.match(readFileSync(join(root, GENERATED_PATH), 'utf8'), /HELP_LINKS/);
});
