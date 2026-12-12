// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizedSearchTerms, searchContent, searchExcerpt } from '../content-search';

const document = {
  projectPath: '/workspace/atlas',
  projectId: 'atlas',
  projectName: 'Atlas',
  status: 'active' as const,
  collectionId: 'review',
  collectionName: 'Review',
  itemId: 'text-1',
  kind: 'text' as const,
  label: 'Text block',
  fields: { markdown: 'A long Markdown note about the navigation regression and retry behaviour.' },
};

describe('content search', () => {
  it('normalizes whitespace and finds every multi-word term case-insensitively', () => {
    expect(normalizedSearchTerms('  NAVIGATION   retry ')).toEqual(['navigation', 'retry']);
    expect(searchContent([document], ' NAVIGATION retry ', 1).results).toEqual([
      expect.objectContaining({ itemId: 'text-1', kind: 'text', matchSource: 'markdown' }),
    ]);
  });

  it('returns no result for empty or incomplete queries and bounds excerpts', () => {
    expect(searchContent([document], '   ', 1).results).toEqual([]);
    expect(searchContent([document], 'navigation missing', 1).results).toEqual([]);
    expect(searchExcerpt('x'.repeat(300), ['x'], 80)).toHaveLength(81);
  });

  it('counts every match but materializes only the first page in input order', () => {
    const documents = Array.from({ length: 201 }, (_, index) => ({ ...document, itemId: String(index) }));
    Object.defineProperty(documents[200], 'label', {
      get() {
        throw new Error('Built a result beyond the page limit');
      },
    });
    const page = searchContent(documents, 'navigation retry', 200);
    expect(page.totalMatches).toBe(201);
    expect(page.results.map((item) => item.itemId)).toEqual(
      documents.slice(0, 200).map((item) => item.itemId),
    );
  });

  it('stops at the title when it already covers every term', () => {
    const fields = {
      title: 'Checkout confirmation',
      get description(): string {
        throw new Error('Unnecessary description read');
      },
    };
    expect(
      searchContent([{ ...document, kind: 'screenshot', fields }], 'checkout confirmation', 1).results,
    ).toEqual([expect.objectContaining({ matchSource: 'title', excerpt: undefined })]);
  });

  it('supports multi-word queries whose terms span metadata fields', () => {
    expect(
      searchContent(
        [
          {
            ...document,
            kind: 'project',
            itemId: undefined,
            fields: { name: 'Design', description: 'System overview' },
          },
        ],
        'design overview',
        1,
      ).results,
    ).toEqual([expect.objectContaining({ matchSource: 'name' })]);
  });
});
