import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { OAUTH_GRANT_LIMIT } from '@cornerstone/shared';
import type { OAuthGrant, OAuthScope } from '@cornerstone/shared';
import { Badge } from '../../components/Badge/Badge.js';
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.js';
import { RelatedList, useRelatedListFocus } from '../../components/RelatedList/index.js';
import type { RelatedListRow } from '../../components/RelatedList/index.js';
import { useAnchorHeadingFocus } from '../../hooks/useAnchorHeadingFocus.js';
import { useStatusBadgeVariants } from '../../hooks/useStatusBadgeVariants.js';
import { I18N_UNION_KEYS } from '../../i18n/unionKeys.js';
import { ApiClientError } from '../../lib/apiClient.js';
import { useFormatters } from '../../lib/formatters.js';
import { listOAuthGrants, revokeOAuthGrant } from '../../lib/oauthApi.js';
import sharedStyles from '../../styles/shared.module.css';
import { CONNECTED_APPS_ANCHOR } from './connectedAppsAnchor.js';
import styles from './ConnectedAppsCard.module.css';

const LIST_TEST_ID = 'account-oauth-grants';

export function ConnectedAppsCard() {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');
  const { formatDate } = useFormatters();
  const badgeVariants = useStatusBadgeVariants();

  const [grants, setGrants] = useState<readonly OAuthGrant[] | null>(null);
  const [limit, setLimit] = useState<number>(OAUTH_GRANT_LIMIT);
  // undefined = not loaded yet.
  const [mcpUrl, setMcpUrl] = useState<string | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [announcement, setAnnouncement] = useState<string>('');
  const [revokeTarget, setRevokeTarget] = useState<OAuthGrant | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);

  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useAnchorHeadingFocus(CONNECTED_APPS_ANCHOR, headingRef);

  // One loader for mount and Retry; unmounting (or StrictMode's remount) cancels the pending load.
  const cancelLoadRef = useRef<(() => void) | null>(null);
  const load = useCallback(() => {
    let cancelled = false;
    cancelLoadRef.current = () => {
      cancelled = true;
    };
    void listOAuthGrants().then(
      (data) => {
        if (cancelled) return;
        setGrants(data.grants);
        setLimit(data.limit);
        setMcpUrl(data.mcpUrl);
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      },
    );
  }, []);

  useEffect(() => {
    load();
    return () => cancelLoadRef.current?.();
  }, [load]);

  const retry = () => {
    setLoadFailed(false);
    setGrants(null);
    load();
  };

  const focusFallback = useCallback(
    () =>
      sectionRef.current?.querySelector<HTMLElement>(`[data-testid="${LIST_TEST_ID}"] button`) ??
      headingRef.current,
    [],
  );

  const ids = useMemo(() => (grants ?? []).map((grant) => grant.id), [grants]);
  const getTrigger = useCallback(
    (id: string) =>
      sectionRef.current?.querySelector<HTMLElement>(
        `[data-testid="${CSS.escape(`${LIST_TEST_ID}-actions-${id}`)}"]`,
      ) ?? null,
    [],
  );
  const focus = useRelatedListFocus({
    ids,
    container: sectionRef,
    getTrigger,
    fallback: focusFallback,
  });

  const unnamed = tCommon('oauthClient.unnamed');
  const nameOf = (grant: OAuthGrant) => grant.clientName ?? unnamed;
  const scopeLabel = (scope: OAuthScope) =>
    tCommon(I18N_UNION_KEYS.oauthScope.key(scope), { ns: I18N_UNION_KEYS.oauthScope.ns });

  const atLimit = grants !== null && grants.length >= limit;

  const handleRevoke = async (target: OAuthGrant) => {
    setIsRevoking(true);
    setRevokeFailed(false);
    try {
      await revokeOAuthGrant(target.id);
    } catch (error) {
      // 404: another tab already revoked it, which is the state the user asked for.
      if (!(error instanceof ApiClientError && error.statusCode === 404)) {
        setIsRevoking(false);
        setRevokeFailed(true);
        return;
      }
    }
    const before = ids;
    setGrants((current) => (current ?? []).filter((grant) => grant.id !== target.id));
    setRevokeTarget(null);
    setIsRevoking(false);
    focus.afterRemove(before, target.id);
    setAnnouncement(t('connectedApps.revokedAnnouncement', { name: nameOf(target) }));
  };

  const buildFacts = (grant: OAuthGrant): ReactNode => {
    const parts: { readonly key: string; readonly node: ReactNode }[] = [
      {
        key: 'scopes',
        node: grant.scopes.includes('admin')
          ? t('connectedApps.scopesTwo', {
              first: scopeLabel('project'),
              second: scopeLabel('admin'),
            })
          : t('connectedApps.scopesOne', { scope: scopeLabel('project') }),
      },
      {
        key: 'connected',
        node: t('connectedApps.connected', { date: formatDate(grant.createdAt) }),
      },
      {
        key: 'lastUsed',
        node: grant.lastUsedAt
          ? t('connectedApps.lastUsed', { date: formatDate(grant.lastUsedAt) })
          : t('connectedApps.neverUsed'),
      },
    ];
    if (grant.redirectDisplay !== '') {
      parts.push({
        key: 'opens',
        node: t('connectedApps.opens', { address: grant.redirectDisplay }),
      });
    }
    return parts.map((part, index) => (
      <Fragment key={part.key}>
        {index > 0 ? ' · ' : null}
        {part.node}
      </Fragment>
    ));
  };

  const rows: RelatedListRow[] | null = grants
    ? grants.map((grant) => ({
        id: grant.id,
        title: nameOf(grant),
        titleIsUserText: grant.clientName !== null,
        badges: (
          <Badge
            variants={badgeVariants.oauthClient}
            value="unverified"
            testId={`${LIST_TEST_ID}-unverified-${grant.id}`}
          />
        ),
        facts: buildFacts(grant),
        menuItems: [
          {
            id: 'revoke',
            label: t('connectedApps.revoke.action'),
            variant: 'destructive',
            testId: `${LIST_TEST_ID}-revoke-${grant.id}`,
            onClick: () => {
              setRevokeFailed(false);
              setRevokeTarget(grant);
            },
          },
        ],
      }))
    : null;

  const revokeName = revokeTarget ? nameOf(revokeTarget) : '';

  return (
    <section
      ref={sectionRef}
      className={`${styles.card} ${sharedStyles.settingsGridFull}`}
      aria-labelledby={CONNECTED_APPS_ANCHOR}
      data-testid="account-connected-apps"
    >
      <h2 id={CONNECTED_APPS_ANCHOR} ref={headingRef} tabIndex={-1} className={styles.cardTitle}>
        {t('connectedApps.heading')}
      </h2>
      <p className={styles.description}>{t('connectedApps.description')}</p>

      {typeof mcpUrl === 'string' && (
        <p className={styles.address}>
          {t('connectedApps.addressLabel')}{' '}
          <span className={styles.mono} translate="no" data-testid="account-connected-apps-address">
            {mcpUrl}
          </span>
        </p>
      )}
      {mcpUrl === null && grants !== null && grants.length > 0 && (
        <p className={styles.limit}>{t('connectedApps.mcpOffNote')}</p>
      )}

      <span role="status" className={styles.srOnly} data-testid="account-connected-apps-status">
        {announcement}
      </span>

      {atLimit && (
        <p className={styles.limit} data-testid="account-connected-apps-limit">
          {t('connectedApps.limitReached', { limit })}
        </p>
      )}

      <RelatedList
        title={t('connectedApps.listTitle')}
        headingLevel={3}
        rows={rows}
        loadError={loadFailed ? t('connectedApps.loadFailed') : null}
        onRetry={retry}
        emptyMessage={mcpUrl === null ? t('connectedApps.emptyOff') : t('connectedApps.empty')}
        testId={LIST_TEST_ID}
      />

      {revokeTarget && (
        <ConfirmDialog
          title={t('connectedApps.revoke.title', { name: revokeName })}
          lead={t('connectedApps.revoke.lead')}
          irreversible
          confirmLabel={t('connectedApps.revoke.action')}
          busyLabel={t('connectedApps.revoke.busy')}
          busy={isRevoking}
          error={revokeFailed ? t('connectedApps.revoke.failed') : null}
          onConfirm={() => void handleRevoke(revokeTarget)}
          onCancel={() => setRevokeTarget(null)}
          returnFocusRef={headingRef}
          testIdPrefix="oauth-grant-revoke"
        />
      )}
    </section>
  );
}
