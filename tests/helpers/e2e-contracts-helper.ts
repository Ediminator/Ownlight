import { createHash } from 'node:crypto';
import { type PGlite } from '@electric-sql/pglite';
import { E2E_PROJECT_BOOKED_ID } from './e2e-projects-helper';

export const E2E_CONTRACT_TEMPLATE_WEDDING_ID = '01920000-0000-7000-8000-000000000401';
export const E2E_CONTRACT_TEMPLATE_PORTRAIT_ID = '01920000-0000-7000-8000-000000000402';
export const E2E_COUNTERSIGN_CONTRACT_ID = '01920000-0000-7000-8000-000000000411';

export const E2E_PUBLIC_SIGN_PRESIGNED_ID = '01920000-0000-7000-8000-000000000421';
export const E2E_PUBLIC_SIGN_PRESIGNED_TOKEN = 'e2e-public-sign-presigned-token-0001';

export const E2E_PUBLIC_SIGN_DE_ID = '01920000-0000-7000-8000-000000000422';
export const E2E_PUBLIC_SIGN_DE_TOKEN = 'e2e-public-sign-german-token-0002';

export const E2E_PUBLIC_SIGN_EXPIRED_ID = '01920000-0000-7000-8000-000000000423';
export const E2E_PUBLIC_SIGN_EXPIRED_TOKEN = 'e2e-public-sign-expired-token-0003';

export const E2E_PUBLIC_SIGN_REVOKED_ID = '01920000-0000-7000-8000-000000000424';
export const E2E_PUBLIC_SIGN_REVOKED_TOKEN = 'e2e-public-sign-revoked-token-0004';

export const E2E_PUBLIC_SIGN_EXPLICIT_ID = '01920000-0000-7000-8000-000000000425';
export const E2E_PUBLIC_SIGN_EXPLICIT_TOKEN = 'e2e-public-sign-explicit-token-0005';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export async function seedAllE2eContracts(pglite: PGlite): Promise<void> {
  const now = new Date().toISOString();

  // 1. Seed wedding and portrait templates with E2E-isolated slugs
  const weddingCheck = await pglite.query<{ id: string }>(
    `SELECT id FROM contract_templates WHERE id = $1`,
    [E2E_CONTRACT_TEMPLATE_WEDDING_ID],
  );
  if (weddingCheck.rows.length === 0) {
    await pglite.query(
      `INSERT INTO contract_templates (
        id, name, slug, description, project_type_key, content_en, content_de,
        is_default, is_active, created_at, updated_at
      ) VALUES (
        $1,
        'E2E Wedding Photography Contract',
        'e2e-wedding-contract-template',
        'E2E seeded wedding agreement template.',
        'wedding',
        $2,
        $3,
        false,
        true,
        $4,
        $4
      )`,
      [
        E2E_CONTRACT_TEMPLATE_WEDDING_ID,
        '# Wedding Photography Agreement\n\nClient: {{client.name}}\nPackage: {{package.name}}\nDeliverables: {{package.deliverables}}\nAdd-ons: {{package.addons}}\nSubtotal: {{package.subtotal}}\nTax: {{package.tax}}\nTotal: {{package.total}}\nNotes: {{project.notes}}',
        '# Hochzeitsfotografie-Vertrag\n\nKunde: {{client.name}}\nPaket: {{package.name}}\nLeistungen: {{package.deliverables}}\nZusatzoptionen: {{package.addons}}\nNetto: {{package.subtotal}}\nUSt: {{package.tax}}\nGesamt: {{package.total}}\nHinweise: {{project.notes}}',
        now,
      ],
    );
  }

  const portraitCheck = await pglite.query<{ id: string }>(
    `SELECT id FROM contract_templates WHERE id = $1`,
    [E2E_CONTRACT_TEMPLATE_PORTRAIT_ID],
  );
  if (portraitCheck.rows.length === 0) {
    await pglite.query(
      `INSERT INTO contract_templates (
        id, name, slug, description, project_type_key, content_en, content_de,
        is_default, is_active, created_at, updated_at
      ) VALUES (
        $1,
        'E2E Portrait Session Agreement',
        'e2e-portrait-contract-template',
        'E2E seeded portrait session template.',
        'portrait',
        $2,
        $3,
        false,
        true,
        $4,
        $4
      )`,
      [
        E2E_CONTRACT_TEMPLATE_PORTRAIT_ID,
        '# Portrait Session Agreement\n\nClient: {{client.name}}\nProject: {{project.title}}\nNotes: {{project.notes}}',
        '# Portrait-Shooting-Vertrag\n\nKunde: {{client.name}}\nProjekt: {{project.title}}\nHinweise: {{project.notes}}',
        now,
      ],
    );
  }

  // 2. Seed a contract in 'signed_by_client' status on E2E_PROJECT_BOOKED_ID for AC-6 countersign E2E test
  const bookedProjectRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1`,
    [E2E_PROJECT_BOOKED_ID],
  );

  if (bookedProjectRes.rows.length > 0 && bookedProjectRes.rows[0]) {
    const clientId = bookedProjectRes.rows[0].client_id;
    const contractCheck = await pglite.query<{ id: string }>(
      `SELECT id FROM contracts WHERE id = $1`,
      [E2E_COUNTERSIGN_CONTRACT_ID],
    );

    if (contractCheck.rows.length === 0) {
      await pglite.query(
        `INSERT INTO contracts (
          id, project_id, client_id, template_id, contract_number, title, locale, status,
          rendered_body, merge_values_snapshot, canonical_body_sha256, valid_until,
          token_hash, sent_at, client_signed_at, client_signer_name, client_signer_email,
          client_signature_type, client_signature_data, client_ip_anonymized, client_user_agent,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, 'CTR-2026-0901', 'Corporate Campaign Contract', 'en', 'signed_by_client',
          'Commercial photography contract agreed between Studio and Client.',
          '{}'::jsonb,
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          '2099-01-01T23:59:59.000Z',
          'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          $5,
          '2026-06-02T14:30:00.000Z',
          'Alex Morgan',
          'alex.morgan@example.com',
          'typed',
          'Alex Morgan',
          '192.0.2.0/24',
          'Mozilla/5.0 E2E',
          $5,
          $5
        )`,
        [
          E2E_COUNTERSIGN_CONTRACT_ID,
          E2E_PROJECT_BOOKED_ID,
          clientId,
          E2E_CONTRACT_TEMPLATE_PORTRAIT_ID,
          now,
        ],
      );
    }

    // 3. Seed isolated public signing contracts for TASK-0070 E2E tests
    const publicSigningFixtures = [
      {
        id: E2E_PUBLIC_SIGN_PRESIGNED_ID,
        contractNumber: 'CTR-2026-0911',
        title: 'Editorial Portrait Contract',
        locale: 'en',
        status: 'sent',
        body: '# Editorial Portrait Agreement\n\nThis agreement governs photography services between **Solstice Studio** and the Client.\n\n## Deliverables\n- **Session**: 4 hours studio session\n- 60 retouched digital photographs\n\n## Terms\nAll terms apply per studio policy.',
        snapshot: {
          'package.name': 'Editorial Portrait Package',
          'package.deliverables': '• 4 hours studio session\n• 60 retouched photographs',
          'package.addons': '• Fine Art Print Box (1x): €250.00',
          'package.subtotal': '€1,260.50',
          'package.tax': '€239.50',
          'package.total': '€1,500.00',
        },
        validUntil: '2099-01-01T23:59:59.000Z',
        tokenHash: sha256Hex(E2E_PUBLIC_SIGN_PRESIGNED_TOKEN),
        revokedAt: null as string | null,
      },
      {
        id: E2E_PUBLIC_SIGN_DE_ID,
        contractNumber: 'CTR-2026-0912',
        title: 'Hochzeitsfotografie-Vereinbarung',
        locale: 'de',
        status: 'sent',
        body: '# Hochzeitsfotografie-Vereinbarung\n\nDieser Vertrag regelt die fotografischen Leistungen.\n\n## Leistungen\n- 8 Stunden Begleitung\n- Online-Galerie',
        snapshot: {
          'package.name': 'Ganztages-Hochzeitspaket',
          'package.deliverables': '• 8 Stunden Begleitung\n• Online-Galerie',
          'package.subtotal': '€2.100,84',
          'package.tax': '€399,16',
          'package.total': '€2.500,00',
        },
        validUntil: '2099-01-01T23:59:59.000Z',
        tokenHash: sha256Hex(E2E_PUBLIC_SIGN_DE_TOKEN),
        revokedAt: null as string | null,
      },
      {
        id: E2E_PUBLIC_SIGN_EXPIRED_ID,
        contractNumber: 'CTR-2026-0913',
        title: 'Expired Session Contract',
        locale: 'en',
        status: 'sent',
        body: '# Expired Contract\n\nExpired.',
        snapshot: {},
        validUntil: '2020-01-01T00:00:00.000Z',
        tokenHash: sha256Hex(E2E_PUBLIC_SIGN_EXPIRED_TOKEN),
        revokedAt: null as string | null,
      },
      {
        id: E2E_PUBLIC_SIGN_REVOKED_ID,
        contractNumber: 'CTR-2026-0914',
        title: 'Revoked Session Contract',
        locale: 'en',
        status: 'sent',
        body: '# Revoked Contract\n\nRevoked.',
        snapshot: {},
        validUntil: '2099-01-01T23:59:59.000Z',
        tokenHash: sha256Hex(E2E_PUBLIC_SIGN_REVOKED_TOKEN),
        revokedAt: now,
      },
      {
        id: E2E_PUBLIC_SIGN_EXPLICIT_ID,
        contractNumber: 'CTR-2026-0915',
        title: 'Commercial Licensing Agreement',
        locale: 'en',
        status: 'sent',
        body: '# Commercial Licensing Agreement\n\nSubject to explicit studio countersignature.',
        snapshot: {
          'package.name': 'Commercial Shoot Package',
          'package.deliverables': '• Full commercial usage license',
          'package.total': '€3,200.00',
        },
        validUntil: '2099-01-01T23:59:59.000Z',
        tokenHash: sha256Hex(E2E_PUBLIC_SIGN_EXPLICIT_TOKEN),
        revokedAt: null as string | null,
      },
    ];

    for (const fixture of publicSigningFixtures) {
      const existing = await pglite.query<{ id: string }>(
        `SELECT id FROM contracts WHERE id = $1`,
        [fixture.id],
      );
      if (existing.rows.length === 0) {
        await pglite.query(
          `INSERT INTO contracts (
            id, project_id, client_id, template_id, contract_number, title, locale, status,
            rendered_body, merge_values_snapshot, canonical_body_sha256, valid_until,
            token_hash, token_revoked_at, sent_at, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8,
            $9, $10::jsonb, $11, $12,
            $13, $14, $15, $15, $15
          )`,
          [
            fixture.id,
            E2E_PROJECT_BOOKED_ID,
            clientId,
            E2E_CONTRACT_TEMPLATE_PORTRAIT_ID,
            fixture.contractNumber,
            fixture.title,
            fixture.locale,
            fixture.status,
            fixture.body,
            JSON.stringify(fixture.snapshot),
            sha256Hex(fixture.body),
            fixture.validUntil,
            fixture.tokenHash,
            fixture.revokedAt,
            now,
          ],
        );
      }
    }
  }
}
