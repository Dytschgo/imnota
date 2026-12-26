import { memo, useEffect, useState, type ReactNode } from 'react';
import { Copy, PanelRight, Trash2, Undo2 } from 'lucide-react';
import type { Annotation, ScreenshotRecord } from '../../shared/types';
import { ANNOTATION_COLORS } from '../canvas/annotation-layout';
import { Button, EmptyState, TextArea, TextInput } from '../components/ui';
import { SourceInfoSection } from './SourceInfoSection';

export interface ScreenshotInspectorProps {
  headerAction?: ReactNode;
  shot: ScreenshotRecord | null;
  selectedAnnotation: Annotation | null;
  onUpdateShot(patch: Partial<ScreenshotRecord>): void;
  onDescriptionChange(value: string): void;
  onUndoDescription(): void;
  canUndoDescription: boolean;
  onChangeAnnotation(patch: Partial<Annotation>): void;
  onDeleteAnnotation(): void;
  onDuplicate(): void | Promise<void>;
  duplicateShortcut?: string;
  /** Source info setting; defaults to off. */
  sourceContextEnabled?: boolean;
}

function AnnotationNumberInput({
  label,
  value,
  onCommit,
  min,
  max,
  step,
  disabled,
}: {
  label: string;
  value: number;
  onCommit(value: number): void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    let next = Number(draft);
    if (!draft.trim() || !Number.isFinite(next)) next = value;
    if (step === 1) next = Math.round(next);
    next = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, next));
    if (step === 1 && !Number.isSafeInteger(next)) next = value;
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <TextInput
      label={label}
      type="number"
      value={draft}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** Memoized: Workspace keeps its handlers stable, so canvas-only changes skip the inspector. */
export const ScreenshotInspector = memo(function ScreenshotInspector({
  headerAction,
  shot,
  selectedAnnotation,
  onUpdateShot,
  onDescriptionChange,
  onUndoDescription,
  canUndoDescription,
  onChangeAnnotation,
  onDeleteAnnotation,
  onDuplicate,
  duplicateShortcut,
  sourceContextEnabled = false,
}: ScreenshotInspectorProps) {
  if (!shot)
    return (
      <aside className="inspector" aria-label="Inspector" data-testid="inspector-panel">
        <div className="inspector-heading">
          <h2>Inspector</h2>
          {headerAction}
        </div>
        <EmptyState
          icon={<PanelRight size={20} aria-hidden="true" />}
          title="Inspector"
          description="Select a screenshot to edit its description and prompt details."
        />
      </aside>
    );

  return (
    <aside className="inspector" aria-label="Screenshot inspector" data-testid="inspector-panel">
      <div className="inspector-heading">
        <div>
          <span className="eyebrow">SCREENSHOT {String(shot.position + 1).padStart(2, '0')}</span>
          <h2>Screenshot context</h2>
        </div>
        {headerAction}
      </div>
      <div className="inspector-scroll">
        <section className="inspector-section context-section" aria-label="Context">
          <TextInput
            label="Title"
            value={shot.title}
            onChange={(event) => onUpdateShot({ title: event.target.value })}
          />
          <div className="description-field">
            <div className="field-heading">
              <span className="field-label">Description</span>
              <Button
                variant="ghost"
                aria-label="Undo description"
                disabled={!canUndoDescription}
                onClick={onUndoDescription}
              >
                <Undo2 size={14} aria-hidden="true" />
                Undo
              </Button>
            </div>
            <TextArea
              aria-label="Description"
              rows={6}
              placeholder="What should change or stay?"
              value={shot.description}
              onChange={(event) => onDescriptionChange(event.target.value)}
            />
          </div>
          <label className="field">
            <span className="field-label">Priority for agent</span>
            <select
              aria-label="Priority for agent"
              value={shot.priority}
              onChange={(event) =>
                onUpdateShot({ priority: event.target.value as ScreenshotRecord['priority'] })
              }
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
          {shot.conflict && (
            <p className="conflict-notice">
              {shot.includeInExport
                ? 'Copy conflict · included manually in prompt bundles'
                : 'Copy conflict · excluded from prompt bundles'}
            </p>
          )}
        </section>
        <SourceInfoSection
          key={shot.id}
          source={shot.source}
          enabled={sourceContextEnabled}
          onUpdateShot={onUpdateShot}
        />
        {selectedAnnotation && (
          <section
            key={selectedAnnotation.id}
            className="annotation-properties inspector-section"
            aria-labelledby="selected-annotation-heading"
          >
            <span className="section-label" id="selected-annotation-heading">
              Selected annotation
            </span>
            <div className="property-line">
              <span>Type</span>
              <strong>{selectedAnnotation.kind.replace('-', ' ')}</strong>
            </div>
            <fieldset className="annotation-color-fieldset">
              <legend>Colour</legend>
              <div
                className="annotation-palette inspector-palette"
                role="group"
                aria-label="Selected annotation color"
              >
                {ANNOTATION_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Set selected annotation color to ${color}`}
                    aria-pressed={
                      (selectedAnnotation.stroke ?? selectedAnnotation.fill)?.toLowerCase() === color
                    }
                    className={
                      (selectedAnnotation.stroke ?? selectedAnnotation.fill)?.toLowerCase() === color
                        ? 'is-active'
                        : ''
                    }
                    style={{ '--swatch': color } as React.CSSProperties}
                    onClick={() =>
                      onChangeAnnotation(
                        selectedAnnotation.kind === 'highlight' ||
                          selectedAnnotation.kind === 'callout' ||
                          selectedAnnotation.kind === 'step'
                          ? { fill: color, stroke: color }
                          : { stroke: color },
                      )
                    }
                  />
                ))}
              </div>
            </fieldset>
            <div className="field-grid">
              <AnnotationNumberInput
                label="Stroke width"
                value={selectedAnnotation.strokeWidth ?? 4}
                min={1}
                max={20}
                onCommit={(value) => onChangeAnnotation({ strokeWidth: value })}
              />
              <AnnotationNumberInput
                label="Opacity"
                value={selectedAnnotation.opacity ?? 1}
                min={0.1}
                max={1}
                step={0.1}
                onCommit={(value) => onChangeAnnotation({ opacity: value })}
              />
            </div>
            {(selectedAnnotation.kind === 'text' || selectedAnnotation.kind === 'callout') && (
              <TextInput
                label="Text"
                value={selectedAnnotation.text ?? ''}
                onChange={(event) => onChangeAnnotation({ text: event.target.value })}
              />
            )}
            <div className="field-grid">
              <AnnotationNumberInput
                label="Layer order"
                value={selectedAnnotation.zIndex}
                onCommit={(value) => onChangeAnnotation({ zIndex: value })}
              />
              <AnnotationNumberInput
                label="Rotation"
                value={selectedAnnotation.rotation ?? 0}
                disabled={['crop', 'pixelate'].includes(selectedAnnotation.kind)}
                onCommit={(value) => onChangeAnnotation({ rotation: value })}
              />
            </div>
            {['text', 'callout'].includes(selectedAnnotation.kind) && (
              <>
                <AnnotationNumberInput
                  label="Font size"
                  value={selectedAnnotation.fontSize ?? 24}
                  min={8}
                  max={200}
                  onCommit={(value) => onChangeAnnotation({ fontSize: value })}
                />
                <TextInput
                  label="Font family"
                  value={selectedAnnotation.fontFamily ?? 'Arial'}
                  onChange={(event) => onChangeAnnotation({ fontFamily: event.target.value })}
                />
                <label className="field">
                  <span className="field-label">Text alignment</span>
                  <select
                    aria-label="Text alignment"
                    value={selectedAnnotation.align ?? 'left'}
                    onChange={(event) =>
                      onChangeAnnotation({ align: event.target.value as Annotation['align'] })
                    }
                  >
                    <option value="left">Left</option>
                    <option value="center">Centre</option>
                    <option value="right">Right</option>
                  </select>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={selectedAnnotation.fontStyle === 'bold'}
                    onChange={(event) =>
                      onChangeAnnotation({ fontStyle: event.target.checked ? 'bold' : 'normal' })
                    }
                  />
                  Bold text
                </label>
              </>
            )}
            {selectedAnnotation.kind === 'step' && (
              <AnnotationNumberInput
                label="Step number"
                value={selectedAnnotation.stepNumber ?? 1}
                min={1}
                step={1}
                onCommit={(value) => onChangeAnnotation({ stepNumber: value })}
              />
            )}
            {selectedAnnotation.kind === 'arrow' && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={selectedAnnotation.arrowhead !== false}
                  onChange={(event) => onChangeAnnotation({ arrowhead: event.target.checked })}
                />
                Show arrowhead
              </label>
            )}
            {selectedAnnotation.kind === 'pixelate' && (
              <AnnotationNumberInput
                label="Pixel block size"
                value={selectedAnnotation.blurIntensity ?? 14}
                min={4}
                max={100}
                onCommit={(value) => onChangeAnnotation({ blurIntensity: value })}
              />
            )}
            <Button variant="ghost" className="annotation-delete" onClick={onDeleteAnnotation}>
              <Trash2 size={15} aria-hidden="true" />
              Delete annotation
            </Button>
          </section>
        )}
        {/* Duplicate acts on the screenshot in this project; it does not export anything. */}
        <section className="inspector-section export-section" aria-labelledby="screenshot-actions-heading">
          <span className="section-label" id="screenshot-actions-heading">
            Actions
          </span>
          <Button
            variant="ghost"
            title={duplicateShortcut && `Duplicate (${duplicateShortcut})`}
            onClick={() => void onDuplicate()}
          >
            <Copy size={15} aria-hidden="true" />
            Duplicate screenshot
          </Button>
        </section>
      </div>
    </aside>
  );
});
