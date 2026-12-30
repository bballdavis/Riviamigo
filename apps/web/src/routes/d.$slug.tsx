import React from 'react';
import { createRoute, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { rootRoute } from './__root';
import { dashboardSearchSchema } from './dashboardSearch';
import {
  useCloneDashboard,
  downloadDashboardYaml,
  importDashboardYaml,
} from '@riviamigo/dashboards';
import { ProtectedRoute } from '../components/layout/ProtectedRoute';
import { Copy, Download, Upload } from 'lucide-react';
import { DashboardPageShell } from '../components/dashboard/DashboardPageShell';

export const userDashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/d/$slug',
  validateSearch: dashboardSearchSchema,
  component: UserDashboardPageWrapper,
});

function UserDashboardPageWrapper() {
  return <ProtectedRoute><UserDashboardPage /></ProtectedRoute>;
}

function UserDashboardPage() {
  const { slug } = useParams({ from: '/d/$slug' });
  const search = useSearch({ from: '/d/$slug' });
  const navigate = useNavigate();

  const isEditMode = search.edit === 1;
  const cloneDashboard = useCloneDashboard();

  return (
    <DashboardPageShell
      navKey="dashboard"
      helpPageId="dashboard.view"
      slug={slug}
      dashboardId={search.dashboardId}
      isEditMode={isEditMode}
      onEditModeChange={(next) => {
        navigate({
          to: '/d/$slug',
          params: { slug },
          search: next
            ? { edit: 1, ...(search.dashboardId ? { dashboardId: search.dashboardId } : {}) }
            : search.dashboardId ? { dashboardId: search.dashboardId } : {},
        });
      }}
      onSavedAsNew={(created) => {
        // The old id would only show that the dashboard is gone.
        if (search.dashboardId) {
          navigate({ to: '/d/$slug', params: { slug: created.slug }, search: { dashboardId: created.id }, replace: true });
        }
      }}
      renderActions={(state) => {
        const { activeConfig, savedConfig, isLoading, importLayout } = state;
        const canImport = Boolean(savedConfig) && !isLoading;

        async function handleClone() {
          if (!activeConfig) return;
          const cloned = await cloneDashboard.mutateAsync(activeConfig.id);
          navigate({
            to: '/d/$slug',
            params: { slug: cloned.slug },
            search: { edit: 1, dashboardId: cloned.id },
          });
        }

        async function handleImport(event: React.ChangeEvent<HTMLInputElement>) {
          const input = event.target;
          const file = input.files?.[0];
          if (!file) return;
          try {
            const imported = importDashboardYaml(await file.text());
            if (!importLayout(imported)) throw new Error('This dashboard has not loaded yet. Try again in a moment.');
          } catch (err) {
            alert(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            // Picking the same file again only fires a change once this is empty.
            input.value = '';
          }
        }

        return (
          <>
            <button
              type="button"
              onClick={() => {
                void handleClone();
              }}
              disabled={!activeConfig || cloneDashboard.isPending}
              title="Duplicate dashboard"
              className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:bg-bg-elevated disabled:opacity-40"
            >
              <Copy className="h-3.5 w-3.5" />
              Duplicate
            </button>

            <button
              type="button"
              onClick={() => {
                if (activeConfig) downloadDashboardYaml(activeConfig);
              }}
              title="Export as YAML"
              className="p-1.5 rounded-lg border border-border hover:bg-bg-elevated transition-colors text-fg-tertiary hover:text-fg"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <label
              title="Import from YAML"
              className={`rounded-lg border border-border p-1.5 text-fg-tertiary transition-colors focus-within:ring-2 focus-within:ring-accent ${canImport ? 'cursor-pointer hover:bg-bg-elevated hover:text-fg' : 'opacity-40'}`}
            >
              <Upload className="h-3.5 w-3.5" />
              <input type="file" accept=".yaml,.yml" aria-label="Import from YAML" disabled={!canImport} className="sr-only" onChange={(event) => {
                void handleImport(event);
              }} />
            </label>
          </>
        );
      }}
    />
  );
}
