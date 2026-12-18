import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';

// These tests run the real TanStack Router (browser history in jsdom) so the
// blocking, the Back handling, and the `beforeunload` registration are the
// router's own, not a mock's.

let dirty = true;
let onSave: () => Promise<boolean>;

function Page() {
  return (
    <div>
      <h1>Dashboard page</h1>
      <Link to={'/other' as never}>Battery link</Link>
      {dirty ? <DashboardLeaveGuard onSave={() => onSave()} /> : null}
    </div>
  );
}

async function renderPage(firstHeading = 'Dashboard page') {
  const rootRoute = createRootRoute({ component: Outlet });
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Page });
  const otherRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/other',
    component: () => <h1>Other page</h1>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, otherRoute]),
    history: createBrowserHistory(),
  });
  const view = render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { name: firstHeading });
  return { router, ...view };
}

const prompt = () => screen.queryByRole('dialog', { name: 'Save your dashboard changes?' });

describe('DashboardLeaveGuard', () => {
  beforeEach(() => {
    dirty = true;
    onSave = vi.fn().mockResolvedValue(true);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  it('asks before a sidebar-style link leaves a dirty dashboard, instead of navigating', async () => {
    const { router } = await renderPage();

    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));

    expect(await screen.findByRole('dialog', { name: 'Save your dashboard changes?' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: 'Dashboard page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    // The safe choice holds focus when the prompt opens.
    expect(screen.getByRole('button', { name: 'Continue editing' })).toHaveFocus();
  });

  it('Continue editing stays on the page and leaves the edits alone', async () => {
    const { router } = await renderPage();
    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByRole('button', { name: 'Continue editing' }));

    await waitFor(() => expect(prompt()).toBeNull());
    expect(router.state.location.pathname).toBe('/');
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Dashboard page' })).toBeInTheDocument();
  });

  it('Escape means Continue editing', async () => {
    const { router } = await renderPage();
    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(prompt()).toBeNull());
    expect(router.state.location.pathname).toBe('/');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('Discard navigates without saving', async () => {
    const { router } = await renderPage();
    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));

    expect(await screen.findByRole('heading', { name: 'Other page' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/other');
    expect(onSave).not.toHaveBeenCalled();
    expect(prompt()).toBeNull();
  });

  it('Save saves, then navigates', async () => {
    const { router } = await renderPage();
    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('heading', { name: 'Other page' })).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/other');
  });

  it('stays on the page when the save fails', async () => {
    onSave = vi.fn().mockResolvedValue(false);
    const { router } = await renderPage();
    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(prompt()).toBeNull());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: 'Dashboard page' })).toBeInTheDocument();
  });

  it('navigates with no prompt when there are no unsaved edits', async () => {
    dirty = false;
    const { router } = await renderPage();

    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));

    expect(await screen.findByRole('heading', { name: 'Other page' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/other');
    expect(prompt()).toBeNull();
  });

  it('asks before browser Back leaves a dirty dashboard', async () => {
    window.history.replaceState(null, '', '/other');
    const { router } = await renderPage('Other page');
    await act(async () => { await router.navigate({ to: '/' }); });
    await screen.findByRole('heading', { name: 'Dashboard page' });

    act(() => { window.history.back(); });

    expect(await screen.findByRole('dialog', { name: 'Save your dashboard changes?' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');

    await userEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    await waitFor(() => expect(prompt()).toBeNull());
    expect(router.state.location.pathname).toBe('/');
  });

  it('turns on the native beforeunload warning only while edits are unsaved', async () => {
    dirty = false;
    const { unmount } = await renderPage();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    unmount();

    dirty = true;
    await renderPage();
    const unsaved = new Event('beforeunload', { cancelable: true });
    act(() => { window.dispatchEvent(unsaved); });
    expect(unsaved.defaultPrevented).toBe(true);
  });
});
