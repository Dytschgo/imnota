interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  collectionName: string;
  textBlocks: readonly string[];
}

/** Bundled templates are deliberately immutable: existing projects never follow later revisions. */
export const WORKFLOW_TEMPLATES = [
  {
    id: 'bug-report',
    name: 'Bug report',
    description: 'Capture a reproducible problem, its impact, and the expected behaviour.',
    collectionName: 'Bug report',
    textBlocks: [
      '# Summary\n\nDescribe the problem in one or two sentences.',
      '# Steps to reproduce\n\n1. \n2. \n3. ',
      '# Expected behaviour\n\n',
      '# Actual behaviour\n\n',
      '# Environment and impact\n\n',
    ],
  },
  {
    id: 'ui-review',
    name: 'UI review',
    description: 'Organize observations into priorities and clear next changes.',
    collectionName: 'UI review',
    textBlocks: [
      '# Review goal\n\nWhat task and audience is this review about?',
      '# What works\n\n',
      '# Findings\n\nFor each finding: location, impact, and suggested correction.',
      '# Priorities\n\n1. \n2. \n3. ',
    ],
  },
  {
    id: 'feature-request',
    name: 'Feature request',
    description: 'Frame a user outcome, constraints, and evidence for a proposed feature.',
    collectionName: 'Feature request',
    textBlocks: [
      '# User outcome\n\n',
      '# Problem and evidence\n\n',
      '# Proposed behaviour\n\n',
      '# Scope and constraints\n\n',
      '# Acceptance criteria\n\n- [ ] ',
    ],
  },
  {
    id: 'design-to-code',
    name: 'Design-to-code brief',
    description: 'Turn a visual direction into implementation-ready decisions.',
    collectionName: 'Design-to-code brief',
    textBlocks: [
      '# Product task\n\n',
      '# Visual direction\n\n',
      '# Layout and responsive behaviour\n\n',
      '# Components and states\n\n',
      '# Implementation notes\n\n',
    ],
  },
  {
    id: 'architecture-handoff',
    name: 'Architecture handoff',
    description: 'Explain a system boundary, decisions, risks, and the next implementation steps.',
    collectionName: 'Architecture handoff',
    textBlocks: [
      '# Context and goal\n\n',
      '# System overview\n\n',
      '# Key decisions\n\n',
      '# Interfaces and data flow\n\n',
      '# Risks, trade-offs, and next steps\n\n',
    ],
  },
] as const satisfies readonly WorkflowTemplate[];

export type WorkflowTemplateId = (typeof WORKFLOW_TEMPLATES)[number]['id'];

export function getWorkflowTemplate(id: string | undefined): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((template) => template.id === id);
}
