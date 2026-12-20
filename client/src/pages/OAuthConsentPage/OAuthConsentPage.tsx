import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { routeUrl } from '@cornerstone/shared';
import type {
  OAuthAuthorizationRequestView,
  OAuthConsentError,
  OAuthDecision,
  OAuthScope,
} from '@cornerstone/shared';
import { Badge } from '../../components/Badge/Badge.js';
import { FormError } from '../../components/FormError/FormError.js';
import { Logo } from '../../components/Logo/Logo.js';
import { Skeleton } from '../../components/Skeleton/Skeleton.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useStatusBadgeVariants } from '../../hooks/useStatusBadgeVariants.js';
import { useUserText } from '../../hooks/useUserText.js';
import { I18N_UNION_KEYS } from '../../i18n/unionKeys.js';
import { ApiClientError } from '../../lib/apiClient.js';
import { assignLocation } from '../../lib/browserLocation.js';
import { translateApiError } from '../../lib/errorTranslation.js';
import { useFormatters } from '../../lib/formatters.js';
import { decideAuthorizationRequest, getAuthorizationRequest } from '../../lib/oauthApi.js';
import { NavAnchor } from '../../navigation/NavAnchor.js';
import { CONNECTED_APPS_ANCHOR } from '../ProfilePage/connectedAppsAnchor.js';
import { isNavigableRedirect, isSameLocalDay, readConsentEntry } from './consentParams.js';
import styles from './OAuthConsentPage.module.css';

/** How long the redirecting state shows before the "you can close this tab" text replaces it. */
export const REDIRECT_FALLBACK_MS = 5000;

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'loadFailed' }
  | {
      readonly kind: 'consent';
      readonly request: OAuthAuthorizationRequestView;
      readonly submitting: OAuthDecision | null;
      readonly failure: 'decision' | 'limit' | null;
    }
  | { readonly kind: 'redirecting'; readonly decision: OAuthDecision; readonly fallback: boolean };

type PendingFocus = 'limitLink' | null;

export default function OAuthConsentPage() {
  const { t } = useTranslation('auth');
  const { t: tCommon } = useTranslation('common');
  const { t: tErrors } = useTranslation('errors');
  const { formatDate } = useFormatters();
  const badgeVariants = useStatusBadgeVariants();
  const userText = useUserText();
  const { search } = useLocation();

  const entry = useMemo(() => readConsentEntry(search), [search]);
  const requestId = entry.kind === 'request' ? entry.id : null;

  const [view, setView] = useState<View>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [adminChecked, setAdminChecked] = useState(false);
  const [now] = useState(() => new Date());

  const h1Ref = useRef<HTMLHeadingElement>(null);
  const loadErrorRef = useRef<HTMLDivElement>(null);
  const limitLinkRef = useRef<HTMLAnchorElement>(null);
  const submittingRef = useRef(false);
  const pendingFocusRef = useRef<PendingFocus>(null);

  // Load the request. Only a 404 is "unavailable"; everything else is a retryable failure.
  useEffect(() => {
    if (requestId === null) return;
    let cancelled = false;
    getAuthorizationRequest(requestId).then(
      (request) => {
        if (cancelled) return;
        setAdminChecked(false);
        setView({ kind: 'consent', request, submitting: null, failure: null });
      },
      (error: unknown) => {
        if (cancelled) return;
        setView(
          error instanceof ApiClientError && error.statusCode === 404
            ? { kind: 'unavailable' }
            : { kind: 'loadFailed' },
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [requestId, reloadKey]);

  // Entry errors in the URL win over any fetched state and need no request.
  const shown: View | { readonly kind: 'consentError'; readonly error: OAuthConsentError } =
    entry.kind === 'error'
      ? { kind: 'consentError', error: entry.error }
      : entry.kind === 'missing'
        ? { kind: 'unavailable' }
        : view;

  // Redirect fallback: a timer, plus the pageshow of a page restored from the back/forward cache.
  const redirectingPending = shown.kind === 'redirecting' && !shown.fallback;
  useEffect(() => {
    if (!redirectingPending) return;
    const showFallback = () =>
      setView((current) =>
        current.kind === 'redirecting' ? { ...current, fallback: true } : current,
      );
    const timer = setTimeout(showFallback, REDIRECT_FALLBACK_MS);
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) showFallback();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [redirectingPending]);

  // Focus the heading when the form or a terminal message first renders.
  const shownKind = shown.kind;
  useEffect(() => {
    if (shownKind === 'consent' || shownKind === 'unavailable' || shownKind === 'consentError') {
      h1Ref.current?.focus();
    } else if (shownKind === 'loadFailed') {
      loadErrorRef.current?.focus();
    }
  }, [shownKind]);

  // Focus requested by a handler, once the control it names is in the DOM.
  useEffect(() => {
    if (pendingFocusRef.current === 'limitLink' && limitLinkRef.current) {
      pendingFocusRef.current = null;
      limitLinkRef.current.focus();
    }
  }, [view]);

  const decide = useCallback(
    async (decision: OAuthDecision) => {
      if (view.kind !== 'consent' || submittingRef.current) return;
      const { request } = view;
      submittingRef.current = true;
      setView({ kind: 'consent', request, submitting: decision, failure: null });
      const body =
        decision === 'deny'
          ? { decision }
          : {
              decision,
              scopes: (adminChecked && request.grantableScopes.includes('admin')
                ? ['project', 'admin']
                : ['project']) as OAuthScope[],
            };
      const fail = (failure: 'decision' | 'limit') => {
        submittingRef.current = false;
        if (failure === 'limit') pendingFocusRef.current = 'limitLink';
        setView({ kind: 'consent', request, submitting: null, failure });
      };
      try {
        const response = await decideAuthorizationRequest(request.id, body);
        // The server's URL is used exactly as returned; it is never built or changed here.
        if (!isNavigableRedirect(response.redirectUrl)) {
          fail('decision');
          return;
        }
        setView({ kind: 'redirecting', decision, fallback: false });
        assignLocation(response.redirectUrl);
      } catch (error) {
        if (error instanceof ApiClientError && error.statusCode === 404) {
          submittingRef.current = false;
          setView({ kind: 'unavailable' });
        } else if (
          error instanceof ApiClientError &&
          error.error.code === 'OAUTH_GRANT_LIMIT_REACHED'
        ) {
          fail('limit');
        } else {
          fail('decision');
        }
      }
    },
    [view, adminChecked],
  );

  const retry = () => {
    setView({ kind: 'loading' });
    setReloadKey((key) => key + 1);
  };

  const heading = ((): string => {
    if (shown.kind === 'unavailable') return t('oauthConsent.notAvailable.title');
    if (shown.kind === 'consentError') {
      const set = I18N_UNION_KEYS.oauthConsentErrorTitle;
      return t(set.key(shown.error), { ns: set.ns });
    }
    return t('oauthConsent.title');
  })();
  useDocumentTitle(heading);

  const statusText = ((): string => {
    if (shown.kind === 'consent') {
      if (shown.submitting === 'allow') return t('oauthConsent.statusAllowing');
      if (shown.submitting === 'deny') return t('oauthConsent.statusDenying');
      return '';
    }
    if (shown.kind === 'redirecting') return redirectText(shown);
    return '';
  })();

  function redirectText(state: { decision: OAuthDecision; fallback: boolean }): string {
    if (state.fallback) {
      return state.decision === 'allow'
        ? t('oauthConsent.fallbackAllowed')
        : t('oauthConsent.fallbackDenied');
    }
    return state.decision === 'allow'
      ? t('oauthConsent.redirecting')
      : t('oauthConsent.redirectingDenied');
  }

  const scopeLabel = (scope: OAuthScope) =>
    tCommon(I18N_UNION_KEYS.oauthScope.key(scope), { ns: I18N_UNION_KEYS.oauthScope.ns });
  const scopeDescription = (scope: OAuthScope) =>
    t(I18N_UNION_KEYS.oauthScopeDescription.key(scope), {
      ns: I18N_UNION_KEYS.oauthScopeDescription.ns,
    });

  const backLink = (
    <NavAnchor to={routeUrl('home')} className={styles.secondaryAction}>
      {t('oauthConsent.backToApp')}
    </NavAnchor>
  );

  const renderRedirectValue = (request: OAuthAuthorizationRequestView): ReactNode => {
    const { kind, display } = request.redirect;
    switch (kind) {
      case 'loopback':
        return t('oauthConsent.redirectLoopback', { address: display });
      case 'https':
        return <strong translate="no">{display}</strong>;
      case 'private-scheme':
        return t('oauthConsent.redirectPrivateScheme', { scheme: display });
    }
  };

  const renderConsent = (state: Extract<View, { kind: 'consent' }>): ReactNode => {
    const { request, submitting, failure } = state;
    const busy = submitting !== null;
    const { client } = request;
    const canGrantAdmin = request.grantableScopes.includes('admin');
    return (
      <>
        <section className={styles.block} aria-labelledby="consent-app-label">
          <h2 id="consent-app-label" className={styles.blockLabel}>
            {t('oauthConsent.appLabel')}
          </h2>
          {client.name === null ? (
            <p className={styles.clientName}>{tCommon('oauthClient.unnamed')}</p>
          ) : (
            <p {...userText(styles.clientName)}>{client.name}</p>
          )}
          <div className={styles.badgeRow}>
            <Badge
              variants={badgeVariants.oauthClient}
              value="unverified"
              testId="oauth-consent-unverified"
            />
          </div>
          <p id="consent-unverified-note" className={styles.text}>
            {t('oauthConsent.unverifiedNote')}
          </p>
        </section>

        <dl className={styles.facts}>
          <div className={styles.fact}>
            <dt className={styles.factLabel}>{t('oauthConsent.redirectLabel')}</dt>
            <dd className={styles.factValue} data-testid="oauth-consent-redirect">
              {renderRedirectValue(request)}
            </dd>
          </div>
          <div className={styles.fact}>
            <dt className={styles.factLabel}>{t('oauthConsent.registeredLabel')}</dt>
            <dd className={styles.factValue}>
              {isSameLocalDay(client.registeredAt, now)
                ? t('oauthConsent.registeredToday')
                : formatDate(client.registeredAt)}
            </dd>
          </div>
        </dl>

        <fieldset className={styles.permissions}>
          <legend className={styles.legend}>{t('oauthConsent.permissionsLegend')}</legend>
          <p id="consent-permissions-lead" className={styles.text}>
            {t('oauthConsent.permissionsLead')}
          </p>
          <ul className={styles.scopeList}>
            <li className={styles.scopeRow} data-testid="oauth-consent-scope-project">
              <span className={styles.scopeHead}>
                {scopeLabel('project')}
                <span className={styles.muted}>{t('oauthConsent.scopeAlways')}</span>
              </span>
              <p className={styles.text}>{scopeDescription('project')}</p>
            </li>
            {canGrantAdmin && (
              <li
                className={`${styles.scopeRow} ${styles.adminRow}`}
                data-testid="oauth-consent-scope-admin"
              >
                <label className={styles.adminLabel}>
                  <input
                    type="checkbox"
                    className={styles.adminCheckbox}
                    checked={adminChecked}
                    aria-describedby="consent-admin-desc"
                    aria-disabled={busy ? 'true' : undefined}
                    onChange={(event) => {
                      if (!busy) setAdminChecked(event.target.checked);
                    }}
                  />
                  {scopeLabel('admin')}
                </label>
                <p id="consent-admin-desc" className={styles.text}>
                  {scopeDescription('admin')}
                </p>
              </li>
            )}
          </ul>
        </fieldset>

        <p className={styles.text}>{t('oauthConsent.manageHint')}</p>

        {failure === 'decision' && <FormError message={t('oauthConsent.decisionFailed')} />}
        {failure === 'limit' && (
          <>
            <FormError message={translateApiError('OAUTH_GRANT_LIMIT_REACHED', tErrors)} />
            <NavAnchor
              ref={limitLinkRef}
              to={`${routeUrl('settingsProfile')}#${CONNECTED_APPS_ANCHOR}`}
              className={styles.limitLink}
              data-testid="oauth-consent-limit-link"
            >
              {t('oauthConsent.grantLimitLink')}
            </NavAnchor>
          </>
        )}

        <div className={styles.actions}>
          <button
            type="button"
            className={styles.deny}
            aria-disabled={busy || undefined}
            onClick={() => void decide('deny')}
            data-testid="oauth-consent-deny"
          >
            {submitting === 'deny' ? t('oauthConsent.denying') : t('oauthConsent.deny')}
          </button>
          <button
            type="button"
            className={styles.allow}
            aria-describedby="consent-permissions-lead"
            aria-disabled={busy || undefined}
            onClick={() => void decide('allow')}
            data-testid="oauth-consent-allow"
          >
            {submitting === 'allow' ? t('oauthConsent.allowing') : t('oauthConsent.allow')}
          </button>
        </div>
      </>
    );
  };

  const renderBody = (): ReactNode => {
    switch (shown.kind) {
      case 'loading':
        return <Skeleton lines={4} />;
      case 'unavailable':
        return (
          <>
            <p className={styles.text}>{t('oauthConsent.notAvailable.text')}</p>
            {backLink}
          </>
        );
      case 'consentError': {
        const set = I18N_UNION_KEYS.oauthConsentErrorText;
        return (
          <>
            <p className={styles.text}>{t(set.key(shown.error), { ns: set.ns })}</p>
            {backLink}
          </>
        );
      }
      case 'loadFailed':
        return (
          <>
            <div ref={loadErrorRef} tabIndex={-1} className={styles.focusWrap}>
              <FormError message={t('oauthConsent.loadFailed')} />
            </div>
            <button type="button" className={styles.secondaryAction} onClick={retry}>
              {tCommon('button.retry')}
            </button>
          </>
        );
      case 'consent':
        return renderConsent(shown);
      case 'redirecting':
        return <p className={styles.text}>{redirectText(shown)}</p>;
    }
  };

  return (
    <main className={styles.page}>
      <div className={styles.card} aria-busy={shown.kind === 'loading' || undefined}>
        <Logo size={48} variant="icon" className={styles.logo} />
        <h1 ref={h1Ref} tabIndex={-1} className={styles.title}>
          {heading}
        </h1>
        <span role="status" className={styles.srOnly}>
          {statusText}
        </span>
        {renderBody()}
      </div>
    </main>
  );
}
