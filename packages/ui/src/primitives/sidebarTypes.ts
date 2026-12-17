import type * as React from 'react';

export interface NavItem {
  key: string;
  label: string;
  href: string;
  icon: React.ReactNode;
  children?: NavItem[];
  pinToBottom?: boolean;
}
