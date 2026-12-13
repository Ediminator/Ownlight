import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: () => undefined,
      set: () => undefined,
      delete: () => undefined,
    }),
  headers: () => Promise.resolve(new Headers()),
}));

import { PUBLIC_AUTH_ACTIONS, isPublicAuthAction } from '@/server/auth/public-actions';
import { scanServerActions, checkAllowlistComments } from '../helpers/server-action-scanner';

describe('TASK-0081: Questionnaire Public Actions Allowlist & AST Scanner (AC-3)', () => {
  it('AC-3: registers saveQuestionnaireDraftAction and submitQuestionnaireAction in PUBLIC_AUTH_ACTIONS with compensating controls and passes AST scan', () => {
    expect(isPublicAuthAction('saveQuestionnaireDraftAction')).toBe(true);
    expect(isPublicAuthAction('submitQuestionnaireAction')).toBe(true);

    const rootDir = path.resolve(process.cwd(), 'src');
    const publicActionsFile = path.resolve(process.cwd(), 'src/server/auth/public-actions.ts');

    const result = scanServerActions({
      rootDir,
      allowlist: PUBLIC_AUTH_ACTIONS,
      publicActionsFile,
      checkAllowlistComments: true,
    });

    const normalizedFiles = result.discoveredFiles.map((f) => f.replaceAll('\\', '/'));
    expect(normalizedFiles).toContain('server/questionnaires/public-actions.ts');
    expect(result.exportedActions).toContain('saveQuestionnaireDraftAction');
    expect(result.exportedActions).toContain('submitQuestionnaireAction');

    const commentViolations = checkAllowlistComments(publicActionsFile);
    expect(commentViolations).toEqual([]);
    expect(result.violations).toEqual([]);
  });
});
