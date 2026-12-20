---
title: Connect an AI agent
sidebar_position: 4
---

# Connect an AI agent

Cornerstone can talk to AI agents through the Model Context Protocol (MCP). An agent such as a Claude app or Docker Sandboxes (`sbx`) asks you once to allow access. After that, the agent can read and change your Cornerstone data, as you, within the rights you allowed.

This guide covers:

- What your server needs before an agent can connect
- How to connect Docker Sandboxes (`sbx`) and Claude clients
- What the consent screen means and what an agent can reach
- How to review and revoke connected apps

:::info Two kinds of access, not interchangeable
- The MCP endpoint `/mcp` accepts only the access that an app gets through this consent flow. A personal API token does not work on `/mcp`.
- The REST API under `/api/*` does not accept the access that the consent flow gives. A `curl` command with that access gets `401 UNAUTHORIZED`. For scripts that call the REST API, create a personal API token instead. See [Use the API with a token](api-tokens).
:::

## Before you start

The MCP server runs on your Cornerstone instance. It needs a public address that agents can reach.

1. **Set `EXTERNAL_URL`** to the public address of your instance. Use the origin only, with `https://` and no path, query or fragment. For example, `https://cornerstone.example.com`.
2. **Run behind HTTPS.** Put a reverse proxy with a TLS certificate in front of Cornerstone, and forward requests to it. MCP clients need an `https://` address to sign in.
3. **Set `TRUST_PROXY=true`** when a reverse proxy sits in front of Cornerstone. This is the same setting the rest of the app needs behind a proxy. See [Reverse Proxy](/getting-started/configuration#reverse-proxy).
4. **Restart Cornerstone** after you change these variables. The server reads them at startup.

MCP is on by default. It stays inactive when `EXTERNAL_URL` is not set, and the server writes one line to its log that says why. An inactive server answers `/mcp` with `404 Not Found`.

:::caution Plain http does not work for MCP clients
MCP is active over `http://` only when `SECURE_COOKIES=false`. That setting is meant for local testing. An `http://` address on your home network turns MCP on, but clients built on the official MCP client library refuse to sign in to a plain-http address that is not on the same computer. Use `https://` for any instance that agents reach from another machine.
:::

To switch MCP off, set `MCP_ENABLED=false`. Existing connected apps stop working, and no new app can connect. The configuration reference lists all variables in [Configuration](/getting-started/configuration#mcp-and-ai-agents).

## Connect Docker Sandboxes (`sbx`)

`sbx` runs on your host computer, not inside a sandbox. Run these commands on the host, in this order.

1. Add Cornerstone as an MCP server:

   ```bash
   sbx mcp add <name> --url https://cornerstone.example.com/mcp
   ```

   Replace `<name>` with a short name, for example `cornerstone`. To ask for the admin scope as well, add `--scope admin`. Only administrators can grant that scope. See [Scopes](#scopes-what-an-app-can-do).

2. Sign in:

   ```bash
   sbx mcp auth <name>
   ```

3. Allow access in a browser on the host. Cornerstone shows its sign-in page (skipped if you are already signed in), then the consent screen. Select **Allow**. Your browser then goes to a local address on the host, and `sbx` receives the grant.

The consent screen shows the app name, the scopes it asks for, and where your browser goes after you decide. Select **Deny** to refuse. Nothing is shared with the app in that case.

## Connect a Claude client

### Claude Code

Run this command in a terminal:

```bash
claude mcp add --transport http cornerstone https://cornerstone.example.com/mcp
```

Start Claude Code, type `/mcp`, select `cornerstone`, and follow the browser steps to sign in. Claude Code stores the tokens and renews them for you.

### Claude desktop

Add a custom connector with the server URL `https://cornerstone.example.com/mcp`, then sign in when the app asks you to. The steps may differ between app versions, so check the current Claude help for the exact menu names.

### claude.ai

Open the connectors page of your claude.ai account and add a custom connector with the server URL `https://cornerstone.example.com/mcp`. Then sign in when claude.ai asks you to. The steps may differ, so check the current Claude help for the exact menu names.

:::caution claude.ai connects from the internet
claude.ai connects to your server from Anthropic's servers, not from your browser or your home network. Your instance must be reachable from the internet over HTTPS. An instance that only exists on your LAN works with Claude Code and `sbx` on the same network, but not with claude.ai. Custom connectors in Claude desktop may also connect this way; check the current Claude help.
:::

:::info Browser-based clients are not supported
Web pages that run their own JavaScript cannot call `/mcp` directly, because Cornerstone does not send the cross-origin headers those pages need. Use a desktop client, Claude Code, `sbx`, or the claude.ai connector, which connects from the server side.
:::

## Scopes: what an app can do

When an app asks for access, the consent screen lists the scopes it wants. A scope is a group of rights.

| Scope | Shown on the consent screen as | What it allows |
| --- | --- | --- |
| `project` | **All building data** | Read, change and delete your tasks, purchases, money, invoices, site diary and companies. Always included. |
| `admin` | **Administration** | Create and change user accounts, unlock and deactivate them, and create, delete and restore backups. Off by default. |

Some points about the scopes:

- An app always gets **All building data**. You cannot leave it out.
- Only an administrator can grant **Administration**. The consent screen offers it only when the app asks for the admin scope, and the box starts unchecked. When a member connects, the grant never includes it.
- The app acts as you. It has the same permissions you have. A member sees fewer tools than an administrator, because some tools need the admin role.
- Listing backups needs the admin role, but not the **Administration** scope. Creating, deleting and restoring backups need the scope.

### What an agent cannot reach

Some actions are never available to an agent, whatever scopes it has:

- Change your password, or edit your own account
- Create, list or revoke personal API tokens or DAV tokens
- Approve or refuse a consent request, or list or revoke connected apps
- Download or upload a backup file
- Send or receive file content: photos, Paperless-ngx documents, and reports as files (an agent can file a bank report in Paperless-ngx, see below, but never receives the file)

An agent cannot attach a photo or a PDF, and it cannot open the file itself. It can read the text that Paperless-ngx extracted from a document. Use the browser for the files.

## File a bank report in Paperless-ngx

The tool `post_source_reports_paperless_upload` builds the same bank report as the bank report wizard in [Bank Reports](../budget/bank-reports). It files the report in Paperless-ngx as new PDF documents. The tool needs the [Paperless-ngx integration](../documents/setup). Without it, the tool answers that Paperless-ngx is not configured.

The tool returns facts only: the Paperless-ngx task ids, the file names and sizes, the invoice count, the skipped documents and the warnings. It never returns the PDF. Find the documents in Paperless-ngx.

:::caution Every call files new documents
A repeated call files the report again. There is no duplicate check. If a call times out on the agent's side, check Paperless-ngx before you ask the agent to repeat it. The server may still finish and file the report. If a later part of a multi-file report fails, the error lists the task ids that were already filed.
:::

The call does not mark invoices as submitted. Do that in the wizard with **Mark as submitted**, or ask the agent to call `post_source_reports_mark_claimed`.

For AI-written texts, the agent first calls `post_source_reports_generate_content`. It then passes the cover letter and usage texts into the filing call. The Paperless-ngx tag, correspondent and document-type ids must exist. An unknown id is refused before anything is generated.

| Limit | What happens |
| --- | --- |
| One report at a time per server | A second call is refused. Wait 30 seconds, then retry. |
| Documents over 25 MB | Left out. The document is listed under skipped documents. |
| Attached documents over 75 MB in total | The call is refused. Leave out some documents or invoices, then try again. |
| Preparing the report | At most 45 seconds. If Paperless-ngx does not answer in time, the call fails and nothing is filed. |
| Title | 1 to 100 characters |

## Review and revoke connected apps

Connected apps are listed in **Settings › Account › Connected apps**. The card also shows the address you give to new apps.

- **Revoke** removes an app's access at once. Revoke cannot be undone: the app has to ask for access again.
- Connected apps do not expire. A grant stays until you revoke it, so review the list now and then.
- Refresh tokens rotate. Each time an app renews its access, it gets a new refresh token, and the old one stops working. If an app presents an old refresh token again, Cornerstone ends the grant. The app then has to ask you to allow it again.
- Access tokens last one hour. Apps renew them in the background, so you do not need to sign in again every hour.
- You can have up to 20 connected apps. Revoke one to connect another.
- The server accepts at most 10 new app registrations per hour from one address.

If an app loses its tokens, for example after a lost device or a reinstall, it has to ask for consent again. Revoke the old entry in **Connected apps** first, so the list stays accurate.

## Limits

| Limit | Value |
| --- | --- |
| Connected apps per user | 20 |
| Requests to `/mcp` | 300 per minute |
| New app registrations | 10 per hour per address |

The server also limits failed sign-in attempts. See [Authentication Rate Limiting](/getting-started/configuration#authentication-rate-limiting).

## Troubleshooting

**`404 Not Found` on `/mcp`.** MCP is not active. Check that `EXTERNAL_URL` is set to the public `https://` origin and that `MCP_ENABLED` is not `false`. Then restart Cornerstone and read the first log lines. The log says why MCP is inactive.

**Sign-in fails, or the client reports an insecure address.** The address uses `http://`. Put Cornerstone behind HTTPS, set `EXTERNAL_URL` to the `https://` address, and connect again.

**A tool is reported as unknown.** The tool is not available to your account or to this connection. Members do not see tools that need the admin role. Administrators see the user and backup tools that change data only when the app has the **Administration** scope; see the next entry.

**An admin tool asks you to sign in again.** You are an administrator, but the connected app has only the **All building data** scope. Connect it again and ask for the admin scope: for `sbx`, add it with `--scope admin`. For other apps, check **Administration** on the consent screen if the app offers it.

**The bank report tool answers that a report is being generated.** One report is built at a time. Wait 30 seconds and retry.

**The claude.ai connector cannot connect.** claude.ai connects from the internet. Check that the server is reachable on `https://` from outside your network.

## Related guides

- [Use the API with a token](api-tokens) -- for scripts that call the REST API
- [Users & Authentication](/guides/users/) -- roles and sign-in
- [Configuration](/getting-started/configuration) -- all environment variables
