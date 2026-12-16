import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Outlet, RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter, useNavigate } from '@tanstack/react-router';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';

// Like the real page: a successful save cleans the draft (so the guard
// unmounts) and leaves edit mode with a same-path navigation, all before the
// prompt calls proceed().
function Page() {
  const [dirty, setDirty] = React.useState(true);
  const navigate = useNavigate();
  return (
    <div>
      <h1>Dashboard page</h1>
      <Link to={'/other' as never}>Battery link</Link>
      {dirty ? (
        <DashboardLeaveGuard
          onSave={async () => {
            setDirty(false);
            await navigate({ to: '/' as never, search: {} as never });
            return true;
          }}
        />
      ) : null}
    </div>
  );
}

describe('DashboardLeaveGuard on the real page sequence', () => {
  it('still navigates after Save cleans the draft and unmounts the guard', async () => {
    window.history.replaceState(null, '', '/?edit=1');
    const rootRoute = createRootRoute({ component: Outlet });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({ getParentRoute: () => rootRoute, path: '/', component: Page }),
        createRoute({ getParentRoute: () => rootRoute, path: '/other', component: () => <h1>Other page</h1> }),
      ]),
      history: createBrowserHistory(),
    });
    render(<RouterProvider router={router} />);
    await screen.findByRole('heading', { name: 'Dashboard page' });

    await userEvent.click(screen.getByRole('link', { name: 'Battery link' }));
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/other'));
    expect(await screen.findByRole('heading', { name: 'Other page' })).toBeInTheDocument();
  });
});
