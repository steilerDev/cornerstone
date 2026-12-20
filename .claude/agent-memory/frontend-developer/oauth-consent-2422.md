---
name: oauth-consent-2422
description: #2422 consent page and Connected apps card - where the pieces live and the traps (browser-location helper, anchor const, RelatedList titleIsUserText)
metadata:
  type: project
---

- Consent page `pages/OAuthConsentPage/` is shell-less (inside AuthGuard, outside AppShell). Redirect only via `lib/browserLocation.ts` `assignLocation` with the server's exact URL; never keep or build it client-side.
- `CONNECTED_APPS_ANCHOR` lives in `pages/ProfilePage/connectedAppsAnchor.ts` (shared by the card and the consent limit link; avoids exporting a constant from a component file).
- `RelatedListRow.titleIsUserText === false` drops lang/.userText for translated fallbacks ("Unnamed app").
- Skeleton already renders `role="status"`; the page's own sr-only status duplicates it while loading (spec asked for it).
- Scope label is "All building data" ("project" is a banned en word); Connected app is glossary canon.
