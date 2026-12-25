import React from 'react';
import { RotateCcw, X } from 'lucide-react';
import { Button, ResponsiveDialog, Tooltip } from '@riviamigo/ui/primitives';

/** What is being reset. A table or the page order is a layout, so its wording names what goes back. */
export type AppDefaultResetKind = 'chart' | 'dashboard' | 'table' | 'page-order';

/** The one glyph for this action on every Settings list: the circular undo arrow. */
export const RESET_TO_APP_DEFAULT_ICON = RotateCcw;

/**
 * Copy for "put a system chart or dashboard, your table, or the sidebar's page order back to what
 * ships with this version". Settings > Charts, Dashboards and Tables all read from here so the label,
 * hover popup, and dialog cannot drift apart.
 */
export function appDefaultResetCopy(kind: AppDefaultResetKind, name: string) {
  return {
    label: 'Reset to app default',
    ariaLabel: `Reset ${name} to app default`,
    ...appDefaultResetWording(kind),
    note: 'Asks you to confirm first.',
    dialogTitle: `Reset ${name} to the app default?`,
    confirmLabel: 'Reset',
  };
}

function appDefaultResetWording(kind: AppDefaultResetKind) {
  switch (kind) {
    case 'table':
      return {
        description: 'Put this table\'s columns, order and default sort back to how they ship with this version of Riviamigo.',
        dialogBody: 'Your columns, order and default sort for this table will be replaced with the app default. Other people\'s tables aren\'t changed.',
      };
    case 'page-order':
      return {
        description: 'Put the sidebar\'s pages back in the order that ships with this version of Riviamigo.',
        dialogBody: 'The sidebar and phone menu go back to the app default order for everyone on this installation. Dashboards aren\'t changed.',
      };
    default:
      return {
        description: `Replace any changes to this system ${kind} with the app default that ships with this version of Riviamigo. Your personal copies aren't changed.`,
        dialogBody: `This replaces any changes to this system ${kind} with the app default. Your personal copies aren't changed.`,
      };
  }
}

/** The rich hover popup shared by the row buttons: an icon tile, the action name, what it does, and a confirm note. */
export function ResetToAppDefaultTooltip({
  kind,
  name,
  children,
}: {
  kind: AppDefaultResetKind;
  name: string;
  children: React.ReactElement;
}) {
  const copy = appDefaultResetCopy(kind, name);
  const Icon = RESET_TO_APP_DEFAULT_ICON;
  return (
    <Tooltip
      contentClassName="w-64"
      content={
        <span className="grid gap-1.5">
          <span className="flex items-center gap-2">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent/15 text-accent">
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span className="text-xs font-semibold text-fg">{copy.label}</span>
          </span>
          <span className="leading-4 text-fg-secondary">{copy.description}</span>
          <span className="leading-4 text-fg-tertiary">{copy.note}</span>
        </span>
      }
    >
      {children}
    </Tooltip>
  );
}

/** The confirmation shown before a system chart or dashboard is reset. Cancel, Escape, and the close button dismiss it. */
export function ResetToAppDefaultDialog({
  kind,
  name,
  pending = false,
  onCancel,
  onConfirm,
}: {
  kind: AppDefaultResetKind;
  name: string;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = React.useId();
  const copy = appDefaultResetCopy(kind, name);
  return (
    <ResponsiveDialog titleId={titleId} onClose={onCancel}>
      <div className="flex min-h-0 flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={titleId} className="text-base font-semibold text-fg">{copy.dialogTitle}</h2>
            <p className="mt-2 text-sm text-fg-tertiary">{copy.dialogBody}</p>
          </div>
          <button
            type="button"
            aria-label="Close confirmation"
            title="Close confirmation"
            onClick={onCancel}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border text-fg-secondary transition-colors hover:bg-bg-elevated hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="mt-auto flex flex-col-reverse gap-2 pt-6 sm:mt-5 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" size="md" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="danger" size="md" loading={pending} onClick={onConfirm}>
            {copy.confirmLabel}
          </Button>
        </div>
      </div>
    </ResponsiveDialog>
  );
}
