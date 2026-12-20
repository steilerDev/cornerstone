import type { ReactNode } from 'react';
import type { UndoToken } from '@cornerstone/shared';
import type { OverflowMenuItem } from '../OverflowMenu/OverflowMenu.js';
import type { OriginState } from '../../navigation/origin.js';
import type { TermHintTerm } from '../../lib/termHints.js';

export interface RelatedListRow {
  readonly id: string;
  /** User text unless `titleIsUserText` is false. */
  readonly title: string;
  /** False when `title` is a translated fallback (e.g. "Unnamed app"): no lang/.userText. Default true. */
  readonly titleIsUserText?: boolean;
  /** Rendered aria-hidden before the title (e.g. a colour dot). */
  readonly leading?: ReactNode;
  /** routeUrl(...) of the related object's page; omitted renders plain text. */
  readonly to?: string;
  /** Status Badge(s) from useStatusBadgeVariants. */
  readonly badges?: ReactNode;
  /** Muted fact line, e.g. "Finish to start, +2 days". */
  readonly facts?: ReactNode;
  /** Formatted money, right-aligned. The host adds data-figure when it is a registry figure. */
  readonly amount?: ReactNode;
  /** A Call button between the amount and Edit; below 640px of the list's width it is a full-width line. */
  readonly call?: { readonly phone: string; readonly name: string };
  /** Host items shown before Remove. */
  readonly menuItems?: readonly OverflowMenuItem[];
  /** Default true. */
  readonly removable?: boolean;
  /** Default true when `onEdit` is set. */
  readonly editable?: boolean;
}

export type RelatedListAction =
  | {
      readonly kind: 'button';
      readonly label: string;
      readonly onActivate: (opener: HTMLButtonElement) => void;
      readonly disabledReason?: string;
    }
  | {
      readonly kind: 'picker';
      readonly label: string;
      readonly renderPicker: (api: { readonly close: () => void }) => ReactNode;
      readonly disabledReason?: string;
    };

export interface RelatedListProps {
  /** Glossary word from the host, e.g. "Dependencies". */
  readonly title: string;
  readonly headingLevel?: 2 | 3;
  /** Explains the title's term with an info button beside the heading. */
  readonly titleTermHint?: TermHintTerm;
  /** null = loading. */
  readonly rows: readonly RelatedListRow[] | null;
  /** Heading count when it differs from `rows.length` (a derived row that is not an item). */
  readonly count?: number;
  readonly loadError?: string | null;
  readonly onRetry?: () => void;
  readonly action?: RelatedListAction;
  /** One sentence; the empty state repeats the action. */
  readonly emptyMessage: string;
  /** Set when the relation has attributes. */
  readonly onEdit?: (row: RelatedListRow, opener: HTMLButtonElement) => void;
  /** Host DELETE; the host reloads its rows before resolving. */
  readonly onRemove?: (row: RelatedListRow) => Promise<UndoToken>;
  /** After a successful Undo: the host reloads. */
  readonly onRestored?: (row: RelatedListRow) => Promise<void> | void;
  /** Row menu label of Remove (default common relatedList.remove), e.g. "Unlink". */
  readonly removeLabel?: string;
  /** Undo toast text after Remove (default common relatedList.removed). */
  readonly removedMessage?: (row: RelatedListRow) => string;
  /** Origin state for row links (useOriginState()). */
  readonly linkState?: OriginState;
  /** Default 10; more rows collapse behind "Show all (n)". */
  readonly collapsedLimit?: number;
  readonly testId: string;
}
