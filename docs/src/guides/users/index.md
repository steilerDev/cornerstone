---
sidebar_position: 4
title: Users & Authentication
---

# Users & Authentication

Cornerstone supports two authentication methods: local accounts (email/password) and OIDC single sign-on.

## Authentication Methods

### Local Authentication

- Email and password login
- Passwords are hashed with bcrypt
- Secure session cookies with configurable duration

### OIDC Single Sign-On

Connect to your existing identity provider (Authentik, Keycloak, or any OpenID Connect provider) for seamless login. Admins create accounts first, then users link them via OIDC SSO on their first login.

See [OIDC Setup](oidc-setup) for detailed configuration instructions.

## User Profiles

Users can view and edit their profile:

- **Display name** -- how their name appears in the application
- **Password** -- local account users can change their password
- **Connected apps** -- apps such as AI agents that you allowed to work as you; review and revoke them under **Settings › Account › Connected apps**. See [Connect an AI agent](connect-an-ai-agent).

## Roles

| Role | Permissions |
|------|-------------|
| **Admin** | Full access including user management, role changes, and account deactivation |
| **Member** | Standard access to tasks and project features |

## Next Steps

- [OIDC Setup](oidc-setup) -- Connect your identity provider
- [Users](admin-panel) -- Manage users and roles
- [Use the API with a token](api-tokens) -- Let a script work in Cornerstone through the REST API
- [Connect an AI agent](connect-an-ai-agent) -- Let an AI agent connect through MCP, with consent and revocable access
