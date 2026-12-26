import type { NoteFields } from './types.js';

export function noteToMarkdown(notes: NoteFields): string {
  return Object.entries(notes)
    .filter(([, value]) => value.trim())
    .map(([key, value]) => `## ${key}\n\n${value.trim()}\n`)
    .join('\n');
}
