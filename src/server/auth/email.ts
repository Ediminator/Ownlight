import crypto from 'node:crypto';
import net from 'node:net';
import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { env } from '@/env';
import type { DbClient } from '@/server/db/client';
import {
  isSmtpPrivateHostsAllowedFromEnv,
  nonEmpty,
  resolveEnvSmtpConfig,
  type SmtpResolvedConfig,
} from '@/server/email/smtp-env';
import type { DnsLookupFn } from '@/server/email/smtp-ssrf';

let testTransporterOverride: Transporter | null = null;
let cachedTransporter: Transporter | null = null;
let cachedFingerprint: string | null = null;
let cachedPass: string | undefined;

export interface GetMailTransporterOptions {
  dbClient?: DbClient;
  config?: SmtpResolvedConfig;
  socketDeps?: SmtpSocketDependencies;
}

export interface SmtpSocketDependencies {
  lookup?: DnsLookupFn;
  connect?: (options: { host: string; port: number }) => net.Socket;
}

/**
 * Computes a SHA-256 fingerprint over the resolved SMTP configuration and TLS policy
 * so the Nodemailer transporter rebuilds automatically whenever settings change.
 */
export function computeSmtpConfigFingerprint(
  config: SmtpResolvedConfig,
  isProd: boolean,
  allowPrivateHosts: boolean,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        source: config.source,
        host: config.host,
        resolvedAddresses: config.resolvedAddresses ?? null,
        port: config.port,
        securityMode: config.securityMode,
        user: config.user ?? null,
        hasPassword: Boolean(config.pass),
        fromEmail: config.fromEmail,
        fromName: config.fromName ?? null,
        replyToEmail: config.replyToEmail ?? null,
        isProd,
        allowPrivateHosts,
      }),
    )
    .digest('hex');
}

function createSsrfGuardedGetSocket(
  originalHost: string,
  port: number,
  isProd: boolean,
  allowPrivateHosts: boolean,
  socketDeps?: SmtpSocketDependencies,
): NonNullable<SMTPTransport.Options['getSocket']> {
  return (_socketOptions, callback) => {
    let settled = false;
    const finish = (err: Error | null, socketOptions?: { connection: net.Socket }) => {
      if (settled) return;
      settled = true;
      callback(err, socketOptions);
    };

    void (async () => {
      try {
        const { validateSmtpHostAndPort } = await import('@/server/email/smtp-ssrf');
        const validated = await validateSmtpHostAndPort(originalHost, port, {
          allowPrivateHosts,
          isProduction: isProd,
          requireDnsResolution: true,
          lookup: socketDeps?.lookup,
        });

        const targetIp = validated.resolvedAddresses[0];
        if (!targetIp || net.isIP(targetIp) === 0) {
          finish(new Error('SMTP host failed SSRF IP validation at connect time.'));
          return;
        }

        const connectFn = socketDeps?.connect ?? ((opts) => net.connect(opts));
        const socket = connectFn({ host: targetIp, port });

        const timer = setTimeout(() => {
          cleanup();
          socket.destroy();
          finish(new Error('SMTP socket connection timed out.'));
        }, 10_000);

        const onConnect = () => {
          cleanup();
          finish(null, { connection: socket });
        };

        const onError = (err: Error) => {
          cleanup();
          socket.destroy();
          finish(err);
        };

        const cleanup = () => {
          clearTimeout(timer);
          socket.removeListener('connect', onConnect);
          socket.removeListener('error', onError);
        };

        socket.once('connect', onConnect);
        socket.once('error', onError);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  };
}

/**
 * Builds hardened Nodemailer SMTP transport options with explicit timeouts, strict TLS policy,
 * IP pinning (`tls.servername` preserved for SNI), and a `getSocket` SSRF re-validation hook
 * so Nodemailer never runs an unvalidated DNS lookup or connects to a rebound private/metadata IP.
 */
export function buildNodemailerTransportOptions(
  config: SmtpResolvedConfig,
  isProd: boolean,
  allowPrivateHosts: boolean,
  socketDeps?: SmtpSocketDependencies,
): SMTPTransport.Options {
  if (config.securityMode === 'none' && isProd && !allowPrivateHosts) {
    throw new Error(
      'SMTP security mode "none" is not permitted in production unless SMTP_ALLOW_PRIVATE_HOSTS=true.',
    );
  }

  const auth = config.user && config.pass ? { user: config.user, pass: config.pass } : undefined;
  const originalHost = config.host;
  const pinnedIp = config.resolvedAddresses?.find((addr) => net.isIP(addr) !== 0);

  const tlsOptions: NonNullable<SMTPTransport.Options['tls']> = {
    rejectUnauthorized: isProd,
  };
  if (net.isIP(originalHost) === 0) {
    tlsOptions.servername = originalHost;
  }

  const baseOptions: SMTPTransport.Options = {
    host: config.source === 'db' && pinnedIp ? pinnedIp : originalHost,
    port: config.port,
    secure: config.securityMode === 'tls',
    auth,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    tls: tlsOptions,
  };

  if (config.source === 'db') {
    baseOptions.getSocket = createSsrfGuardedGetSocket(
      originalHost,
      config.port,
      isProd,
      allowPrivateHosts,
      socketDeps,
    );
  }

  if (config.securityMode === 'starttls') {
    baseOptions.requireTLS = isProd;
  } else if (config.securityMode === 'none') {
    baseOptions.ignoreTLS = true;
  }

  return baseOptions;
}

async function loadSmtpConfig(dbClient?: DbClient): Promise<SmtpResolvedConfig> {
  const shouldSkipDbInPureUnitTest =
    !dbClient && process.env.NODE_ENV === 'test' && process.env.USE_PGLITE !== 'true';

  if (shouldSkipDbInPureUnitTest) {
    return resolveEnvSmtpConfig();
  }

  const { resolveSmtpConfig } = await import('@/server/email/smtp-resolver');
  return resolveSmtpConfig(dbClient);
}

/**
 * Returns the active Nodemailer transporter, keyed by SMTP config fingerprint.
 * Resolves enabled DB `smtp_settings` (with vault decryption & SSRF check) or falls back to `env.SMTP_*`.
 */
export async function getMailTransporter(
  options: GetMailTransporterOptions = {},
): Promise<Transporter> {
  if (testTransporterOverride) {
    return testTransporterOverride;
  }

  const config = options.config ?? (await loadSmtpConfig(options.dbClient));
  const isProd = process.env.NODE_ENV === 'production';
  const allowPrivateHosts = isSmtpPrivateHostsAllowedFromEnv();

  const fingerprint = computeSmtpConfigFingerprint(config, isProd, allowPrivateHosts);
  if (cachedTransporter && cachedFingerprint === fingerprint && cachedPass === config.pass) {
    return cachedTransporter;
  }

  const transportOptions = buildNodemailerTransportOptions(
    config,
    isProd,
    allowPrivateHosts,
    options.socketDeps,
  );
  cachedTransporter = nodemailer.createTransport(transportOptions);
  cachedFingerprint = fingerprint;
  cachedPass = config.pass;
  return cachedTransporter;
}

/**
 * Clears the cached Nodemailer transporter so the next send rebuilds from fresh config.
 */
export function resetMailTransporter(): void {
  cachedTransporter = null;
  cachedFingerprint = null;
  cachedPass = undefined;
}

export function setTestTransporter(transporter: Transporter | null): void {
  testTransporterOverride = transporter;
  if (transporter === null) {
    resetMailTransporter();
  }
}

export function getTestTransporter(): Transporter | null {
  return testTransporterOverride;
}

export interface RecipientAddress {
  address: string;
  name?: string;
}

export interface SendEmailOptions {
  from?: string;
  replyTo?: string | RecipientAddress;
  to: string | RecipientAddress;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  transporter?: Transporter;
  dbClient?: DbClient;
}

/**
 * Validates any email header value, rejecting CR, LF, and NUL bytes to prevent header injection (AC-4).
 */
export function validateHeaderValue(value: string, fieldName = 'header'): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid email ${fieldName}: must be a string`);
  }
  if (/[\r\n\x00]/.test(value)) {
    throw new Error(
      `Invalid email ${fieldName}: contains prohibited CR, LF, or null-byte characters`,
    );
  }
  return value;
}

function validateHeaderName(name: string): string {
  if (!name || typeof name !== 'string' || /[\r\n\x00:\s]/.test(name)) {
    throw new Error('Invalid email header name: contains prohibited characters');
  }
  return name;
}

/**
 * Validates a recipient address, rejecting header delimiters and newlines (AC-13).
 */
export function validateRecipientAddress(recipient: string | RecipientAddress): string {
  const raw = typeof recipient === 'string' ? recipient : recipient.address;
  if (!raw || typeof raw !== 'string') {
    throw new Error('Invalid recipient email address: missing or not a string');
  }

  const address = raw.trim();

  // Reject header injection delimiters and line breaks (AC-13)
  if (/[\r\n,;\x00<>]/.test(address)) {
    throw new Error(
      'Invalid recipient email address: contains prohibited header delimiters or line breaks',
    );
  }

  // Length check (RFC 5321)
  if (address.length > 254) {
    throw new Error('Invalid recipient email address: exceeds maximum 254 characters');
  }

  // Basic email structure validation
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    throw new Error('Invalid recipient email address format');
  }

  return address;
}

function formatFromAddress(fromName: string | undefined, fromEmail: string): string {
  const cleanEmail = validateRecipientAddress(fromEmail);
  if (!fromName) {
    return cleanEmail;
  }
  const cleanName = validateHeaderValue(fromName, 'fromName').replace(/[<>"]/g, '').trim();
  return cleanName ? `${cleanName} <${cleanEmail}>` : cleanEmail;
}

export interface SendEmailResult {
  messageId?: string;
}

export async function sendEmail({
  from,
  replyTo,
  to,
  subject,
  text,
  html,
  headers,
  transporter,
  dbClient,
}: SendEmailOptions): Promise<SendEmailResult> {
  const validatedAddress = validateRecipientAddress(to);
  if (typeof to === 'object' && to.name !== undefined) {
    validateHeaderValue(to.name, 'to.name');
  }

  const validatedSubject = validateHeaderValue(subject, 'subject');

  if (from !== undefined) {
    validateHeaderValue(from, 'from');
  }

  let validatedReplyTo: string | { address: string; name?: string } | undefined;
  if (replyTo !== undefined) {
    if (typeof replyTo === 'string') {
      validatedReplyTo = validateHeaderValue(replyTo, 'replyTo');
    } else {
      const addr = validateRecipientAddress(replyTo);
      const name =
        replyTo.name !== undefined ? validateHeaderValue(replyTo.name, 'replyTo.name') : undefined;
      validatedReplyTo = name !== undefined ? { address: addr, name } : { address: addr };
    }
  }

  let validatedHeaders: Record<string, string> | undefined;
  if (headers !== undefined) {
    validatedHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      const cleanKey = validateHeaderName(key);
      const cleanValue = validateHeaderValue(value, `header "${cleanKey}"`);
      Object.assign(validatedHeaders, { [cleanKey]: cleanValue });
    }
  }

  let defaultFrom = 'noreply@example.com';
  let defaultReplyTo: string | undefined;
  let mailer: Transporter;

  if (transporter) {
    mailer = transporter;
    try {
      defaultFrom = nonEmpty(env.SMTP_FROM) ?? 'noreply@example.com';
    } catch {
      defaultFrom = nonEmpty(process.env.SMTP_FROM) ?? 'noreply@example.com';
    }
  } else {
    const config = await loadSmtpConfig(dbClient);
    mailer = await getMailTransporter({ dbClient, config });
    defaultFrom = formatFromAddress(config.fromName, config.fromEmail);
    defaultReplyTo = config.replyToEmail
      ? validateHeaderValue(config.replyToEmail, 'replyTo')
      : undefined;
  }

  const resolvedFrom = from ?? defaultFrom;
  validateHeaderValue(resolvedFrom, 'from');

  const mailOptions: {
    from: string;
    replyTo?: string | { address: string; name?: string };
    to: string | { address: string; name?: string };
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  } = {
    from: resolvedFrom,
    to:
      typeof to === 'string'
        ? validatedAddress
        : to.name !== undefined
          ? { address: validatedAddress, name: to.name }
          : { address: validatedAddress },
    subject: validatedSubject,
    text,
  };

  const finalReplyTo = validatedReplyTo ?? defaultReplyTo;
  if (finalReplyTo !== undefined) {
    mailOptions.replyTo = finalReplyTo;
  }

  if (html !== undefined) {
    mailOptions.html = html;
  }

  if (validatedHeaders !== undefined) {
    mailOptions.headers = validatedHeaders;
  }

  const info: unknown = await mailer.sendMail(mailOptions);
  const messageId =
    info &&
    typeof info === 'object' &&
    'messageId' in info &&
    typeof (info as { messageId?: unknown }).messageId === 'string'
      ? (info as { messageId: string }).messageId.slice(0, 255)
      : undefined;

  return { messageId };
}
