// @vitest-environment node
import { expect, it } from 'vitest';
import { noteToMarkdown } from '../notes';
import { EMPTY_NOTES } from '../utils';

it('preserves multiline feedback and Markdown headings in recovery Markdown', () => {
  const notes = {
    ...EMPTY_NOTES,
    summary: 'First line\nSecond line\n\n## Implementation\nKeep this section.',
    additionalNotes: '- One\n- Two',
  };
  expect(noteToMarkdown(notes)).toBe(
    '## summary\n\nFirst line\nSecond line\n\n## Implementation\nKeep this section.\n\n## additionalNotes\n\n- One\n- Two\n',
  );
});
