import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Archive,
  FileText,
  Folder,
  Image,
  Layers3,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  Search,
} from 'lucide-react';
import {
  PROJECT_SEARCH_KINDS,
  type ProjectSearchResponse,
  type ProjectSearchResult,
  type ProjectSearchScope,
  type ProjectSearchTarget,
} from '../../shared/project-search';
import { Modal } from '../components/ui';
import { textBlockLabel } from '../collection/text-block-label';
import { reasonMessage } from '../user-facing-error';
import './search.css';

export interface SearchDialogProps {
  open: boolean;
  scope?: ProjectSearchScope;
  onScopeChange?(scope: ProjectSearchScope): void;
  onClose(): void;
  onOpenResult(target: ProjectSearchTarget): void | Promise<void>;
}

const kindLabels: Record<ProjectSearchResult['kind'], string> = {
  project: 'Project',
  collection: 'Collection',
  screenshot: 'Screenshot',
  annotation: 'Annotation',
  text: 'Text',
  drawing: 'Drawing',
};

const kindIcons: Record<ProjectSearchResult['kind'], ReactNode> = {
  project: <Layers3 size={16} aria-hidden="true" />,
  collection: <Folder size={16} aria-hidden="true" />,
  screenshot: <Image size={16} aria-hidden="true" />,
  annotation: <MessageSquareText size={16} aria-hidden="true" />,
  text: <FileText size={16} aria-hidden="true" />,
  drawing: <Pencil size={16} aria-hidden="true" />,
};

function normalizeSearchQuery(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function SearchDialog({
  open,
  scope = 'active',
  onScopeChange,
  onClose,
  onOpenResult,
}: SearchDialogProps) {
  const [query, setQuery] = useState('');
  const [currentScope, setCurrentScope] = useState<ProjectSearchScope>(scope);
  const [kind, setKind] = useState<ProjectSearchResult['kind']>();
  const [retry, setRetry] = useState(0);
  const normalizedQuery = normalizeSearchQuery(query);
  const [response, setResponse] = useState<ProjectSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const requestSequence = useRef(0);
  const openGeneration = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setCurrentScope(scope), [scope]);
  useEffect(() => {
    openGeneration.current += 1;
    if (!open) {
      requestSequence.current += 1;
      return;
    }
    setQuery('');
    setKind(undefined);
    setResponse(null);
    setError('');
    setLoading(false);
    setOpening(false);
    setActiveIndex(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!normalizedQuery) {
      requestSequence.current += 1;
      setResponse(null);
      setLoading(false);
      setError('');
      setActiveIndex(0);
      return;
    }
    const sequence = ++requestSequence.current;
    if (normalizedQuery.length > 200) {
      setResponse(null);
      setLoading(false);
      setError('Shorten your search to 200 characters or fewer.');
      return;
    }
    setLoading(true);
    setError('');
    setResponse(null);
    setActiveIndex(0);
    const timeout = window.setTimeout(() => {
      void window.imnota
        .searchProjects({ query: normalizedQuery, scope: currentScope, limit: 50, ...(kind && { kind }) })
        .then((result) => {
          if (requestSequence.current !== sequence) return;
          setResponse(result);
          setActiveIndex(0);
        })
        .catch((reason: unknown) => {
          if (requestSequence.current !== sequence) return;
          setResponse(null);
          setError(reasonMessage(reason, 'Search is unavailable. Try again.'));
        })
        .finally(() => {
          if (requestSequence.current === sequence) setLoading(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timeout);
      if (requestSequence.current === sequence) requestSequence.current += 1;
    };
  }, [currentScope, kind, open, normalizedQuery, retry]);

  if (!open) return null;
  const results = response?.results ?? [];

  const selectScope = (value: ProjectSearchScope) => {
    setCurrentScope(value);
    onScopeChange?.(value);
    // The no-match action unmounts once the new search starts; keep typing and arrows working.
    inputRef.current?.focus();
  };

  const openResult = async (result: ProjectSearchResult) => {
    if (opening) return;
    const generation = openGeneration.current;
    setOpening(true);
    setError('');
    try {
      await onOpenResult(result.target);
      if (openGeneration.current === generation) onClose();
    } catch (reason) {
      if (openGeneration.current !== generation) return;
      setError(reasonMessage(reason, 'This result could not be opened.'));
      setOpening(false);
    }
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.nativeEvent.isComposing ||
      opening ||
      !results.length ||
      loading ||
      response?.query !== normalizedQuery ||
      response.scope !== currentScope
    )
      return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next = (activeIndex + direction + results.length) % results.length;
      setActiveIndex(next);
      document.getElementById(`search-option-${next}`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void openResult(results[activeIndex] ?? results[0]);
    }
  };

  return (
    <Modal
      title="Search workspace"
      description="Search this device. Use ↑ and ↓ to select a match and Enter to open it."
      onClose={onClose}
    >
      <div className="project-search" aria-busy={loading || opening} data-testid="global-search-dialog">
        <div className="project-search-controls">
          <label className="project-search-input">
            <Search size={17} aria-hidden="true" />
            <span className="sr-only">Search workspace</span>
            <input
              ref={inputRef}
              data-autofocus
              data-testid="global-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder="Search saved content…"
              autoComplete="off"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={results.length > 0}
              aria-controls="project-search-results"
              aria-activedescendant={results[activeIndex] ? `search-option-${activeIndex}` : undefined}
            />
            {loading && <LoaderCircle className="spin" size={16} aria-label="Searching" />}
          </label>
          <select
            className="project-search-kind"
            aria-label="Result type"
            value={kind ?? ''}
            onChange={(event) => {
              setKind(PROJECT_SEARCH_KINDS.find((type) => type === event.target.value));
            }}
          >
            <option value="">All types</option>
            {PROJECT_SEARCH_KINDS.map((type) => (
              <option key={type} value={type}>
                {kindLabels[type]}
              </option>
            ))}
          </select>
          <div className="project-search-scope" role="group" aria-label="Search location">
            {(['active', 'archived'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={currentScope === value ? 'active' : ''}
                aria-pressed={currentScope === value}
                onClick={() => selectScope(value)}
              >
                {value === 'active' ? (
                  <Layers3 size={13} aria-hidden="true" />
                ) : (
                  <Archive size={13} aria-hidden="true" />
                )}
                {value === 'active' ? 'Active' : 'Archive'}
              </button>
            ))}
          </div>
        </div>

        <div className="project-search-status" aria-live="polite">
          {error ? (
            <div className="project-search-empty">
              <p className="project-search-error" role="alert">
                {error}
              </p>
              {normalizedQuery.length <= 200 && (
                <button
                  type="button"
                  className="project-search-other-scope"
                  onClick={() => {
                    setRetry((value) => value + 1);
                    inputRef.current?.focus();
                  }}
                >
                  Retry search
                </button>
              )}
            </div>
          ) : !query.trim() ? (
            <p>Type a word or phrase to search saved project content.</p>
          ) : loading && !response ? (
            <p>Searching local projects…</p>
          ) : response && results.length === 0 ? (
            <div className="project-search-empty">
              <p>
                No matches in {currentScope === 'active' ? 'active projects' : 'the archive'}.
                {response.truncated || response.warnings?.length
                  ? ' Search was incomplete. Some local content could not be searched.'
                  : ''}
              </p>
              {kind && (
                <button
                  type="button"
                  className="project-search-other-scope"
                  onClick={() => {
                    setKind(undefined);
                    inputRef.current?.focus();
                  }}
                >
                  Search all types
                </button>
              )}
              <button
                type="button"
                className="project-search-other-scope"
                data-testid="global-search-other-scope"
                onClick={() => selectScope(currentScope === 'active' ? 'archived' : 'active')}
              >
                {currentScope === 'active' ? 'Search the archive' : 'Search active projects'}
              </button>
            </div>
          ) : response?.truncated ? (
            <p>
              Showing {results.length} matches within search limits. Some content or results may not be shown.
              {response.warnings?.length ? ' Some local files were unavailable or too large to search.' : ''}
            </p>
          ) : response ? (
            <p>
              {results.length} {results.length === 1 ? 'match' : 'matches'}
              {response.warnings?.length ? ' · Some local content was skipped.' : ''}
            </p>
          ) : null}
        </div>

        <div
          id="project-search-results"
          className="project-search-results"
          role="listbox"
          aria-label="Search results"
        >
          {results.map((result, index) => (
            <button
              id={`search-option-${index}`}
              key={result.id}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={activeIndex === index}
              className={activeIndex === index ? 'active' : ''}
              data-testid="global-search-result"
              data-kind={result.kind}
              data-item-id={result.target.itemId}
              data-annotation-id={result.target.annotationId}
              disabled={opening}
              onMouseMove={() => setActiveIndex(index)}
              onFocus={() => setActiveIndex(index)}
              onClick={() => void openResult(result)}
            >
              <span className="project-search-result-icon">{kindIcons[result.kind]}</span>
              <span className="project-search-result-copy">
                <span className="project-search-result-heading">
                  <strong>{result.kind === 'text' ? textBlockLabel(result.title) : result.title}</strong>
                  <span>{kindLabels[result.kind]}</span>
                </span>
                {result.excerpt && <span className="project-search-excerpt">{result.excerpt}</span>}
                <span className="project-search-location">
                  {[result.projectName, result.collectionName].filter(Boolean).join(' / ')}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
