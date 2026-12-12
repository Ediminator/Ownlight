import { createHash } from 'node:crypto';
import {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_TOKENS_SET,
  escapeHtml,
  stripControlChars,
  sanitizeMergeValue,
  resolveContractMergeFields,
  type AllowlistedMergeToken,
  type ContractMergeData,
  type ResolveMergeFieldsOptions,
  type ResolveMergeFieldsResult,
} from '@/lib/contracts/merge-tokens';

export {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_TOKENS_SET,
  escapeHtml,
  stripControlChars,
  sanitizeMergeValue,
  resolveContractMergeFields,
  type AllowlistedMergeToken,
  type ContractMergeData,
  type ResolveMergeFieldsOptions,
  type ResolveMergeFieldsResult,
};

/**
 * Normalizes rendered contract body into canonical UTF-8:
 * Unicode NFC normalization and LF line-ending normalization.
 */
export function normalizeRenderedBody(body: string): string {
  return body.normalize('NFC').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Computes deterministic SHA-256 seal from canonical UTF-8 body.
 */
export function computeCanonicalSha256(body: string): string {
  const normalized = normalizeRenderedBody(body);
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export interface ContractSnapshot {
  rendered_body: string;
  renderedBody: string;
  merge_values_snapshot: Record<string, unknown>;
  mergeValuesSnapshot: Record<string, unknown>;
  canonical_body_sha256: string;
  canonicalBodySha256: string;
}

/**
 * Freezes a contract snapshot into an immutable record with canonical SHA-256 hash (AC-4).
 */
export function freezeContractSnapshot(
  renderedBodyOrOptions:
    | string
    | {
        renderedBody?: string;
        rendered_body?: string;
        mergeValuesSnapshot?: Record<string, unknown>;
        merge_values_snapshot?: Record<string, unknown>;
      },
  mergeValuesSnapshotArg?: Record<string, unknown>,
): ContractSnapshot {
  let body: string;
  let values: Record<string, unknown>;

  if (typeof renderedBodyOrOptions === 'string') {
    body = renderedBodyOrOptions;
    values = mergeValuesSnapshotArg ?? {};
  } else {
    body = renderedBodyOrOptions.renderedBody ?? renderedBodyOrOptions.rendered_body ?? '';
    values =
      renderedBodyOrOptions.mergeValuesSnapshot ??
      renderedBodyOrOptions.merge_values_snapshot ??
      mergeValuesSnapshotArg ??
      {};
  }

  const hash = computeCanonicalSha256(body);

  return {
    rendered_body: body,
    renderedBody: body,
    merge_values_snapshot: values,
    mergeValuesSnapshot: values,
    canonical_body_sha256: hash,
    canonicalBodySha256: hash,
  };
}
