#!/usr/bin/env node
/**
 * scripts/init-ci-roles.mjs
 * Initializes least-privilege PostgreSQL roles (ownlight_migrator, ownlight_app,
 * ownlight_retention) against a PostgreSQL instance using the Node postgres client
 * so CI does not depend on a runner-installed psql binary.
 */
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/;

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
export function assertValidIdentifier(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`Invalid PostgreSQL identifier for ${label}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function quoteLiteral(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('PostgreSQL password literal must be a non-empty string.');
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * @param {{
 *   dbName: string;
 *   adminUser: string;
 *   migratorUser: string;
 *   migratorPassword: string;
 *   appUser: string;
 *   appPassword: string;
 *   retentionUser: string;
 * }} config
 * @returns {string[]}
 */
export function buildCiRoleStatements(config) {
  const dbName = assertValidIdentifier(config.dbName, 'POSTGRES_DB');
  const adminUser = assertValidIdentifier(config.adminUser, 'POSTGRES_USER');
  const migratorUser = assertValidIdentifier(config.migratorUser, 'POSTGRES_MIGRATOR_USER');
  const appUser = assertValidIdentifier(config.appUser, 'POSTGRES_APP_USER');
  const retentionUser = assertValidIdentifier(config.retentionUser, 'POSTGRES_RETENTION_USER');

  const migratorPwd = quoteLiteral(config.migratorPassword);
  const appPwd = quoteLiteral(config.appPassword);

  return [
    `DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${migratorUser}') THEN
        CREATE ROLE "${migratorUser}" WITH LOGIN PASSWORD ${migratorPwd} NOSUPERUSER NOCREATEDB NOCREATEROLE;
      ELSE
        ALTER ROLE "${migratorUser}" WITH LOGIN PASSWORD ${migratorPwd} NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF;
    END $$;`,
    `DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${appUser}') THEN
        CREATE ROLE "${appUser}" WITH LOGIN PASSWORD ${appPwd} NOSUPERUSER NOCREATEDB NOCREATEROLE;
      ELSE
        ALTER ROLE "${appUser}" WITH LOGIN PASSWORD ${appPwd} NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF;
    END $$;`,
    `DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${retentionUser}') THEN
        CREATE ROLE "${retentionUser}" WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF;
    END $$;`,
    `GRANT "${migratorUser}" TO "${adminUser}";`,
    `GRANT CONNECT, CREATE ON DATABASE "${dbName}" TO "${migratorUser}";`,
    `GRANT CONNECT ON DATABASE "${dbName}" TO "${appUser}";`,
    `GRANT ALL ON SCHEMA public TO "${migratorUser}";`,
    `GRANT USAGE, CREATE ON SCHEMA public TO "${migratorUser}";`,
    `ALTER SCHEMA public OWNER TO "${migratorUser}";`,
    `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`,
    `REVOKE CREATE ON SCHEMA public FROM "${appUser}";`,
    `REVOKE CREATE ON SCHEMA public FROM "${retentionUser}";`,
    `GRANT USAGE ON SCHEMA public TO "${appUser}";`,
    `GRANT USAGE ON SCHEMA public TO "${retentionUser}";`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appUser}";`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appUser}";`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${migratorUser}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${appUser}";`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${migratorUser}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${appUser}";`,
    `DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'audit_events') THEN
        REVOKE UPDATE, DELETE ON audit_events FROM "${appUser}";
        GRANT SELECT, INSERT ON audit_events TO "${appUser}";
      END IF;
    END $$;`,
  ];
}

/**
 * @param {{
 *   host: string;
 *   port: string;
 *   dbName: string;
 *   adminUser: string;
 *   adminPassword: string;
 *   adminUrl?: string;
 *   migratorUser: string;
 *   migratorPassword: string;
 *   appUser: string;
 *   appPassword: string;
 *   retentionUser: string;
 * }} config
 * @returns {Promise<void>}
 */
export async function initCiRoles(config) {
  const statements = buildCiRoleStatements(config);
  const adminUrl =
    config.adminUrl ||
    `postgresql://${encodeURIComponent(config.adminUser)}:${encodeURIComponent(config.adminPassword)}@${config.host}:${config.port}/${config.dbName}`;

  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    for (const stmt of statements) {
      await sql.unsafe(stmt);
    }
  } finally {
    await sql.end();
  }
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  const config = {
    host: process.env.POSTGRES_HOST || '127.0.0.1',
    port: process.env.POSTGRES_PORT || '5432',
    dbName: process.env.POSTGRES_DB || 'ownlight_test',
    adminUser: process.env.POSTGRES_USER || 'postgres',
    adminPassword: process.env.POSTGRES_PASSWORD || '',
    migratorUser: process.env.POSTGRES_MIGRATOR_USER || 'ownlight_migrator',
    migratorPassword: process.env.POSTGRES_MIGRATOR_PASSWORD || '',
    appUser: process.env.POSTGRES_APP_USER || 'ownlight_app',
    appPassword: process.env.POSTGRES_APP_PASSWORD || '',
    retentionUser: process.env.POSTGRES_RETENTION_USER || 'ownlight_retention',
  };

  if (!config.adminPassword || !config.migratorPassword || !config.appPassword) {
    console.error(
      'FATAL: POSTGRES_PASSWORD, POSTGRES_MIGRATOR_PASSWORD, and POSTGRES_APP_PASSWORD must be set.',
    );
    process.exit(1);
  }

  try {
    await initCiRoles(config);
    console.log(
      `PostgreSQL CI roles initialized: ${config.migratorUser} (DDL), ${config.appUser} (DML-only), ${config.retentionUser}.`,
    );
    process.exit(0);
  } catch (err) {
    console.error(
      'CI role initialization failed:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  }
}
