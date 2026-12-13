export class QuestionnaireTemplateNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Questionnaire template not found') {
    super(message);
    this.name = 'QuestionnaireTemplateNotFoundError';
  }
}

export class QuestionnaireNotFoundError extends Error {
  public readonly code = 'NOT_FOUND';
  public readonly statusCode = 404;

  constructor(message = 'Questionnaire not found') {
    super(message);
    this.name = 'QuestionnaireNotFoundError';
  }
}

export class QuestionnaireForbiddenError extends Error {
  public readonly code = 'FORBIDDEN';
  public readonly statusCode = 403;

  constructor(message = 'FORBIDDEN') {
    super(message);
    this.name = 'QuestionnaireForbiddenError';
  }
}

export class QuestionnaireImmutableError extends Error {
  public readonly code = 'IMMUTABLE';
  public readonly statusCode = 400;

  constructor(
    message = 'Questionnaire cannot be modified because it is no longer in draft status',
  ) {
    super(message);
    this.name = 'QuestionnaireImmutableError';
  }
}

export class QuestionnaireStateTransitionError extends Error {
  public readonly code = 'INVALID_TRANSITION';
  public readonly statusCode = 400;

  constructor(message = 'Invalid questionnaire state transition') {
    super(message);
    this.name = 'QuestionnaireStateTransitionError';
  }
}
