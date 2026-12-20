import fp from 'fastify-plugin';
import path from 'node:path';
import { LLM_PROVIDERS } from '@cornerstone/shared';
import type { IntegrationKey, LlmProvider } from '@cornerstone/shared';
import { MULTIPART_FILE_SIZE_CAP_MB } from '../constants.js';

// Type-safe configuration interface
export interface AppConfig {
  port: number;
  host: string;
  databaseUrl: string;
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  nodeEnv: string;
  sessionDuration: number; // seconds
  secureCookies: boolean;
  trustProxy: boolean;
  oidcIssuer?: string;
  oidcClientId?: string;
  oidcClientSecret?: string;
  oidcEnabled: boolean;
  /** Opt-in: create a `member` account on first OIDC login when no account matches (default off, see ADR-035) */
  oidcJitProvisioning: boolean;
  paperlessUrl?: string;
  paperlessExternalUrl?: string;
  paperlessApiToken?: string;
  paperlessFilterTag?: string;
  paperlessEnabled: boolean;
  externalUrl?: string;
  /** MCP_ENABLED: true/false when set explicitly; undefined = unset (counts as on). ADR-043 §2. */
  mcpEnabled?: boolean;
  photoStoragePath: string;
  photoMaxFileSizeMb: number;
  diaryDraftRetentionDays: number; // 0 = cleanup disabled
  currency: string;
  /** VAT/sales-tax rate as a fraction (e.g. 0.19 = 19%), configured via VAT_RATE env var. Default: 0.19. */
  vatRate: number;
  backupDir: string;
  backupCadence?: string;
  backupRetention?: number;
  /** Maximum size of an uploaded backup in MB (BACKUP_UPLOAD_MAX_SIZE_MB, default 20480) */
  backupUploadMaxSizeMb: number;
  llmBaseUrl?: string;
  llmApiKey?: string;
  llmModel?: string;
  llmRequestTimeoutMs: number;
  /**
   * Maximum output tokens per LLM call. Caps cost on runaway/inject-attack
   * calls and bounds latency. Default 16384 handles 100+ line invoices on
   * every supported provider. Increase if your invoices regularly exceed
   * this (the symptom is LLM_INVALID_RESPONSE with finishReason="length").
   */
  llmMaxTokens: number;
  /**
   * Provider profile that shapes the outbound request body. Set explicitly
   * via `LLM_PROVIDER`, otherwise auto-detected from `LLM_BASE_URL`, with
   * fallback to `'generic'`. See `services/llmGateway/providerProfiles.ts`.
   */
  llmProvider: LlmProvider;
  autoItemizeEnabled: boolean;
  /** Alias of autoItemizeEnabled — clearer name for LLM capabilities. Story #1901. */
  llmEnabled: boolean;
  /** Maximum login requests per IP per authRateLimitWindow. Default: 20. */
  authRateLimitMax: number;
  /** Time window for login rate limiting (ms library format, e.g. '15 minutes'). Default: '15 minutes'. */
  authRateLimitWindow: string;
}

/**
 * Environment variable names each Settings > Integrations card shows. Every name here must be
 * read by `getValue('...')` in `loadConfig` below (a test enforces it).
 */
export const INTEGRATION_ENV: {
  readonly [K in IntegrationKey]: {
    readonly required: readonly string[];
    readonly optional: readonly string[];
  };
} = {
  paperless: {
    required: ['PAPERLESS_URL', 'PAPERLESS_API_TOKEN'],
    optional: ['PAPERLESS_EXTERNAL_URL', 'PAPERLESS_FILTER_TAG'],
  },
  // LLM_API_KEY is required: llmEnabled needs all three (also for a local provider).
  ai: {
    required: ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'],
    optional: ['LLM_PROVIDER', 'LLM_REQUEST_TIMEOUT_MS', 'LLM_MAX_TOKENS'],
  },
  singleSignOn: {
    required: ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'],
    optional: ['OIDC_JIT_PROVISIONING'],
  },
  calendarContacts: { required: [], optional: [] },
  backups: {
    required: ['BACKUP_CADENCE'],
    optional: ['BACKUP_RETENTION', 'BACKUP_DIR', 'BACKUP_UPLOAD_MAX_SIZE_MB'],
  },
  diaryEvents: { required: [], optional: [] },
  money: { required: [], optional: ['CURRENCY', 'VAT_RATE'] },
  photos: { required: [], optional: ['PHOTO_STORAGE_PATH', 'PHOTO_MAX_FILE_SIZE_MB'] },
  publicAddress: { required: [], optional: ['EXTERNAL_URL', 'TRUST_PROXY', 'SECURE_COOKIES'] },
};

/** The photo upload limit uploads really enforce: min(setting, multipart cap), in bytes. */
export function effectivePhotoMaxFileSizeBytes(
  config: Pick<AppConfig, 'photoMaxFileSizeMb'>,
): number {
  return Math.min(config.photoMaxFileSizeMb, MULTIPART_FILE_SIZE_CAP_MB) * 1024 * 1024;
}

/** Startup warning text when PHOTO_MAX_FILE_SIZE_MB exceeds the multipart cap, else null. */
export function photoLimitWarning(config: Pick<AppConfig, 'photoMaxFileSizeMb'>): string | null {
  if (config.photoMaxFileSizeMb <= MULTIPART_FILE_SIZE_CAP_MB) return null;
  return `PHOTO_MAX_FILE_SIZE_MB=${config.photoMaxFileSizeMb} exceeds the ${MULTIPART_FILE_SIZE_CAP_MB} MB upload cap; photo uploads are limited to ${MULTIPART_FILE_SIZE_CAP_MB} MB`;
}

/**
 * One-line startup warning when the removed DIARY_AUTO_EVENTS is still set (any value, including
 * an empty string); else null. Never echoes the value. ADR-040 §8.
 */
export function diaryAutoEventsWarning(env: Record<string, string | undefined>): string | null {
  return env.DIARY_AUTO_EVENTS === undefined
    ? null
    : 'DIARY_AUTO_EVENTS is no longer used and has no effect; system events are always recorded. Remove it from your environment.';
}

// Type augmentation: makes fastify.config available across all routes/plugins
declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
  }
}

/**
 * Pure function to load and validate configuration from environment variables.
 * This function reads environment variables and returns a validated AppConfig object.
 *
 * @param env - Environment variables object (e.g., process.env)
 * @returns Validated AppConfig
 * @throws Error if configuration is invalid (lists all validation errors)
 */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const errors: string[] = [];

  // Helper to treat empty strings as undefined
  const getValue = (key: string): string | undefined => {
    const value = env[key];
    return value === '' ? undefined : value;
  };

  // Strictly parses an integer env var string. Unlike bare `parseInt`, which
  // silently truncates trailing garbage ('20abc' -> 20), decimals
  // ('20.9' -> 20), exponent notation ('1e3' -> 1), and whitespace padding
  // (' 20' -> 20), this only accepts an optional leading '-' followed by one
  // or more digits — nothing else. Returns NaN for anything else so callers
  // can keep using their existing `isNaN(...)` validation/error-message
  // logic unchanged. Sign and magnitude bounds (e.g. `>= 0`, `> 0`, PORT's
  // range) are intentionally left to each call site, exactly as before this
  // change — a leading '-' still parses to a real negative number so that
  // existing out-of-range error messages (e.g. "PORT must be in range
  // 0-65535") keep firing instead of being reclassified as "not a number."
  // DIARY_DRAFT_RETENTION_DAYS relies on 0 being a valid, meaningful value;
  // this helper permits zero and leaves the lower bound to the caller.
  const parseStrictInteger = (value: string): number => {
    return /^-?\d+$/.test(value) ? parseInt(value, 10) : NaN;
  };

  // Parse and validate PORT
  const portStr = getValue('PORT') ?? '3000';
  const port = parseStrictInteger(portStr);
  if (isNaN(port)) {
    errors.push(`PORT must be a valid number, got: ${portStr}`);
  } else if (port < 0 || port > 65535) {
    errors.push(`PORT must be in range 0-65535, got: ${port}`);
  }

  // HOST (simple string, no validation)
  const host = getValue('HOST') ?? '0.0.0.0';

  // DATABASE_URL (simple string, no validation)
  const databaseUrl = getValue('DATABASE_URL') ?? '/app/data/cornerstone.db';

  // Parse and validate LOG_LEVEL
  const logLevelStr = (getValue('LOG_LEVEL') ?? 'info').toLowerCase();
  const validLogLevels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
  if (!validLogLevels.includes(logLevelStr)) {
    errors.push(
      `LOG_LEVEL must be one of ${validLogLevels.join(', ')}, got: ${getValue('LOG_LEVEL')}`,
    );
  }
  const logLevel = logLevelStr as AppConfig['logLevel'];

  // NODE_ENV (simple string, no validation)
  const nodeEnv = getValue('NODE_ENV') ?? 'production';

  // Parse and validate SESSION_DURATION
  const sessionDurationStr = getValue('SESSION_DURATION') ?? '604800';
  const sessionDuration = parseStrictInteger(sessionDurationStr);
  if (isNaN(sessionDuration)) {
    errors.push(`SESSION_DURATION must be a valid number, got: ${sessionDurationStr}`);
  } else if (sessionDuration <= 0) {
    errors.push(`SESSION_DURATION must be greater than 0, got: ${sessionDuration}`);
  }

  // Parse and validate SECURE_COOKIES
  const secureCookiesStr = (getValue('SECURE_COOKIES') ?? 'true').toLowerCase();
  if (secureCookiesStr !== 'true' && secureCookiesStr !== 'false') {
    errors.push(`SECURE_COOKIES must be 'true' or 'false', got: ${getValue('SECURE_COOKIES')}`);
  }
  const secureCookies = secureCookiesStr === 'true';

  // Parse and validate TRUST_PROXY
  const trustProxyStr = (getValue('TRUST_PROXY') ?? 'false').toLowerCase();
  if (trustProxyStr !== 'true' && trustProxyStr !== 'false') {
    errors.push(`TRUST_PROXY must be 'true' or 'false', got: ${getValue('TRUST_PROXY')}`);
  }
  const trustProxy = trustProxyStr === 'true';

  // OIDC configuration (all optional)
  const oidcIssuer = getValue('OIDC_ISSUER');
  const oidcClientId = getValue('OIDC_CLIENT_ID');
  const oidcClientSecret = getValue('OIDC_CLIENT_SECRET');

  // OIDC is enabled when issuer, client ID, and client secret are set
  const oidcEnabled = !!(oidcIssuer && oidcClientId && oidcClientSecret);

  // Opt-in JIT provisioning of OIDC users (inert when OIDC is disabled)
  const oidcJitProvisioningStr = (getValue('OIDC_JIT_PROVISIONING') ?? 'false').toLowerCase();
  if (oidcJitProvisioningStr !== 'true' && oidcJitProvisioningStr !== 'false') {
    errors.push(
      `OIDC_JIT_PROVISIONING must be 'true' or 'false', got: ${getValue('OIDC_JIT_PROVISIONING')}`,
    );
  }
  const oidcJitProvisioning = oidcJitProvisioningStr === 'true';

  // MCP server and OAuth (ADR-043): undefined = unset, which counts as on
  const mcpEnabledRaw = getValue('MCP_ENABLED');
  let mcpEnabled: boolean | undefined = undefined;
  if (mcpEnabledRaw !== undefined) {
    const mcpEnabledStr = mcpEnabledRaw.toLowerCase();
    if (mcpEnabledStr !== 'true' && mcpEnabledStr !== 'false') {
      errors.push(`MCP_ENABLED must be 'true' or 'false', got: ${mcpEnabledRaw}`);
    } else {
      mcpEnabled = mcpEnabledStr === 'true';
    }
  }

  // Paperless-ngx configuration (all optional)
  const paperlessUrlRaw = getValue('PAPERLESS_URL');
  const paperlessApiToken = getValue('PAPERLESS_API_TOKEN');

  // Validate PAPERLESS_URL scheme to prevent SSRF via file://, ftp://, etc.
  let paperlessUrl: string | undefined = undefined;
  if (paperlessUrlRaw) {
    try {
      const parsed = new URL(paperlessUrlRaw);
      const allowedSchemes = ['http:', 'https:'];
      if (!allowedSchemes.includes(parsed.protocol)) {
        errors.push(
          `PAPERLESS_URL must use http or https scheme, got: ${parsed.protocol.replace(':', '')}`,
        );
      } else {
        paperlessUrl = paperlessUrlRaw;
      }
    } catch {
      errors.push(`PAPERLESS_URL must be a valid URL, got: ${paperlessUrlRaw}`);
    }
  }

  // Paperless-ngx external URL (optional, used for browser-facing links)
  const paperlessExternalUrlRaw = getValue('PAPERLESS_EXTERNAL_URL');
  let paperlessExternalUrl: string | undefined = undefined;
  if (paperlessExternalUrlRaw) {
    try {
      const parsed = new URL(paperlessExternalUrlRaw);
      const allowedSchemes = ['http:', 'https:'];
      if (!allowedSchemes.includes(parsed.protocol)) {
        errors.push(
          `PAPERLESS_EXTERNAL_URL must use http or https scheme, got: ${parsed.protocol.replace(':', '')}`,
        );
      } else {
        paperlessExternalUrl = paperlessExternalUrlRaw;
      }
    } catch {
      errors.push(`PAPERLESS_EXTERNAL_URL must be a valid URL, got: ${paperlessExternalUrlRaw}`);
    }
  }

  // Paperless-ngx is enabled when both URL and API token are set
  const paperlessEnabled = !!(paperlessUrl && paperlessApiToken);

  // Paperless-ngx filter tag (optional, tag name string)
  const paperlessFilterTag = getValue('PAPERLESS_FILTER_TAG');

  // Photo storage configuration
  const photoMaxFileSizeMbStr = getValue('PHOTO_MAX_FILE_SIZE_MB') ?? '20';
  const photoMaxFileSizeMb = parseStrictInteger(photoMaxFileSizeMbStr);
  if (isNaN(photoMaxFileSizeMb)) {
    errors.push(`PHOTO_MAX_FILE_SIZE_MB must be a valid number, got: ${photoMaxFileSizeMbStr}`);
  } else if (photoMaxFileSizeMb <= 0) {
    errors.push(`PHOTO_MAX_FILE_SIZE_MB must be greater than 0, got: ${photoMaxFileSizeMb}`);
  }

  const photoStoragePath =
    getValue('PHOTO_STORAGE_PATH') ?? path.join(path.dirname(databaseUrl), 'photos');

  // Parse and validate DIARY_DRAFT_RETENTION_DAYS
  const diaryDraftRetentionDaysStr = getValue('DIARY_DRAFT_RETENTION_DAYS') ?? '30';
  const diaryDraftRetentionDays = parseStrictInteger(diaryDraftRetentionDaysStr);
  if (isNaN(diaryDraftRetentionDays) || diaryDraftRetentionDays < 0) {
    errors.push(
      `DIARY_DRAFT_RETENTION_DAYS must be a non-negative integer, got: ${diaryDraftRetentionDaysStr}`,
    );
  }

  // EXTERNAL_URL — public-facing base URL (optional, for reverse-proxy setups)
  const externalUrlRaw = getValue('EXTERNAL_URL');
  let externalUrl: string | undefined = undefined;
  if (externalUrlRaw) {
    try {
      const parsed = new URL(externalUrlRaw);
      const allowedSchemes = ['http:', 'https:'];
      if (!allowedSchemes.includes(parsed.protocol)) {
        errors.push(
          `EXTERNAL_URL must use http or https scheme, got: ${parsed.protocol.replace(':', '')}`,
        );
      } else {
        // Strip trailing slash for consistent usage
        externalUrl = externalUrlRaw.replace(/\/+$/, '');
      }
    } catch {
      errors.push(`EXTERNAL_URL must be a valid URL, got: ${externalUrlRaw}`);
    }
  }

  // CURRENCY — ISO 4217 currency code (e.g. EUR, USD, CHF)
  const currencyRaw = (getValue('CURRENCY') ?? 'EUR').toUpperCase().trim();
  if (!/^[A-Z]{3}$/.test(currencyRaw)) {
    errors.push(`CURRENCY must be a 3-letter ISO 4217 code, got: ${getValue('CURRENCY')}`);
  }
  const currency = currencyRaw;

  // VAT_RATE — VAT/sales-tax rate as a fraction (0.19 = 19%), default matches
  // the historical hardcoded German rate.
  const vatRateStr = getValue('VAT_RATE') ?? '0.19';
  const vatRate = parseFloat(vatRateStr);
  if (isNaN(vatRate) || vatRate < 0 || vatRate > 1) {
    errors.push(
      `VAT_RATE must be a number between 0 and 1 (e.g. 0.19 for 19%), got: ${vatRateStr}`,
    );
  }

  // Backup configuration (all optional)
  const backupDir = getValue('BACKUP_DIR') ?? '/backups';
  const backupCadence = getValue('BACKUP_CADENCE');

  const backupRetentionStr = getValue('BACKUP_RETENTION');
  let backupRetention: number | undefined = undefined;
  if (backupRetentionStr !== undefined) {
    const parsed = parseStrictInteger(backupRetentionStr);
    if (isNaN(parsed) || parsed <= 0) {
      errors.push(`BACKUP_RETENTION must be a positive integer, got: ${backupRetentionStr}`);
    } else {
      backupRetention = parsed;
    }
  }

  const backupUploadMaxSizeStr = getValue('BACKUP_UPLOAD_MAX_SIZE_MB');
  let backupUploadMaxSizeMb = 20480;
  if (backupUploadMaxSizeStr !== undefined) {
    const parsed = parseStrictInteger(backupUploadMaxSizeStr);
    if (isNaN(parsed) || parsed <= 0) {
      errors.push(
        `BACKUP_UPLOAD_MAX_SIZE_MB must be a positive integer, got: ${backupUploadMaxSizeStr}`,
      );
    } else {
      backupUploadMaxSizeMb = parsed;
    }
  }

  // Validate that BACKUP_DIR is not a child of the app data directory
  const dataDir = path.dirname(databaseUrl);
  const resolvedBackupDir = path.resolve(backupDir);
  const resolvedDataDir = path.resolve(dataDir);
  if (
    resolvedBackupDir.startsWith(resolvedDataDir + path.sep) ||
    resolvedBackupDir === resolvedDataDir
  ) {
    errors.push(
      `BACKUP_DIR must not be the same as or a subdirectory of the app data directory (${dataDir})`,
    );
  }

  // LLM configuration (for auto-itemization via OpenAI-compatible gateway)
  const llmBaseUrl = getValue('LLM_BASE_URL');
  const llmApiKey = getValue('LLM_API_KEY');
  const llmModel = getValue('LLM_MODEL');

  // Validate LLM_BASE_URL scheme if provided
  if (llmBaseUrl) {
    try {
      const parsed = new URL(llmBaseUrl);
      const allowedSchemes = ['http:', 'https:'];
      if (!allowedSchemes.includes(parsed.protocol)) {
        errors.push(
          `LLM_BASE_URL must use http or https scheme, got: ${parsed.protocol.replace(':', '')}`,
        );
      }
    } catch {
      errors.push(`LLM_BASE_URL must be a valid URL, got: ${llmBaseUrl}`);
    }
  }

  // Parse and validate LLM_REQUEST_TIMEOUT_MS
  const llmRequestTimeoutMsStr = getValue('LLM_REQUEST_TIMEOUT_MS') ?? '30000';
  const llmRequestTimeoutMs = parseStrictInteger(llmRequestTimeoutMsStr);
  if (isNaN(llmRequestTimeoutMs) || llmRequestTimeoutMs <= 0) {
    errors.push(
      `LLM_REQUEST_TIMEOUT_MS must be a positive integer, got: ${llmRequestTimeoutMsStr}`,
    );
  }

  // Parse and validate LLM_MAX_TOKENS (default 16384 — handles 100+ line invoices
  // on every supported provider, stays under OpenAI gpt-4o-mini's 16K binding cap).
  const llmMaxTokensStr = getValue('LLM_MAX_TOKENS') ?? '16384';
  const llmMaxTokens = parseStrictInteger(llmMaxTokensStr);
  if (isNaN(llmMaxTokens) || llmMaxTokens <= 0) {
    errors.push(`LLM_MAX_TOKENS must be a positive integer, got: ${llmMaxTokensStr}`);
  }

  // Auto-itemization is enabled when all three LLM env vars are set
  const autoItemizeEnabled = !!(llmBaseUrl && llmApiKey && llmModel);

  // Resolve LLM provider: explicit env var wins, otherwise auto-detect from URL,
  // fall back to 'generic' when both are unavailable.
  const llmProviderEnv = getValue('LLM_PROVIDER');
  const validProviders = LLM_PROVIDERS;
  let llmProvider: LlmProvider = 'generic';
  if (llmProviderEnv) {
    const normalized = llmProviderEnv.trim().toLowerCase();
    if ((validProviders as readonly string[]).includes(normalized)) {
      llmProvider = normalized as LlmProvider;
    } else {
      errors.push(
        `LLM_PROVIDER must be one of ${validProviders.join(', ')}, got: ${llmProviderEnv}`,
      );
    }
  } else if (llmBaseUrl) {
    // Inline auto-detect — keep config plugin free of service imports.
    const url = llmBaseUrl.toLowerCase();
    if (url.includes('api.anthropic.com')) llmProvider = 'anthropic';
    else if (url.includes('api.openai.com')) llmProvider = 'openai';
    else if (url.includes('generativelanguage.googleapis.com')) llmProvider = 'gemini';
    else if (url.includes(':11434') || /\bollama\b/.test(url)) llmProvider = 'ollama';
  }

  // AUTH_RATE_LIMIT_MAX — maximum login requests per IP per window (positive integer)
  const authRateLimitMaxStr = getValue('AUTH_RATE_LIMIT_MAX') ?? '20';
  const authRateLimitMax = parseStrictInteger(authRateLimitMaxStr);
  if (isNaN(authRateLimitMax) || authRateLimitMax <= 0) {
    errors.push(`AUTH_RATE_LIMIT_MAX must be a positive integer, got: ${authRateLimitMaxStr}`);
  }

  // AUTH_RATE_LIMIT_WINDOW — time window for login rate limiting (ms library format)
  // Accepts: '15 minutes', '1h', '30s', '2 days', etc.
  const authRateLimitWindowStr = getValue('AUTH_RATE_LIMIT_WINDOW') ?? '15 minutes';
  const AUTH_RATE_LIMIT_WINDOW_PATTERN =
    /^\d+(\.\d+)? *(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/i;
  if (!AUTH_RATE_LIMIT_WINDOW_PATTERN.test(authRateLimitWindowStr)) {
    errors.push(
      `AUTH_RATE_LIMIT_WINDOW must be a valid duration string (e.g. '15 minutes', '1h'), got: ${authRateLimitWindowStr}`,
    );
  } else if (parseFloat(authRateLimitWindowStr) <= 0) {
    errors.push(
      `AUTH_RATE_LIMIT_WINDOW must have a positive duration (zero magnitude is not allowed), got: ${authRateLimitWindowStr}`,
    );
  }

  // If there are any validation errors, throw a single error listing all of them
  if (errors.length > 0) {
    throw new Error(`Configuration validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  return {
    port,
    host,
    databaseUrl,
    logLevel,
    nodeEnv,
    sessionDuration,
    secureCookies,
    trustProxy,
    oidcIssuer,
    oidcClientId,
    oidcClientSecret,
    oidcEnabled,
    oidcJitProvisioning,
    externalUrl,
    mcpEnabled,
    paperlessUrl,
    paperlessExternalUrl,
    paperlessApiToken,
    paperlessFilterTag,
    paperlessEnabled,
    photoStoragePath,
    photoMaxFileSizeMb,
    diaryDraftRetentionDays,
    currency,
    vatRate,
    backupDir,
    backupCadence,
    backupRetention,
    backupUploadMaxSizeMb,
    llmBaseUrl,
    llmApiKey,
    llmModel,
    llmRequestTimeoutMs,
    llmMaxTokens,
    llmProvider,
    autoItemizeEnabled,
    llmEnabled: autoItemizeEnabled, // Alias for clearer naming
    authRateLimitMax,
    authRateLimitWindow: authRateLimitWindowStr,
  };
}

export default fp(
  async function configPlugin(fastify) {
    // Load and validate configuration
    const config = loadConfig(process.env);

    const photoWarning = photoLimitWarning(config);
    if (photoWarning) fastify.log.warn(photoWarning);

    const diaryEventsWarning = diaryAutoEventsWarning(process.env);
    if (diaryEventsWarning) fastify.log.warn(diaryEventsWarning);

    // Log the configuration (excluding sensitive values like oidcClientSecret, llmApiKey)
    fastify.log.info(
      {
        port: config.port,
        host: config.host,
        databaseUrl: config.databaseUrl,
        logLevel: config.logLevel,
        nodeEnv: config.nodeEnv,
        sessionDuration: config.sessionDuration,
        secureCookies: config.secureCookies,
        trustProxy: config.trustProxy,
        externalUrl: config.externalUrl,
        mcpEnabled: config.mcpEnabled,
        oidcEnabled: config.oidcEnabled,
        oidcIssuer: config.oidcIssuer,
        oidcJitProvisioning: config.oidcJitProvisioning,
        paperlessEnabled: config.paperlessEnabled,
        paperlessUrl: config.paperlessUrl,
        paperlessFilterTag: config.paperlessFilterTag,
        photoStoragePath: config.photoStoragePath,
        photoMaxFileSizeMb: config.photoMaxFileSizeMb,
        diaryDraftRetentionDays: config.diaryDraftRetentionDays,
        currency: config.currency,
        vatRate: config.vatRate,
        backupDir: config.backupDir,
        autoItemizeEnabled: config.autoItemizeEnabled,
        llmProvider: config.llmProvider,
        llmMaxTokens: config.llmMaxTokens,
        authRateLimitMax: config.authRateLimitMax,
        authRateLimitWindow: config.authRateLimitWindow,
      },
      'Configuration loaded',
    );

    // Decorate Fastify instance with the config
    fastify.decorate('config', config);
  },
  {
    name: 'config',
  },
);
