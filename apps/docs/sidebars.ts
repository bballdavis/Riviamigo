import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  overviewSidebar: [
    'index',
    {
      type: 'category',
      label: 'Product overview',
      collapsed: false,
      items: ['guides/features', 'roadmap'],
    },
    {
      type: 'category',
      label: 'Trust and privacy',
      collapsed: false,
      items: ['privacy', 'security'],
    },
  ],
  gettingStartedSidebar: [
    'guides/README',
    {
      type: 'category',
      label: 'Prepare and install',
      collapsed: false,
      items: ['guides/prerequisites', 'guides/getting-started', 'guides/configuration'],
    },
    {
      type: 'category',
      label: 'Authentication',
      collapsed: false,
      items: ['guides/oidc-sso'],
    },
    {
      type: 'category',
      label: 'Host-specific installation',
      collapsed: false,
      items: ['guides/synology'],
    },
    {
      type: 'category',
      label: 'Connect and verify',
      collapsed: false,
      items: ['guides/rivian-account', 'guides/verify-installation'],
    },
  ],
  usingRiviamigoSidebar: [
    'using-riviamigo',
    {
      type: 'category',
      label: 'Customize your dashboards',
      collapsed: false,
      items: [
        'guides/dashboard-editing',
        'guides/vehicle-overview',
        'guides/sensor-chips',
        'guides/chart-customization',
        'guides/table-customization',
        'guides/dashboard-customization',
        'guides/themes',
      ],
    },
    {
      type: 'category',
      label: 'Battery and health pages',
      collapsed: false,
      items: ['guides/battery', 'guides/phantom-drain', 'guides/vehicle-health'],
    },
    {
      type: 'category',
      label: 'Driving and charging pages',
      collapsed: false,
      items: ['guides/charging', 'guides/trips', 'guides/efficiency'],
    },
    {
      type: 'category',
      label: 'Accounts, places, and data',
      collapsed: false,
      items: ['guides/account', 'guides/user-management', 'guides/places', 'guides/raw-data'],
    },
    {
      type: 'category',
      label: 'On your devices',
      collapsed: false,
      items: ['guides/install-app'],
    },
    {
      type: 'category',
      label: 'Integrations',
      collapsed: false,
      items: ['guides/external-connections', 'guides/extended-vehicle-telemetry', 'guides/importing-history'],
    },
  ],
  operationsSidebar: [
    'operations',
    {
      type: 'category',
      label: 'Deployment and recovery',
      collapsed: false,
      items: ['guides/deployment', 'guides/secure-deployment', 'guides/backup-and-restore'],
    },
    {
      type: 'category',
      label: 'Maintainer runbooks',
      collapsed: false,
      items: [
        'runbooks/README',
        'runbooks/secure-deployment',
        'runbooks/backup-restore',
        'runbooks/dev-harness',
        'runbooks/dependency-maintenance',
        'runbooks/release-images',
        'runbooks/release-database-cutover',
        'runbooks/vehicle-history-rebuild',
        'runbooks/rivian-connection-renewal',
        'runbooks/charge-payload-cleanup',
        'runbooks/r2-ingestion-diagnostics',
      ],
    },
  ],
  developmentSidebar: [
    'development',
    {
      type: 'category',
      label: 'Contributor orientation',
      collapsed: false,
      items: ['contributing', 'architecture/overview'],
    },
    {
      type: 'category',
      label: 'Architecture',
      collapsed: false,
      items: ['architecture/backend-data-flow', 'architecture/unification-baseline', 'architecture/theming', 'architecture/frontend-error-observability', 'architecture/logging', 'architecture/history-import', 'frontend/dashboard-architecture', 'frontend/chart-architecture', 'frontend/pwa', 'rivian-auth'],
    },
    {
      type: 'category',
      label: 'Implementation guidance',
      collapsed: false,
      items: [
        'frontend/dashboard-authoring',
        'frontend/chart-compatibility-testing',
        'branding',
        { type: 'link', label: 'Security implementation', href: '/docs/security/' },
      ],
    },
    {
      type: 'category',
      label: 'Governance and review',
      collapsed: false,
      items: [
        'runbooks/documentation-maintenance',
        'dependency-modernization-2026-07',
        'dependency-modernization-2026-12',
        'security-audit',
        'decision-log',
      ],
    },
  ],
  referenceSidebar: [
    'reference',
    {
      type: 'category',
      label: 'Configuration',
      collapsed: false,
      items: ['environment-variables'],
    },
    {
      type: 'category',
      label: 'API and integrations',
      collapsed: false,
      items: ['api-access'],
    },
    {
      type: 'category',
      label: 'Data and dashboards',
      collapsed: false,
      items: ['metrics-reference', 'dashboard-data-map'],
    },
  ],
};

export default sidebars;
