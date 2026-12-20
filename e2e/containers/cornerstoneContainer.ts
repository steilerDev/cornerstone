import { GenericContainer, Wait } from 'testcontainers';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';

export interface CornerstoneContainerConfig {
  network: StartedNetwork;
  oidcPort?: number;
  /**
   * Extra environment variables merged over the base ones. Used by specs that need their own
   * container with a different server mode (e.g. MCP on: `MCP_ENABLED`, `EXTERNAL_URL`).
   */
  environment?: Record<string, string>;
}

export interface StartedCornerstoneContainer {
  container: StartedTestContainer;
  baseUrl: string;
}

/**
 * Starts a Cornerstone application container for E2E testing.
 * The container must be pre-built using `docker build -t cornerstone:e2e .`
 *
 * @param config - Configuration including Docker network and optional OIDC port
 * @returns Started container and its base URL
 */
export async function startCornerstoneContainer(
  config: CornerstoneContainerConfig,
): Promise<StartedCornerstoneContainer> {
  const { network, oidcPort, environment: extraEnvironment } = config;

  // Base environment variables
  const environment = {
    DATABASE_URL: '/app/data/cornerstone.db',
    SECURE_COOKIES: 'false',
    // Login rate limit is unit-tested on the server; E2E shards share one IP and many logins.
    AUTH_RATE_LIMIT_MAX: '1000',
    LOG_LEVEL: 'warn',
    NODE_ENV: 'production',
    TRUST_PROXY: 'true', // Enable proxy trust for X-Forwarded-* headers
  };

  // Add OIDC configuration if port is provided
  // Uses Docker network alias so the server can reach the OIDC provider container-to-container
  // The callback URL is derived from the incoming request (EXTERNAL_URL not set in E2E)
  if (oidcPort) {
    Object.assign(environment, {
      OIDC_ISSUER: 'http://oidc-server:8080/default',
      OIDC_CLIENT_ID: 'cornerstone-e2e',
      OIDC_CLIENT_SECRET: 'e2e-secret',
    });
  }

  if (extraEnvironment) Object.assign(environment, extraEnvironment);

  // Handle proxy configuration for npm access inside container if needed
  const caPath = '/usr/local/share/ca-certificates/proxy-ca.crt';
  const httpProxy = process.env.HTTP_PROXY;
  const httpsProxy = process.env.HTTPS_PROXY;

  let containerBuilder = new GenericContainer('cornerstone:e2e')
    .withNetwork(network)
    .withNetworkAliases('cornerstone-app')
    .withExposedPorts(3000)
    .withEnvironment(environment)
    .withWaitStrategy(Wait.forHttp('/api/health/ready', 3000).forStatusCode(200));

  // Add proxy configuration if available
  if (httpProxy || httpsProxy) {
    containerBuilder = containerBuilder
      .withEnvironment({
        HTTP_PROXY: httpProxy || '',
        HTTPS_PROXY: httpsProxy || '',
        NODE_EXTRA_CA_CERTS: '/tmp/proxy-ca.crt',
      })
      .withCopyFilesToContainer([{ source: caPath, target: '/tmp/proxy-ca.crt' }]);
  }

  const container = await containerBuilder.start();

  const mappedPort = container.getMappedPort(3000);
  const baseUrl = `http://localhost:${mappedPort}`;

  return {
    container,
    baseUrl,
  };
}
