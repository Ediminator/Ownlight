import type {
  AutomationTriggerType,
  AutomationTriggerConfig,
  AutomationActionConfig,
} from '@/server/db/schema/automations';

export const MAX_AUTOMATION_CHAIN_DEPTH = 3;

export interface StageCycleRuleInput {
  id: string;
  name?: string;
  isEnabled: boolean;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  actionsJson: readonly AutomationActionConfig[];
}

export interface StageCycleDetectionResult {
  hasCycle: boolean;
  cycleStagePath: string[];
  cycleAutomationIds: string[];
}

export interface RuntimeLoopGuardInput {
  automationId: string;
  chainDepth: number;
  visitedAutomationIds: readonly string[];
  maxChainDepth?: number;
}

export interface RuntimeLoopGuardResult {
  allowed: boolean;
  reason: 'chain_depth_exceeded' | 'automation_already_visited' | null;
}

interface StageTransitionEdge {
  automationId: string;
  fromStageId: string;
  toStageId: string;
}

function extractStageTransitionEdges(rule: StageCycleRuleInput): StageTransitionEdge[] {
  if (rule.triggerType !== 'stage_changed') {
    return [];
  }

  const config = rule.triggerConfig as { toStageId?: unknown };
  if (typeof config.toStageId !== 'string' || !config.toStageId) {
    return [];
  }
  const triggerToStageId = config.toStageId;

  const edges: StageTransitionEdge[] = [];
  for (const action of rule.actionsJson) {
    if (action.type === 'move_stage' && typeof action.targetStageId === 'string') {
      edges.push({
        automationId: rule.id,
        fromStageId: triggerToStageId,
        toStageId: action.targetStageId,
      });
    }
  }
  return edges;
}

/**
 * Pure authoring-time static cycle detection for `stage_changed` -> `move_stage` automations.
 *
 * - Rejects any direct self-loop (`stage_changed.toStageId === move_stage.targetStageId`)
 *   on the candidate rule (or any enabled rule).
 * - Builds the directed stage transition graph across all **enabled** rules (replacing any
 *   existing rule matching `candidate.id`, and including `candidate` when `candidate.isEnabled`)
 *   and runs deterministic DFS to detect multi-rule cycles (`A -> B -> A`, `A -> B -> C -> A`).
 */
export function detectStageAutomationCycle(
  existingRules: readonly StageCycleRuleInput[],
  candidate?: StageCycleRuleInput,
): StageCycleDetectionResult {
  // 1. Direct self-loop check on candidate (even if saved initially as disabled, a self-loop can never run safely)
  if (candidate) {
    const candidateEdges = extractStageTransitionEdges(candidate);
    for (const edge of candidateEdges) {
      if (edge.fromStageId === edge.toStageId) {
        return {
          hasCycle: true,
          cycleStagePath: [edge.fromStageId, edge.toStageId],
          cycleAutomationIds: [edge.automationId],
        };
      }
    }
  }

  // 2. Assemble effective enabled ruleset
  const effectiveRules: StageCycleRuleInput[] = [];
  for (const rule of existingRules) {
    if (rule.id === candidate?.id) {
      continue;
    }
    if (rule.isEnabled) {
      effectiveRules.push(rule);
    }
  }
  if (candidate?.isEnabled) {
    effectiveRules.push(candidate);
  }

  // 3. Build directed adjacency list: stageId -> outgoing edges
  const adjacency = new Map<string, StageTransitionEdge[]>();
  for (const rule of effectiveRules) {
    for (const edge of extractStageTransitionEdges(rule)) {
      if (edge.fromStageId === edge.toStageId) {
        return {
          hasCycle: true,
          cycleStagePath: [edge.fromStageId, edge.toStageId],
          cycleAutomationIds: [edge.automationId],
        };
      }
      const list = adjacency.get(edge.fromStageId) ?? [];
      list.push(edge);
      adjacency.set(edge.fromStageId, list);
    }
  }

  // 4. Deterministic DFS cycle detection (0 = unvisited, 1 = visiting, 2 = visited)
  const state = new Map<string, 0 | 1 | 2>();
  const stageStack: string[] = [];
  const edgeRuleStack: string[] = [];

  const dfs = (currentStage: string): StageCycleDetectionResult | null => {
    state.set(currentStage, 1);
    stageStack.push(currentStage);

    const edges = adjacency.get(currentStage) ?? [];
    for (const edge of edges) {
      const nextState = state.get(edge.toStageId) ?? 0;
      if (nextState === 1) {
        const cycleStartIdx = stageStack.indexOf(edge.toStageId);
        const cycleStagePath = [...stageStack.slice(cycleStartIdx), edge.toStageId];
        const cycleAutomationIds = [...edgeRuleStack.slice(cycleStartIdx), edge.automationId];
        return {
          hasCycle: true,
          cycleStagePath,
          cycleAutomationIds,
        };
      }
      if (nextState === 0) {
        edgeRuleStack.push(edge.automationId);
        const found = dfs(edge.toStageId);
        edgeRuleStack.pop();
        if (found) {
          return found;
        }
      }
    }

    stageStack.pop();
    state.set(currentStage, 2);
    return null;
  };

  for (const startStage of adjacency.keys()) {
    if ((state.get(startStage) ?? 0) === 0) {
      const found = dfs(startStage);
      if (found) {
        return found;
      }
    }
  }

  return {
    hasCycle: false,
    cycleStagePath: [],
    cycleAutomationIds: [],
  };
}

/**
 * Pure runtime chain guard enforcing `chainDepth <= 3` and preventing revisiting
 * any automation ID already executed in the current cascade chain.
 */
export function evaluateRuntimeLoopGuard(input: RuntimeLoopGuardInput): RuntimeLoopGuardResult {
  const maxDepth = input.maxChainDepth ?? MAX_AUTOMATION_CHAIN_DEPTH;

  if (!Number.isInteger(input.chainDepth) || input.chainDepth < 0 || input.chainDepth > maxDepth) {
    return {
      allowed: false,
      reason: 'chain_depth_exceeded',
    };
  }

  if (input.visitedAutomationIds.includes(input.automationId)) {
    return {
      allowed: false,
      reason: 'automation_already_visited',
    };
  }

  return {
    allowed: true,
    reason: null,
  };
}
