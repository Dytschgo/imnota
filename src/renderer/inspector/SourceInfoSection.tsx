import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { ScreenshotRecord } from '../../shared/types';
import {
  cleanSourceText,
  cleanSourceUrl,
  SOURCE_TEXT_LIMIT,
  SOURCE_URL_LIMIT,
  type ScreenshotSource,
} from '../../shared/source-context';
import { Button, TextInput } from '../components/ui';

interface SourceInfoSectionProps {
  source: ScreenshotSource | undefined;
  /** Whether new captures and exports use source info (Settings → Features). */
  enabled: boolean;
  onUpdateShot(patch: Partial<ScreenshotRecord>): void;
}

type EditableField = 'app' | 'windowTitle' | 'url';

function SourceField({
  label,
  value,
  onCommit,
  url = false,
  ...props
}: {
  label: string;
  value: string;
  onCommit(value: string | undefined): void;
  url?: boolean;
  maxLength: number;
  'data-testid': string;
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const clean = url ? cleanSourceUrl : cleanSourceText;
  useEffect(() => {
    // Keep what is being typed, such as a trailing space, while it still stands for the saved value.
    setDraft((current) => ((clean(current) ?? '') === value ? current : value));
    setInvalid(false);
  }, [clean, value]);
  // Save while typing, so quitting or switching screenshots cannot drop the last edit.
  const change = (next: string) => {
    setDraft(next);
    setInvalid(false);
    const cleaned = clean(next);
    if ((cleaned || !next.trim()) && (cleaned ?? '') !== value) onCommit(cleaned);
  };
  const finish = () => {
    const cleaned = clean(draft);
    if (url && draft.trim() && !cleaned) setInvalid(true);
    else setDraft(cleaned ?? '');
  };
  return (
    <>
      <TextInput
        {...props}
        label={label}
        type={url ? 'url' : 'text'}
        placeholder={url ? 'https://' : undefined}
        value={draft}
        aria-invalid={invalid || undefined}
        onChange={(event) => change(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            finish();
          }
        }}
      />
      {invalid && <p role="alert">Enter a complete http:// or https:// URL to save it.</p>}
    </>
  );
}

/** Recorded source of a screenshot: editable, removable, and included in opt-in exports. */
export function SourceInfoSection({ source, enabled, onUpdateShot }: SourceInfoSectionProps) {
  const update = (field: EditableField, value: string | undefined) => {
    if (!source) return;
    const next: ScreenshotSource = { ...source };
    if (value) next[field] = value;
    else delete next[field];
    onUpdateShot({ source: next });
  };
  const time = source ? new Date(source.capturedAt) : null;
  return (
    <section className="inspector-section source-section" aria-labelledby="source-heading">
      <span className="section-label" id="source-heading">
        Source
      </span>
      {!source ? (
        <p className="section-intro">
          {enabled ? 'No source recorded.' : 'Source info is off. Enable in Settings → Features.'}
        </p>
      ) : (
        <>
          <p className="section-intro">
            {source.via === 'capture' ? 'Captured' : 'Imported'}{' '}
            {time && !Number.isNaN(time.getTime()) ? time.toLocaleString() : source.capturedAt}
            {source.display ? ` · ${source.display}` : ''}.{' '}
            {enabled ? 'Written into exported Markdown.' : 'Not exported while source info is off.'}
          </p>
          <SourceField
            label="App"
            data-testid="source-app"
            value={source.app ?? ''}
            maxLength={SOURCE_TEXT_LIMIT}
            onCommit={(value) => update('app', value)}
          />
          <SourceField
            label="Window title"
            data-testid="source-window-title"
            value={source.windowTitle ?? ''}
            maxLength={SOURCE_TEXT_LIMIT}
            onCommit={(value) => update('windowTitle', value)}
          />
          <SourceField
            label="URL"
            data-testid="source-url"
            url
            value={source.url ?? ''}
            maxLength={SOURCE_URL_LIMIT}
            onCommit={(value) => update('url', value)}
          />
          <Button variant="ghost" onClick={() => onUpdateShot({ source: undefined })}>
            <X size={15} aria-hidden="true" />
            Remove source info
          </Button>
        </>
      )}
    </section>
  );
}
