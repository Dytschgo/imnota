// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { WORKFLOW_TEMPLATES } from '../workflow-templates';

describe('workflow templates', () => {
  it('keeps the five bundled templates with nonempty text blocks', () => {
    expect(WORKFLOW_TEMPLATES.map((template) => template.id)).toEqual([
      'bug-report',
      'ui-review',
      'feature-request',
      'design-to-code',
      'architecture-handoff',
    ]);
    for (const template of WORKFLOW_TEMPLATES) {
      expect(template.textBlocks.every((block) => block.trim())).toBe(true);
    }
  });
});
