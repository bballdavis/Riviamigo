import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_THEMES } from '@riviamigo/themes';
import { contrastRatio, formatRgba, mixRgba, parseRgba } from '@riviamigo/ui/lib/color';
import { readableAccentText } from '../../../../packages/ui/src/lib/themeRuntime';
import { DataTable, TABLE_CATALOG, getTablePreview } from '@riviamigo/ui/tables';

function header(name: string) {
  return screen.getByRole('columnheader', { name });
}

/** The visible name, and the arrow's wrapper, of one header. */
function parts(name: string) {
  const cell = header(name);
  const label = cell.querySelector('[data-bold-label] > span') as HTMLElement;
  const arrow = cell.querySelector('svg.lucide-chevron-up, svg.lucide-chevron-down, svg.lucide-chevrons-up-down')!;
  return { cell, label, arrow: arrow.parentElement! };
}

describe('sorted column header', () => {
  it.each(TABLE_CATALOG.map((table) => [table.id, table] as const))(
    'reserves the bold width of every sortable column of %s',
    (id, table) => {
      const preview = getTablePreview(id);
      const { container } = render(<DataTable data={preview.rows} columns={preview.columns} />);
      const names = [...container.querySelectorAll<HTMLElement>('[data-bold-label]')].map((element) => {
        // The reserved copy is the visible name, and is not repeated in the page.
        expect(element.dataset.boldLabel).toBe(element.textContent);
        return element.dataset.boldLabel;
      });
      expect(names).toHaveLength(table.columns.filter((column) => column.sort).length);
    },
  );

  it('marks the default sort and moves with the sort', () => {
    const preview = getTablePreview('charging-sessions');
    function Table() {
      const [sorting, setSorting] = React.useState([{ id: 'started_at', desc: true }]);
      return <DataTable data={preview.rows} columns={preview.columns} sorting={sorting} onSortingChange={setSorting} />;
    }
    render(<Table />);

    let date = parts('Date / Time');
    expect(date.cell).toHaveAttribute('data-sorted', 'desc');
    expect(date.cell).toHaveAttribute('aria-sort', 'descending');
    expect(date.label).toHaveClass('group-data-[sorted]/th:font-bold', 'group-data-[sorted]/th:text-accent-text');
    expect(date.arrow).toHaveClass('text-accent-text');

    let cost = parts('Cost');
    expect(cost.cell).not.toHaveAttribute('data-sorted');
    expect(cost.arrow).toHaveClass('text-fg-tertiary');
    expect(cost.arrow).not.toHaveClass('text-accent-text');

    fireEvent.click(cost.cell);
    date = parts('Date / Time');
    cost = parts('Cost');
    expect(cost.cell).toHaveAttribute('data-sorted', 'desc');
    expect(cost.arrow).toHaveClass('text-accent-text');
    expect(date.cell).not.toHaveAttribute('data-sorted');
    expect(date.cell).not.toHaveAttribute('aria-sort');
    expect(date.arrow).toHaveClass('text-fg-tertiary');

    fireEvent.click(cost.cell);
    expect(header('Cost')).toHaveAttribute('data-sorted', 'asc');
    expect(parts('Cost').arrow.querySelector('svg')).toHaveClass('lucide-chevron-up');
  });

  it('keeps the header styling when there are no rows', () => {
    const preview = getTablePreview('phantom-drain-periods');
    render(<DataTable data={[]} columns={preview.columns} sorting={[{ id: 'period_start', desc: false }]} />);
    expect(header('Start')).toHaveAttribute('data-sorted', 'asc');
  });
});

describe('accent text color', () => {
  const css = readFileSync(resolve(process.cwd(), '../../packages/ui/src/tokens/globals.css'), 'utf8');

  /** The color a token value computes to, for the two forms it takes. */
  function computed(value: string, tokens: Record<string, string>) {
    if (value === 'var(--rm-accent)') return tokens.accent!;
    const share = Number(/var\(--rm-accent\) (\d+)%/.exec(value)?.[1]);
    return formatRgba(mixRgba(parseRgba(tokens['text-primary']!)!, parseRgba(tokens.accent!)!, share / 100));
  }

  const themes = [
    ['classic', 'dark', 0],
    ['classic', 'light', 1],
    ['rad', 'dark', 2],
    ['rad', 'light', 3],
  ] as const;

  it.each(themes)('reads on every %s %s surface, first paint included', (id, mode, block) => {
    const tokens: Record<string, string> = BUILT_IN_THEMES[id].tokens[mode];
    const value = readableAccentText(tokens);
    for (const surface of ['bg-page', 'bg-surface', 'bg-elevated']) {
      expect(contrastRatio(computed(value, tokens), tokens[surface]!)).toBeGreaterThanOrEqual(4.5);
    }
    expect([...css.matchAll(/--rm-accent-text:\s*([^;]+);/g)][block]![1]).toBe(value);
  });

  it('darkens a pale custom accent until it reads', () => {
    const tokens: Record<string, string> = { ...BUILT_IN_THEMES.classic.tokens.light, accent: '#FFF59D' };
    const value = readableAccentText(tokens);
    expect(value).toContain('color-mix');
    expect(contrastRatio(computed(value, tokens), tokens['bg-surface']!)).toBeGreaterThanOrEqual(4.5);
  });
});
