import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSearchInput, ProjectSearchResponse } from '../../shared/project-search';
import type { ImnotaBridge } from '../../shared/types';
import { SearchDialog } from './SearchDialog';

function response(query: string, title = 'Checkout annotation'): ProjectSearchResponse {
  return {
    query,
    scope: 'active',
    truncated: false,
    results: [
      {
        id: `annotation:${query}`,
        kind: 'annotation',
        title,
        excerpt: `${query} appears here`,
        projectName: 'Checkout review',
        collectionName: 'Mobile checkout',
        target: {
          projectPath: '/workspace/checkout',
          projectId: 'checkout',
          collectionId: 'collection-one',
          itemId: 'shot-one',
          annotationId: 'annotation-one',
        },
      },
    ],
  };
}

describe('SearchDialog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function setSearch(searchProjects: (input: { query: string }) => Promise<ProjectSearchResponse>) {
    Object.defineProperty(window, 'imnota', {
      configurable: true,
      value: { searchProjects } as unknown as ImnotaBridge,
    });
  }

  it('narrows the search before limiting results and can clear the type without retyping', async () => {
    const searchProjects = vi.fn(async ({ query, kind }: ProjectSearchInput) => ({
      ...response(query),
      results: kind === 'text' ? [] : response(query).results,
    }));
    setSearch(searchProjects);
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'checkout' } });
    await act(async () => vi.advanceTimersByTime(180));
    fireEvent.change(screen.getByLabelText('Result type'), { target: { value: 'text' } });
    expect(screen.queryByRole('option', { name: /Checkout annotation/ })).toBeNull();
    await act(async () => vi.advanceTimersByTime(180));
    expect(searchProjects).toHaveBeenLastCalledWith({
      query: 'checkout',
      scope: 'active',
      limit: 50,
      kind: 'text',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search all types' }));
    expect(input).toHaveFocus();
    await act(async () => vi.advanceTimersByTime(180));
    expect(input).toHaveValue('checkout');
    expect(screen.getByRole('option', { name: /Checkout annotation/ })).toBeVisible();
  });

  it('retries a failed search without losing the current query or type', async () => {
    const search = vi
      .fn()
      .mockRejectedValueOnce(new Error('Folder unavailable'))
      .mockResolvedValueOnce(response('checkout'));
    setSearch(search);
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(screen.getByLabelText('Result type'), { target: { value: 'annotation' } });
    fireEvent.change(input, { target: { value: 'checkout' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(screen.getByRole('alert')).toHaveTextContent('Folder unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry search' }));
    expect(input).toHaveFocus();
    await act(async () => vi.advanceTimersByTime(180));
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'annotation', query: 'checkout' }),
    );
    expect(screen.getByTestId('global-search-result')).toBeVisible();
    fireEvent.change(input, { target: { value: 'checkout   ' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('distinguishes an incomplete search from a complete empty result', async () => {
    setSearch(async ({ query }) => ({ ...response(query), results: [], truncated: true }));
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} />);
    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'checkout' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(screen.getByText(/search was incomplete/i)).toBeVisible();
  });

  it('keeps composition keys in the input and opens the wrapped match only after composition', async () => {
    setSearch(async ({ query }) => {
      const data = response(query);
      data.results.push({
        ...data.results[0],
        id: 'next',
        target: { projectPath: '/next', projectId: 'next' },
      });
      return data;
    });
    const onOpenResult = vi.fn();
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={onOpenResult} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'checkout' } });
    await act(async () => vi.advanceTimersByTime(180));
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onOpenResult).not.toHaveBeenCalled();
    const [, last] = screen.getAllByTestId('global-search-result');
    last.scrollIntoView = vi.fn();
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(last.scrollIntoView).toHaveBeenCalled();
    expect(last).toHaveAttribute('aria-selected', 'true');
    expect(last.tabIndex).toBe(-1);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onOpenResult).toHaveBeenCalledWith({ projectPath: '/next', projectId: 'next' });
  });

  it('debounces search and opens the selected target with Enter', async () => {
    const searchProjects = vi.fn(async ({ query }: { query: string }) => response(query));
    setSearch(searchProjects);
    const onOpenResult = vi.fn();
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={onOpenResult} />);
    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'button copy' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(searchProjects).toHaveBeenCalledWith({ query: 'button copy', scope: 'active', limit: 50 });
    expect(screen.getByTestId('global-search-result')).toHaveAttribute(
      'data-annotation-id',
      'annotation-one',
    );
    fireEvent.keyDown(screen.getByTestId('global-search-input'), { key: 'Enter' });
    expect(onOpenResult).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'shot-one', annotationId: 'annotation-one' }),
    );
  });

  it('never renders an older response after the query changes', async () => {
    let resolveFirst!: (value: ProjectSearchResponse) => void;
    let resolveSecond!: (value: ProjectSearchResponse) => void;
    setSearch(
      vi
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
        .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve))),
    );
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'first' } });
    await act(async () => vi.advanceTimersByTime(180));
    fireEvent.change(input, { target: { value: 'second' } });
    expect(screen.queryByTestId('global-search-result')).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(180));
    await act(async () => resolveSecond(response('second', 'Current result')));
    expect(screen.getByText('Current result')).toBeInTheDocument();
    await act(async () => resolveFirst(response('first', 'Stale result')));
    expect(screen.queryByText('Stale result')).not.toBeInTheDocument();
  });

  it('opens a result with Enter when the typed query contains repeated whitespace', async () => {
    const searchProjects = vi.fn(async ({ query }: { query: string }) => response(query));
    setSearch(searchProjects);
    const onOpenResult = vi.fn();
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={onOpenResult} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'button  copy' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(searchProjects).toHaveBeenCalledWith({ query: 'button copy', scope: 'active', limit: 50 });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenResult).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'shot-one', annotationId: 'annotation-one' }),
    );
  });

  it('names a text result without its Markdown heading marker', async () => {
    setSearch(async ({ query }) => {
      const result = response(query, '# Search fixture');
      result.results[0] = { ...result.results[0], kind: 'text' };
      return result;
    });
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} />);
    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'fixture' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(screen.getByTestId('global-search-result')).toHaveTextContent(/^Search fixtureText/);
  });

  it('offers the other location after no matches and keeps focus in the search field', async () => {
    const searchProjects = vi.fn(
      async ({ query, scope = 'active' }: ProjectSearchInput): Promise<ProjectSearchResponse> => ({
        ...response(query),
        scope,
        results: scope === 'archived' ? response(query).results : [],
      }),
    );
    setSearch(searchProjects);
    const onScopeChange = vi.fn();
    render(<SearchDialog open onClose={vi.fn()} onOpenResult={vi.fn()} onScopeChange={onScopeChange} />);
    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'old receipt' } });
    await act(async () => vi.advanceTimersByTime(180));
    expect(screen.getByText('No matches in active projects.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Search the archive' }));
    expect(onScopeChange).toHaveBeenCalledWith('archived');
    expect(input).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Archive' })).toHaveAttribute('aria-pressed', 'true');
    await act(async () => vi.advanceTimersByTime(180));
    expect(searchProjects).toHaveBeenLastCalledWith({ query: 'old receipt', scope: 'archived', limit: 50 });
    expect(screen.getByTestId('global-search-result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search the archive' })).not.toBeInTheDocument();
  });

  it('does not let an earlier open action close a reopened dialog', async () => {
    setSearch(async ({ query }) => response(query));
    let finishOpen!: () => void;
    const onOpenResult = vi.fn(() => new Promise<void>((resolve) => (finishOpen = resolve)));
    const onClose = vi.fn();
    const view = render(<SearchDialog open onClose={onClose} onOpenResult={onOpenResult} />);
    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'button' } });
    await act(async () => vi.advanceTimersByTime(180));
    fireEvent.click(screen.getByTestId('global-search-result'));
    view.rerender(<SearchDialog open={false} onClose={onClose} onOpenResult={onOpenResult} />);
    view.rerender(<SearchDialog open onClose={onClose} onOpenResult={onOpenResult} />);
    await act(async () => finishOpen());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('global-search-dialog')).toBeInTheDocument();
  });
});
