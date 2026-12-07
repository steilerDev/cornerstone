import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { API_TOKEN_LIMIT } from '@cornerstone/shared';
import type { ApiToken } from '@cornerstone/shared';
import { Badge } from '../../components/Badge/Badge.js';
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.js';
import { SecretReveal } from '../../components/DavAccessCard/SecretReveal.js';
import { RelatedList, useRelatedListFocus } from '../../components/RelatedList/index.js';
import type { RelatedListRow } from '../../components/RelatedList/index.js';
import { useAnchorHeadingFocus } from '../../hooks/useAnchorHeadingFocus.js';
import { useStatusBadgeVariants } from '../../hooks/useStatusBadgeVariants.js';
import { useApiTokenCreate } from '../../objectForms/useApiTokenCreate.js';
import { listApiTokens, revokeApiToken } from '../../lib/apiTokensApi.js';
import { ApiClientError } from '../../lib/apiClient.js';
import { useFormatters } from '../../lib/formatters.js';
import sharedStyles from '../../styles/shared.module.css';
import styles from './ApiTokensCard.module.css';

/** Deep-link anchor of the Account › API access heading. */
const API_ACCESS_ANCHOR = 'account-api-access';
const LIST_TEST_ID = 'account-api-tokens';

/** The one-time secret of a token just created; held in component state only. */
interface RevealedSecret {
  readonly tokenId: string;
  readonly name: string;
  readonly secret: string;
}

type Announcement = { readonly kind: 'created' | 'revoked'; readonly name: string } | 'copied';

type PendingFocus = 'copy' | 'hide' | null;

export function ApiTokensCard() {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');
  const { formatDate } = useFormatters();
  const badgeVariants = useStatusBadgeVariants();
  const { request: requestCreate } = useApiTokenCreate();

  const [tokens, setTokens] = useState<readonly ApiToken[] | null>(null);
  const [limit, setLimit] = useState(API_TOKEN_LIMIT);
  const [loadFailed, setLoadFailed] = useState(false);
  const [secret, setSecret] = useState<RevealedSecret | null>(null);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiToken | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);

  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<PendingFocus>(null);

  useAnchorHeadingFocus(API_ACCESS_ANCHOR, headingRef);

  const loadTokens = useCallback(async (): Promise<boolean> => {
    try {
      const data = await listApiTokens();
      setTokens(data.tokens);
      setLimit(data.limit);
      setLoadFailed(false);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listApiTokens().then(
      (data) => {
        if (cancelled) return;
        setTokens(data.tokens);
        setLimit(data.limit);
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const retry = () => {
    setLoadFailed(false);
    setTokens(null);
    void loadTokens().then((ok) => {
      if (!ok) setLoadFailed(true);
    });
  };

  // The browser warns before leaving only while a secret is on screen.
  const hasSecret = secret !== null;
  useEffect(() => {
    if (!hasSecret) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [hasSecret]);

  const focusFallback = useCallback(
    () =>
      sectionRef.current?.querySelector<HTMLElement>(
        `[data-testid="${LIST_TEST_ID}-add"], [data-testid="${LIST_TEST_ID}"] button`,
      ) ?? headingRef.current,
    [],
  );

  const ids = useMemo(() => (tokens ?? []).map((token) => token.id), [tokens]);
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

  // Move focus once the control it names is in the DOM.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    if (target === 'copy') {
      if (!copyRef.current) return;
      pendingFocusRef.current = null;
      // After the dialog has returned focus to its opener.
      const frame = requestAnimationFrame(() => copyRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    pendingFocusRef.current = null;
    focusFallback()?.focus();
  }, [secret, focusFallback]);

  const atLimit = tokens !== null && tokens.length >= limit;

  const handleNew = async (opener: HTMLElement | null) => {
    if (!requestCreate) return;
    const response = await requestCreate(opener);
    if (!response) return;
    pendingFocusRef.current = 'copy';
    setSecret({ tokenId: response.token.id, name: response.token.name, secret: response.secret });
    setAnnouncement({ kind: 'created', name: response.token.name });
    const reloaded = await loadTokens();
    if (!reloaded) {
      setTokens((current) =>
        current?.some((token) => token.id === response.token.id)
          ? current
          : [response.token, ...(current ?? [])],
      );
    }
  };

  const handleHide = () => {
    pendingFocusRef.current = 'hide';
    setSecret(null);
    setAnnouncement(null);
  };

  const handleCopiedChange = useCallback((copied: boolean) => {
    setAnnouncement((current) => {
      if (copied) return 'copied';
      return current === 'copied' ? null : current;
    });
  }, []);

  const handleRevoke = async () => {
    const target = revokeTarget;
    if (!target) return;
    setIsRevoking(true);
    setRevokeFailed(false);
    try {
      await revokeApiToken(target.id);
    } catch (error) {
      // 404: another tab already revoked it, which is the state the user asked for.
      if (!(error instanceof ApiClientError && error.statusCode === 404)) {
        setIsRevoking(false);
        setRevokeFailed(true);
        return;
      }
    }
    const before = ids;
    setTokens((current) => (current ?? []).filter((token) => token.id !== target.id));
    if (secret?.tokenId === target.id) setSecret(null);
    setRevokeTarget(null);
    setIsRevoking(false);
    focus.afterRemove(before, target.id);
    setAnnouncement({ kind: 'revoked', name: target.name });
  };

  const statusText = (() => {
    if (announcement === null) return '';
    if (announcement === 'copied') return t('apiTokens.copiedAnnouncement');
    return announcement.kind === 'created'
      ? t('apiTokens.createdAnnouncement', { name: announcement.name })
      : t('apiTokens.revokedAnnouncement', { name: announcement.name });
  })();

  const buildFacts = (token: ApiToken): ReactNode => {
    let expiry = t('apiTokens.noExpiry');
    if (token.expiresAt) {
      const date = formatDate(token.expiresAt);
      expiry = token.isExpired
        ? t('apiTokens.expired', { date })
        : t('apiTokens.expires', { date });
    }
    const parts: { readonly key: string; readonly node: ReactNode }[] = [
      { key: 'created', node: t('apiTokens.created', { date: formatDate(token.createdAt) }) },
      { key: 'expiry', node: expiry },
      {
        key: 'lastUsed',
        node: token.lastUsedAt
          ? t('apiTokens.lastUsed', { date: formatDate(token.lastUsedAt) })
          : t('apiTokens.neverUsed'),
      },
      {
        key: 'hint',
        node: (
          <span>
            {t('apiTokens.hint')} <span className={styles.mono}>{token.hint}</span>
          </span>
        ),
      },
    ];
    return parts.map((part, index) => (
      <Fragment key={part.key}>
        {index > 0 ? ' · ' : null}
        {part.node}
      </Fragment>
    ));
  };

  const rows: RelatedListRow[] | null = tokens
    ? tokens.map((token) => ({
        id: token.id,
        title: token.name,
        badges: token.isExpired ? (
          <Badge
            variants={badgeVariants.apiToken}
            value="expired"
            testId={`${LIST_TEST_ID}-expired-${token.id}`}
          />
        ) : undefined,
        facts: buildFacts(token),
        menuItems: [
          {
            id: 'revoke',
            label: t('apiTokens.revoke.action'),
            variant: 'destructive',
            testId: `${LIST_TEST_ID}-revoke-${token.id}`,
            onClick: () => {
              setRevokeFailed(false);
              setRevokeTarget(token);
            },
          },
        ],
      }))
    : null;

  return (
    <section
      ref={sectionRef}
      className={`${styles.card} ${sharedStyles.settingsGridFull}`}
      aria-labelledby={API_ACCESS_ANCHOR}
      data-testid="account-api"
    >
      <h2 id={API_ACCESS_ANCHOR} ref={headingRef} tabIndex={-1} className={styles.cardTitle}>
        {t('apiTokens.heading')}
      </h2>
      <p className={styles.description}>{t('apiTokens.description')}</p>

      <span role="status" className={styles.srOnly} data-testid="account-api-status">
        {statusText}
      </span>

      {secret && (
        <SecretReveal
          key={secret.tokenId}
          secret={secret.secret}
          heading={secret.name}
          warning={t('apiTokens.secret.warning')}
          copyLabel={t('apiTokens.secret.copy')}
          copiedLabel={t('apiTokens.secret.copied')}
          hideLabel={t('apiTokens.secret.done')}
          copyFailedMessage={tCommon('secretReveal.copyFailed')}
          onHide={handleHide}
          onCopiedChange={handleCopiedChange}
          copyRef={copyRef}
          testIdPrefix="account-api"
        />
      )}

      {atLimit && (
        <p className={styles.limit} data-testid="account-api-limit">
          {t('apiTokens.limitReached', { limit })}
        </p>
      )}

      <RelatedList
        title={t('apiTokens.listTitle')}
        headingLevel={3}
        rows={rows}
        loadError={loadFailed ? t('apiTokens.loadFailed') : null}
        onRetry={retry}
        emptyMessage={t('apiTokens.empty')}
        testId={LIST_TEST_ID}
        {...(requestCreate
          ? {
              action: {
                kind: 'button' as const,
                label: t('apiTokens.newToken'),
                onActivate: (opener: HTMLButtonElement) => void handleNew(opener),
                ...(atLimit ? { disabledReason: t('apiTokens.limitReached', { limit }) } : {}),
              },
            }
          : {})}
      />

      {revokeTarget && (
        <ConfirmDialog
          title={t('apiTokens.revoke.title', { name: revokeTarget.name })}
          lead={t('apiTokens.revoke.lead')}
          irreversible
          confirmLabel={t('apiTokens.revoke.action')}
          busyLabel={t('apiTokens.revoke.busy')}
          busy={isRevoking}
          error={revokeFailed ? t('apiTokens.revoke.failed') : null}
          onConfirm={() => void handleRevoke()}
          onCancel={() => setRevokeTarget(null)}
          returnFocusRef={headingRef}
          testIdPrefix="api-token-revoke"
        />
      )}
    </section>
  );
}
