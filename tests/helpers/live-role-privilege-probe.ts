const NETWORK_UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'EAI_AGAIN',
]);

/**
 * Returns true if the error (or any nested AggregateError/cause) represents
 * an offline/network-unreachable failure when probing a local PostgreSQL socket.
 */
export function isNetworkUnreachableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const errObj = error as {
    code?: unknown;
    errno?: unknown;
    cause?: unknown;
    errors?: unknown;
  };

  if (typeof errObj.code === 'string' && NETWORK_UNREACHABLE_CODES.has(errObj.code)) {
    return true;
  }

  if (typeof errObj.errno === 'string' && NETWORK_UNREACHABLE_CODES.has(errObj.errno)) {
    return true;
  }

  if (
    Array.isArray(errObj.errors) &&
    errObj.errors.some((nested) => isNetworkUnreachableError(nested))
  ) {
    return true;
  }

  if (errObj.cause !== undefined) {
    return isNetworkUnreachableError(errObj.cause);
  }

  return false;
}

/**
 * Probes live PostgreSQL reachability.
 * - When CI === 'true', any connection error fails loudly.
 * - Outside CI, only network-unreachable errors (ECONNREFUSED, ENOTFOUND, ETIMEDOUT, EHOSTUNREACH, EAI_AGAIN)
 *   skip the live probe; all other errors are rethrown.
 */
export async function probeLivePostgres(
  probeFn: () => Promise<unknown>,
  options?: { ci?: string },
): Promise<boolean> {
  const ciEnv = options !== undefined ? options.ci : process.env.CI;
  try {
    await probeFn();
    return true;
  } catch (error) {
    if (ciEnv === 'true' || !isNetworkUnreachableError(error)) {
      throw error;
    }
    return false;
  }
}
