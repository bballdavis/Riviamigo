import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceUnnamedRivianRole, rivianRoleWasRefused } from './announceUnnamedRivianRole';

describe('rivianRoleWasRefused', () => {
  it('is true only when Rivian refused and named no role', () => {
    expect(rivianRoleWasRefused({ access_refused: true })).toBe(true);
    expect(rivianRoleWasRefused({ access_refused: true, access: null })).toBe(true);
    expect(rivianRoleWasRefused({ access_refused: true, access: 'driver' })).toBe(false);
    expect(rivianRoleWasRefused({ access_refused: false })).toBe(false);
    expect(rivianRoleWasRefused({})).toBe(false);
  });
});

describe('announceUnnamedRivianRole', () => {
  const heard: CustomEvent[] = [];
  const listener = (event: Event) => heard.push(event as CustomEvent);

  afterEach(() => {
    window.removeEventListener('riviamigo:toast', listener);
    heard.length = 0;
    vi.restoreAllMocks();
  });

  it('emits one info toast with the guide link, and nothing otherwise', () => {
    window.addEventListener('riviamigo:toast', listener);

    announceUnnamedRivianRole({ access: 'owner', access_refused: false });
    announceUnnamedRivianRole({});
    expect(heard).toHaveLength(0);

    announceUnnamedRivianRole({ access_refused: true });
    expect(heard).toHaveLength(1);
    expect(heard[0]?.detail.variant).toBe('info');
    expect(heard[0]?.detail.action.href).toMatch(/\/getting-started\/rivian-account\/#when-rivian-doesnt-report-the-role$/);
  });
});
