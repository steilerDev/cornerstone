---
title: Use the API with a token
sidebar_position: 3
---

# Use the API with a token

An API token lets a script or an AI agent work in Cornerstone as you, without a browser sign-in. You create the token, copy it once, and send it with each request.

## Create a token

1. Open **Settings › Account › API access**.
2. Select **New token**.
3. Enter a name, for example the name of the script or agent. The name helps you tell tokens apart.
4. Choose when the token expires: **30 days**, **90 days**, **1 year**, or **No expiry**.
5. Select **Create token**.

Cornerstone shows the token once. Copy it before you leave the panel. You cannot see the full token again. The list shows only its last four characters.

![API access in Settings > Account](/img/screenshots/profile-api-access-light.png)

## Use the token

Send the token in the `Authorization` header with the word `Bearer`:

```bash
curl -H "Authorization: Bearer cst_YOUR_TOKEN" https://cornerstone.example.com/api/work-items
```

Replace `cst_YOUR_TOKEN` with your token. A token starts with `cst_` and is followed by 64 hexadecimal characters. Replace `cornerstone.example.com` with the address of your Cornerstone instance.

A request with a token needs no cookie and no sign-in. The request runs as you, with your current role.

An `Authorization` header that does not start with `Bearer cst_` is ignored, so a proxy's own header does not interfere.

## What a token can do

A token can read, change and delete everything you can in the app, such as tasks, budget, diary entries and photos.

A token cannot do these things. Use the browser for them:

- Create, list, or revoke API tokens
- Change your password, your profile, or your calendar and contacts sync settings
- Create, change, deactivate, or unlock users
- Create, download, upload, delete, or restore backups

A token that tries one of these actions gets `403 SESSION_REQUIRED`.

## Expiry and revoking

- A token stops working on its expiry date. An expired token still appears in the list, marked **Expired**, until you revoke it.
- To revoke a token, open the menu on its row, select **Revoke**, then confirm. Revoking takes effect at once. The token stops working for every request, and you cannot undo it.
- You can have up to 20 tokens, including expired ones. Revoke an old token to create a new one when you reach the limit.
- **Last used** shows when a token last worked. It updates at most every 5 minutes.
- Administrators cannot see or revoke your tokens.

If a request fails with `401 UNAUTHORIZED`, the token is wrong, expired, revoked, or belongs to a deactivated user. Create a new token, or check the token you send.

## Keep the token secret

:::caution Treat a token like a password
Anyone who has the token can act as you, including deleting data, until you revoke it or it expires.

- Store the token in a password manager or in your script's secret store.
- Do not put the token in source code, screenshots, chat messages, or shared documents.
- Use a separate token for each script or agent, so you can revoke one without affecting the others.
- If a token leaks, revoke it at once in **Settings › Account › API access**, then create a new token.
:::

## Let an AI agent use a token

An agent that supports MCP should connect through [Connect an AI agent](connect-an-ai-agent) instead. That flow asks for consent and can be revoked in one place. Personal API tokens do not work on the MCP endpoint `/mcp`.

If the agent calls the REST API with a token:

1. Create a token for the agent only. Give it a name that says what the agent does.
2. Choose the shortest expiry that fits the task. Use **No expiry** only if the agent runs unattended for a long time.
3. Give the agent the token in its secret store or environment. Do not type the token into a prompt.
4. Revoke the token when the agent no longer needs it.

An agent with a token has your full rights in the app. It can delete data, and no review step stops it. If the agent makes a wrong change, revoke its token before it makes more changes.

## For administrators

- **Deactivating a user** stops all of that user's tokens at once. Deactivate the account in Cornerstone to cut off a person's access, including their tokens.
- **Disabling a person only at the sign-in provider** (for example in Authentik or Keycloak) does **not** stop their tokens. Deactivate the account in Cornerstone as well.
- **Changing a password** does **not** revoke tokens.
- **Restoring a backup** can bring back a token that was revoked after the backup was taken. An uploaded backup carries no tokens, so its users create them again. Administrators cannot see other users' tokens, so after a restore ask every user to check their own tokens in **Settings › Account › API access** and revoke any that should not work. To stop a person's tokens at once, deactivate their account.
- **A sign-in proxy in front of Cornerstone** must let requests to `/api/` through to Cornerstone without its own sign-in page, and must forward the `Authorization` header unchanged. Otherwise agents cannot reach the API. Cornerstone still checks every token.

## Errors

| Status | Error code | Meaning |
| --- | --- | --- |
| `401` | `UNAUTHORIZED` | The token is invalid, expired, revoked, or belongs to a deactivated user |
| `403` | `SESSION_REQUIRED` | The request needs a browser sign-in. Tokens cannot do this action |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many failed token attempts from your network. Wait for the time in the `Retry-After` header |

A valid token is not blocked by failed attempts from other clients. The rate limit is described in [Authentication Rate Limiting](/getting-started/configuration#authentication-rate-limiting).
