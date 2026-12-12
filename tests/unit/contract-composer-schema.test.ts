import { describe, it, expect } from 'vitest';
import {
  contractComposerDraftSchema,
  sendContractFormSchema,
  countersignFormSchema,
} from '@/components/contracts/contract-composer-schema';

describe('Contract Composer Form Validation Schemas (TASK-0069)', () => {
  describe('contractComposerDraftSchema (AC-4)', () => {
    it('AC-4: accepts valid contract draft payload', () => {
      const result = contractComposerDraftSchema.safeParse({
        title: 'Wedding Photography Contract — Emma & Liam',
        locale: 'en',
        templateId: '01920000-0000-7000-8000-000000000301',
        proposalId: '01920000-0000-7000-8000-000000000201',
        clauses: '# Agreement\n\nEntered into by {{studio.name}} and {{client.name}}.',
        internalNotes: 'Include travel allowance reminder.',
      });
      expect(result.success).toBe(true);
    });

    it('AC-4: rejects empty contract title or oversized title', () => {
      const empty = contractComposerDraftSchema.safeParse({
        title: '   ',
        locale: 'en',
        clauses: 'Valid clauses',
      });
      expect(empty.success).toBe(false);

      const oversized = contractComposerDraftSchema.safeParse({
        title: 'A'.repeat(201),
        locale: 'de',
        clauses: 'Valid clauses',
      });
      expect(oversized.success).toBe(false);
    });

    it('AC-4: rejects unsupported locale and oversized internal notes or clauses', () => {
      const badLocale = contractComposerDraftSchema.safeParse({
        title: 'Valid Title',
        locale: 'fr',
        clauses: 'Clauses',
      });
      expect(badLocale.success).toBe(false);

      const oversizedNotes = contractComposerDraftSchema.safeParse({
        title: 'Valid Title',
        locale: 'en',
        clauses: 'Clauses',
        internalNotes: 'N'.repeat(5001),
      });
      expect(oversizedNotes.success).toBe(false);

      const oversizedClauses = contractComposerDraftSchema.safeParse({
        title: 'Valid Title',
        locale: 'en',
        clauses: 'C'.repeat(512_001),
      });
      expect(oversizedClauses.success).toBe(false);
    });

    it('AC-4: rejects extra unknown keys via strict schema', () => {
      const extra = contractComposerDraftSchema.safeParse({
        title: 'Valid Title',
        locale: 'en',
        clauses: 'Clauses',
        status: 'signed',
      });
      expect(extra.success).toBe(false);
    });
  });

  describe('sendContractFormSchema (AC-5)', () => {
    it('AC-5: accepts valid preset and future date', () => {
      const futureDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

      const result = sendContractFormSchema.safeParse({
        contractId: '01920000-0000-7000-8000-000000000501',
        validityMode: '14',
        validUntilDate: futureDate,
      });
      expect(result.success).toBe(true);
    });

    it('AC-5: rejects past expiration date and invalid UUID', () => {
      const past = sendContractFormSchema.safeParse({
        contractId: '01920000-0000-7000-8000-000000000501',
        validityMode: 'custom',
        validUntilDate: '2020-01-01',
      });
      expect(past.success).toBe(false);

      const badId = sendContractFormSchema.safeParse({
        contractId: 'not-a-uuid',
        validityMode: '7',
        validUntilDate: '2099-01-01',
      });
      expect(badId.success).toBe(false);
    });
  });

  describe('countersignFormSchema (AC-6)', () => {
    it('AC-6: accepts valid studio signatory name and optional title', () => {
      const result = countersignFormSchema.safeParse({
        contractId: '01920000-0000-7000-8000-000000000501',
        studioSignerName: 'Elena Rostova',
        studioSignerTitle: 'Owner & Principal Photographer',
      });
      expect(result.success).toBe(true);
    });

    it('AC-6: rejects empty signatory name or oversized title', () => {
      const emptyName = countersignFormSchema.safeParse({
        contractId: '01920000-0000-7000-8000-000000000501',
        studioSignerName: '  ',
        studioSignerTitle: 'Owner',
      });
      expect(emptyName.success).toBe(false);

      const longTitle = countersignFormSchema.safeParse({
        contractId: '01920000-0000-7000-8000-000000000501',
        studioSignerName: 'Elena Rostova',
        studioSignerTitle: 'T'.repeat(101),
      });
      expect(longTitle.success).toBe(false);
    });
  });
});
