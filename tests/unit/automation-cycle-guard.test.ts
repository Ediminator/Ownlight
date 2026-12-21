import { describe, it, expect } from 'vitest';
import {
  detectStageAutomationCycle,
  evaluateRuntimeLoopGuard,
  MAX_AUTOMATION_CHAIN_DEPTH,
  type StageCycleRuleInput,
} from '@/server/automations/cycle-guard';
import {
  createAutomationSchema,
  updateAutomationSchema,
  updateAutomationActionSchema,
  simulateAutomationRuleSchema,
  listAutomationRunsSchema,
  listEmailMessagesSchema,
  parseTriggerConfigForType,
} from '@/server/automations/schema';

const STAGE_A = '01920000-0000-7000-8000-000000000001';
const STAGE_B = '01920000-0000-7000-8000-000000000002';
const STAGE_C = '01920000-0000-7000-8000-000000000003';
const STAGE_D = '01920000-0000-7000-8000-000000000004';
const TEMPLATE_1 = '01920000-0000-7000-8000-000000000101';
const AUTO_1 = '01920000-0000-7000-8000-000000000201';
const AUTO_2 = '01920000-0000-7000-8000-000000000202';
const AUTO_3 = '01920000-0000-7000-8000-000000000203';

describe('TASK-0099: Authoring-time cycle detection, runtime loop guards, and strict Zod schemas (AC-2)', () => {
  it('AC-2: detects direct self-loop (Stage A -> Stage A) even when disabled or enabled', () => {
    const selfLoopCandidate: StageCycleRuleInput = {
      id: AUTO_1,
      name: 'Self Loop',
      isEnabled: false,
      triggerType: 'stage_changed',
      triggerConfig: { fromStageId: null, toStageId: STAGE_A },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_A }],
    };

    const result = detectStageAutomationCycle([], selfLoopCandidate);
    expect(result.hasCycle).toBe(true);
    expect(result.cycleStagePath).toEqual([STAGE_A, STAGE_A]);
    expect(result.cycleAutomationIds).toContain(AUTO_1);
  });

  it('AC-2: detects 2-node (A -> B -> A) and 3-node (A -> B -> C -> A) cycles across enabled rules', () => {
    const ruleAB: StageCycleRuleInput = {
      id: AUTO_1,
      name: 'A to B',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_A },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_B }],
    };
    const ruleBC: StageCycleRuleInput = {
      id: AUTO_2,
      name: 'B to C',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_B },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_C }],
    };

    // 2-node cycle: adding B -> A while A -> B is enabled
    const twoNodeCandidate: StageCycleRuleInput = {
      id: AUTO_3,
      name: 'B to A',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_B },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_A }],
    };
    const twoNodeRes = detectStageAutomationCycle([ruleAB], twoNodeCandidate);
    expect(twoNodeRes.hasCycle).toBe(true);
    expect(twoNodeRes.cycleStagePath).toEqual([STAGE_A, STAGE_B, STAGE_A]);

    // 3-node cycle: adding C -> A while A -> B and B -> C are enabled
    const threeNodeCandidate: StageCycleRuleInput = {
      id: AUTO_3,
      name: 'C to A',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_C },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_A }],
    };
    const threeNodeRes = detectStageAutomationCycle([ruleAB, ruleBC], threeNodeCandidate);
    expect(threeNodeRes.hasCycle).toBe(true);
    expect(threeNodeRes.cycleStagePath).toEqual([STAGE_A, STAGE_B, STAGE_C, STAGE_A]);

    // Acyclic chain A -> B -> C -> D passes
    const acyclicCandidate: StageCycleRuleInput = {
      id: AUTO_3,
      name: 'C to D',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_C },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_D }],
    };
    const acyclicRes = detectStageAutomationCycle([ruleAB, ruleBC], acyclicCandidate);
    expect(acyclicRes.hasCycle).toBe(false);
    expect(acyclicRes.cycleStagePath).toEqual([]);
  });

  it('AC-2: excludes disabled rules from multi-rule cycle graph until enabled', () => {
    const enabledAB: StageCycleRuleInput = {
      id: AUTO_1,
      name: 'Enabled A -> B',
      isEnabled: true,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_A },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_B }],
    };
    const disabledBA: StageCycleRuleInput = {
      id: AUTO_2,
      name: 'Disabled B -> A',
      isEnabled: false,
      triggerType: 'stage_changed',
      triggerConfig: { toStageId: STAGE_B },
      actionsJson: [{ type: 'move_stage', targetStageId: STAGE_A }],
    };

    // Saving disabled B -> A does not create an active cycle
    expect(detectStageAutomationCycle([enabledAB], disabledBA).hasCycle).toBe(false);
    // Checking existing list with disabled rule excluded
    expect(detectStageAutomationCycle([enabledAB, disabledBA]).hasCycle).toBe(false);
    // Enabling B -> A triggers cycle detection
    expect(
      detectStageAutomationCycle([enabledAB, disabledBA], { ...disabledBA, isEnabled: true })
        .hasCycle,
    ).toBe(true);
  });

  it('AC-2: evaluateRuntimeLoopGuard enforces chainDepth <= 3 and visitedAutomationIds exclusion', () => {
    expect(MAX_AUTOMATION_CHAIN_DEPTH).toBe(3);

    expect(
      evaluateRuntimeLoopGuard({
        automationId: AUTO_1,
        chainDepth: 0,
        visitedAutomationIds: [],
      }),
    ).toEqual({ allowed: true, reason: null });

    expect(
      evaluateRuntimeLoopGuard({
        automationId: AUTO_3,
        chainDepth: 3,
        visitedAutomationIds: [AUTO_1, AUTO_2],
      }),
    ).toEqual({ allowed: true, reason: null });

    expect(
      evaluateRuntimeLoopGuard({
        automationId: AUTO_3,
        chainDepth: 4,
        visitedAutomationIds: [AUTO_1, AUTO_2],
      }),
    ).toEqual({ allowed: false, reason: 'chain_depth_exceeded' });

    expect(
      evaluateRuntimeLoopGuard({
        automationId: AUTO_1,
        chainDepth: 2,
        visitedAutomationIds: [AUTO_1, AUTO_2],
      }),
    ).toEqual({ allowed: false, reason: 'automation_already_visited' });
  });

  it('AC-2: strict Zod schemas validate all 5 trigger types, 1..5 actions, and reject unknown properties / invalid offsets', () => {
    // Valid days_before_shoot
    expect(
      createAutomationSchema.safeParse({
        name: '3-day shoot reminder',
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', primaryShootOnly: true },
        actionsJson: [
          { type: 'send_email', templateId: TEMPLATE_1, recipientMode: 'primary_contact' },
        ],
      }).success,
    ).toBe(true);

    // Rejects unknown property on triggerConfig (.strict())
    expect(
      createAutomationSchema.safeParse({
        name: 'Bad config',
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 3, sendTimeLocal: '09:00', evilExtra: true },
        actionsJson: [
          { type: 'send_email', templateId: TEMPLATE_1, recipientMode: 'primary_contact' },
        ],
      }).success,
    ).toBe(false);

    // Rejects offsetDays outside 1..365 or non-integer
    expect(
      createAutomationSchema.safeParse({
        name: 'Zero offset',
        triggerType: 'days_after_shoot',
        triggerConfig: { offsetDays: 0, sendTimeLocal: '09:00' },
        actionsJson: [{ type: 'create_task', title: 'Check photos' }],
      }).success,
    ).toBe(false);
    expect(
      createAutomationSchema.safeParse({
        name: 'Too big offset',
        triggerType: 'days_after_shoot',
        triggerConfig: { offsetDays: 366, sendTimeLocal: '09:00' },
        actionsJson: [{ type: 'create_task', title: 'Check photos' }],
      }).success,
    ).toBe(false);

    // Rejects invalid HH:MM
    expect(
      createAutomationSchema.safeParse({
        name: 'Bad time',
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 5, sendTimeLocal: '24:00' },
        actionsJson: [{ type: 'create_task', title: 'Prep' }],
      }).success,
    ).toBe(false);

    // Rejects 0 actions or >5 actions
    expect(
      createAutomationSchema.safeParse({
        name: 'No actions',
        triggerType: 'document_signed',
        triggerConfig: { contractTemplateId: null },
        actionsJson: [],
      }).success,
    ).toBe(false);
    expect(
      createAutomationSchema.safeParse({
        name: 'Too many actions',
        triggerType: 'questionnaire_completed',
        triggerConfig: {},
        actionsJson: Array.from({ length: 6 }, (_, i) => ({
          type: 'create_task' as const,
          title: `Task ${String(i + 1)}`,
        })),
      }).success,
    ).toBe(false);

    // Rejects unknown properties on update / simulate / filter queries
    expect(
      updateAutomationActionSchema.safeParse({
        id: AUTO_1,
        name: 'Updated',
        unknownField: 123,
      }).success,
    ).toBe(false);

    expect(
      simulateAutomationRuleSchema.safeParse({
        automationId: AUTO_1,
        unknownFlag: true,
      }).success,
    ).toBe(false);

    expect(listAutomationRunsSchema.safeParse({ limit: 20, offset: 0 }).success).toBe(true);
    expect(listAutomationRunsSchema.safeParse({ limit: 200 }).success).toBe(false);
    expect(listEmailMessagesSchema.safeParse({ category: 'marketing' }).success).toBe(true);
    expect(listEmailMessagesSchema.safeParse({ evil: 'x' }).success).toBe(false);

    // updateAutomationSchema & updateAutomationActionSchema superRefine branches
    expect(updateAutomationSchema.safeParse({ triggerType: 'stage_changed' }).success).toBe(false);
    expect(
      updateAutomationSchema.safeParse({
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: 'not-a-uuid' },
      }).success,
    ).toBe(false);
    expect(
      updateAutomationActionSchema.safeParse({
        id: AUTO_1,
        triggerType: 'days_before_shoot',
      }).success,
    ).toBe(false);
    expect(
      updateAutomationActionSchema.safeParse({
        id: AUTO_1,
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 999 },
      }).success,
    ).toBe(false);
    expect(
      updateAutomationActionSchema.safeParse({
        id: AUTO_1,
        triggerType: 'days_before_shoot',
        triggerConfig: { offsetDays: 5, sendTimeLocal: '09:00' },
      }).success,
    ).toBe(true);

    // simulateAutomationRuleSchema superRefine branches
    expect(simulateAutomationRuleSchema.safeParse({}).success).toBe(false);
    expect(
      simulateAutomationRuleSchema.safeParse({
        triggerType: 'stage_changed',
        actionsJson: [{ type: 'create_task', title: 'Task' }],
      }).success,
    ).toBe(false);
    expect(
      simulateAutomationRuleSchema.safeParse({
        automationId: AUTO_1,
        triggerType: 'stage_changed',
      }).success,
    ).toBe(false);
    expect(
      simulateAutomationRuleSchema.safeParse({
        automationId: AUTO_1,
        triggerConfig: { toStageId: STAGE_A },
      }).success,
    ).toBe(false);
    expect(
      simulateAutomationRuleSchema.safeParse({
        automationId: AUTO_1,
        triggerType: 'stage_changed',
        triggerConfig: { toStageId: 'bad' },
      }).success,
    ).toBe(false);

    // parseTriggerConfigForType across all 5 trigger types
    expect(parseTriggerConfigForType('stage_changed', { toStageId: STAGE_A })).toEqual({
      toStageId: STAGE_A,
    });
    expect(parseTriggerConfigForType('days_after_shoot', { offsetDays: 7 })).toEqual({
      offsetDays: 7,
      sendTimeLocal: '09:00',
      primaryShootOnly: true,
    });
    expect(parseTriggerConfigForType('document_signed', {})).toEqual({});
    expect(parseTriggerConfigForType('questionnaire_completed', {})).toEqual({});
  });
});
