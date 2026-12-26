import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  FileImage,
  FileText,
  FolderOpen,
  SquareTerminal,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/ui';
import type { WindowsCopyVariantId } from '../../shared/workflow-bridge';
import type { ShortcutPlatform } from '../../shared/shortcuts';
import { copyVariantLabels } from './copy-variant-labels';
import './prompt-bundles.css';

export type PromptBundleCardState =
  'idle' | 'preparing' | 'writing' | 'copying' | 'copied' | 'cancelled' | 'error';

export type PromptDeliveryOutcome =
  'combined' | 'markdown' | 'image' | 'paths' | 'terminal' | 'files' | 'opened';

export type BundleDeliveryOutcome = PromptDeliveryOutcome | 'files-text' | 'files-rich';

/** What the last copy put on the clipboard, shown as "Last copied: …". */
const outcomeLabels: Record<BundleDeliveryOutcome, string> = {
  combined: 'Text + image',
  markdown: 'Markdown',
  image: 'Image',
  paths: 'File paths',
  terminal: 'Terminal hand-off',
  files: 'Files',
  'files-text': 'Files + text',
  'files-rich': 'Files + rich copy',
  opened: 'Files opened',
};

export interface PromptBundleCardModel {
  planId: string;
  artifactSessionId?: string;
  bundleNumber: number;
  pictureNumbers: readonly number[];
  screenshotCount: number;
  textCount?: number;
  /** Collection-wide, shared by every bundle in this plan. */
  excludedCount: number;
  width: number;
  height: number;
  estimatedBytes?: number;
  previewDataUrl?: string;
  delivery: 'clipboard' | 'file-only';
  warning?: string;
  state: PromptBundleCardState;
  error?: string;
  outcome?: BundleDeliveryOutcome;
  copyRevision?: number;
  /** The last Open action: the bundle's files or the export folder. */
  opened?: 'files' | 'folder';
  filenames?: readonly string[];
}

export interface PromptBundleActionRequest {
  planId: string;
  artifactSessionId?: string;
  bundleNumber: number;
}

export interface PromptBundleCardProps {
  bundle: PromptBundleCardModel;
  disabled?: boolean;
  /** Visual activity from dialog progress; does not change action availability. */
  active?: boolean;
  /** The dialog already shows this failure, so the card does not repeat it. */
  errorReported?: boolean;
  fallbackAvailable?: boolean;
  fileClipboardAvailable?: boolean;
  platform?: ShortcutPlatform;
  defaultCopyVariant?: WindowsCopyVariantId;
  onCopyFresh(request: PromptBundleActionRequest): void | Promise<void>;
  onCopyVariant?(request: PromptBundleActionRequest, variant: WindowsCopyVariantId): void | Promise<void>;
  onSelectCopyVariant?(
    request: PromptBundleActionRequest,
    variant: WindowsCopyVariantId,
  ): void | Promise<void>;
  onPrepareFreshFiles(request: PromptBundleActionRequest): void | Promise<void>;
  onCopyMarkdown?(request: PromptBundleActionRequest): void | Promise<void>;
  onCopyImage?(request: PromptBundleActionRequest): void | Promise<void>;
  onOpenFiles?(request: PromptBundleActionRequest): void | Promise<void>;
  onCopyPaths?(request: PromptBundleActionRequest): void | Promise<void>;
  /** `wsl` translates Windows paths for a WSL shell; only offered on Windows. */
  onCopyForTerminal?(request: PromptBundleActionRequest, wsl: boolean): void | Promise<void>;
  onLoadPreview?(request: PromptBundleActionRequest): void | Promise<void>;
  onAgentHandoff?(request: PromptBundleActionRequest): void | Promise<void>;
}

const busyStates: readonly PromptBundleCardState[] = ['preparing', 'writing', 'copying'];
/** Long enough for the success ring to finish one lap and fade. */
export const COPY_CELEBRATION_MS = 2200;

/** True only while a copy that just finished in this card is being acknowledged. */
function useCopyCelebration({ state, outcome, opened, error, planId, copyRevision }: PromptBundleCardModel) {
  const failed = Boolean(error);
  const [celebrating, setCelebrating] = useState(false);
  const previous = useRef({ state, outcome, planId, copyRevision });
  useEffect(() => {
    const wasBusy = busyStates.includes(previous.current.state);
    const newOutcome = outcome !== previous.current.outcome || planId !== previous.current.planId;
    const completedCopy =
      copyRevision !== undefined ? copyRevision !== previous.current.copyRevision : wasBusy || newOutcome;
    previous.current = { state, outcome, planId, copyRevision };
    setCelebrating(false);
    // Open retains the last clipboard outcome; copy completion clears `opened`.
    // Fallback copies finish idle; direct Markdown can also replace the plan
    // without making this card busy. A new outcome on that plan is completion.
    if (
      !completedCopy ||
      !['idle', 'copied'].includes(state) ||
      failed ||
      opened ||
      !outcome ||
      outcome === 'opened'
    )
      return;
    setCelebrating(true);
    const timer = window.setTimeout(() => setCelebrating(false), COPY_CELEBRATION_MS);
    return () => window.clearTimeout(timer);
  }, [failed, opened, outcome, planId, state, copyRevision]);
  return celebrating && ['idle', 'copied'].includes(state) && !failed && !opened;
}

function requestFor(bundle: PromptBundleCardModel): PromptBundleActionRequest {
  return {
    planId: bundle.planId,
    artifactSessionId: bundle.artifactSessionId,
    bundleNumber: bundle.bundleNumber,
  };
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'Size calculated on export';
  if (bytes < 1024) return `${Math.round(bytes)} B estimated`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB estimated`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB estimated`;
}

function pictureLabel(numbers: readonly number[]): string {
  const parts: string[] = [];
  for (let start = 0; start < numbers.length; start++) {
    let end = start;
    while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++;
    if (end - start >= 2) {
      parts.push(`${numbers[start]}–${numbers[end]}`);
      start = end;
    } else parts.push(String(numbers[start]));
  }
  return `${numbers.length === 1 ? 'Picture' : 'Pictures'} ${parts.join(', ')}`;
}

export function PromptBundleCard({
  bundle,
  disabled = false,
  active = false,
  errorReported = false,
  fallbackAvailable = false,
  fileClipboardAvailable = false,
  platform = 'windows',
  defaultCopyVariant = 'files',
  onCopyFresh,
  onCopyVariant,
  onSelectCopyVariant,
  onPrepareFreshFiles,
  onCopyMarkdown,
  onCopyImage,
  onOpenFiles,
  onCopyPaths,
  onCopyForTerminal,
  onLoadPreview,
  onAgentHandoff,
}: PromptBundleCardProps) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number; maxHeight: number }>();
  const optionsRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const restoreFocusAfterOption = useRef(false);
  const optionsMenuId = useId().replace(/:/g, '');
  const busy = busyStates.includes(bundle.state);
  const copied = bundle.state === 'copied' && !bundle.error;
  const celebrating = useCopyCelebration(bundle);
  const tone = bundle.error
    ? 'error'
    : bundle.warning || bundle.delivery === 'file-only'
      ? 'warning'
      : undefined;
  const savedLocally = Boolean(bundle.artifactSessionId || bundle.filenames?.length);
  const request = requestFor(bundle);
  const supportsFileVariants = fileClipboardAvailable && bundle.pictureNumbers.length > 0;
  const primaryVariant = supportsFileVariants ? defaultCopyVariant : 'rich';
  const primaryCopy = () =>
    primaryVariant === 'rich' ? onCopyFresh(request) : onCopyVariant?.(request, primaryVariant);
  const variantLabels = copyVariantLabels(platform);
  const dialog = optionsRef.current?.closest<HTMLElement>('[role="dialog"]');
  const menuPortal = dialog ?? (typeof document === 'undefined' ? undefined : document.body);

  // Keep the row mounted to observe direct-copy outcomes across plan replacement,
  // but discard the old plan's transient menu just as a remount used to do.
  useLayoutEffect(() => {
    if (menuRef.current?.contains(document.activeElement)) restoreFocusAfterOption.current = true;
    setOptionsOpen(false);
    setMenuPosition(undefined);
  }, [bundle.planId]);

  useLayoutEffect(() => {
    if (!optionsOpen) return;
    const menu = menuRef.current;
    if (!menu) return;
    menu.setAttribute('popover', 'manual');
    let nativePopoverOpen = false;
    try {
      if (typeof menu.showPopover === 'function') {
        menu.showPopover();
        nativePopoverOpen = true;
      }
    } catch {
      // Browsers without the Popover API retain the fixed-position menu.
    }
    const positionMenu = () => {
      const trigger = optionsRef.current?.querySelector<HTMLElement>('button');
      const dialogBounds = dialog?.getBoundingClientRect() ?? {
        left: 0,
        right: window.innerWidth,
        top: 0,
        bottom: window.innerHeight,
      };
      if (!trigger) return;
      const triggerBounds = trigger.getBoundingClientRect();
      const menuBounds = menu.getBoundingClientRect();
      const inset = 8;
      const bounds = {
        left: Math.max(inset, dialogBounds.left),
        right: Math.min(window.innerWidth - inset, dialogBounds.right),
        top: nativePopoverOpen ? inset : Math.max(inset, dialogBounds.top),
        bottom: nativePopoverOpen
          ? window.innerHeight - inset
          : Math.min(window.innerHeight - inset, dialogBounds.bottom),
      };
      const menuWidth = menuBounds.width || 156;
      // A short dialog can be smaller than its menu. Use the top layer's
      // available space and scroll the menu instead of covering its trigger.
      const menuHeight = Math.max(menu.scrollHeight + 2, menuBounds.height);
      const roomBelow = bounds.bottom - triggerBounds.bottom - 6;
      const roomAbove = triggerBounds.top - bounds.top - 6;
      const below = roomBelow >= menuHeight || roomBelow >= roomAbove;
      const maxHeight = Math.max(0, below ? roomBelow : roomAbove);
      const top = below ? triggerBounds.bottom + 6 : triggerBounds.top - Math.min(menuHeight, maxHeight) - 6;
      // Above the trigger, leave the dialog close button reachable. Below,
      // align to the dialog edge so the menu doesn't cut through a footer button.
      const right = below ? bounds.right : triggerBounds.left;
      const left = Math.min(
        Math.max(bounds.left, right - menuWidth),
        Math.max(bounds.left, bounds.right - menuWidth),
      );
      setMenuPosition({ left: Math.round(left), top: Math.round(top), maxHeight: Math.floor(maxHeight) });
    };
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (
        !optionsRef.current?.contains(event.target as Node) &&
        !menuRef.current?.contains(event.target as Node)
      )
        setOptionsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOptionsOpen(false);
      optionsRef.current?.querySelector<HTMLElement>('button')?.focus();
    };
    positionMenu();
    menu.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    document.addEventListener('pointerdown', closeOnOutsidePress);
    document.addEventListener('scroll', positionMenu, true);
    window.addEventListener('resize', positionMenu);
    dialog?.addEventListener('keydown', closeOnEscape, true);
    return () => {
      if (nativePopoverOpen) menu.hidePopover?.();
      document.removeEventListener('pointerdown', closeOnOutsidePress);
      document.removeEventListener('scroll', positionMenu, true);
      window.removeEventListener('resize', positionMenu);
      dialog?.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [dialog, optionsOpen]);

  useLayoutEffect(() => {
    if (optionsOpen || !restoreFocusAfterOption.current) return;
    restoreFocusAfterOption.current = false;
    const trigger = optionsRef.current?.querySelector<HTMLButtonElement>('button');
    if (trigger && !trigger.disabled) return void trigger.focus();
    const fallback = dialog?.querySelector<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
    );
    (fallback ?? dialog)?.focus();
  }, [busy, dialog, disabled, optionsOpen]);

  const runOption = (action?: (selection: PromptBundleActionRequest) => void | Promise<void>) => {
    restoreFocusAfterOption.current = true;
    setOptionsOpen(false);
    void action?.(request);
  };
  const moveOptionFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
    );
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowUp'
            ? (current - 1 + items.length) % items.length
            : (current + 1) % items.length;
    items[next]?.focus();
  };
  const toggleOptions = () => {
    if (optionsOpen) setOptionsOpen(false);
    else {
      setMenuPosition(undefined);
      setOptionsOpen(true);
    }
  };

  const showFallbacks =
    fallbackAvailable || bundle.delivery === 'file-only' || Boolean(bundle.warning || bundle.error);
  const textCount = bundle.textCount ?? 0;
  const content = [
    bundle.pictureNumbers.length ? pictureLabel(bundle.pictureNumbers) : '',
    textCount ? `${textCount} text block${textCount === 1 ? '' : 's'}` : '',
  ].filter(Boolean);

  return (
    <article
      data-testid="prompt-bundle-card"
      data-bundle-number={bundle.bundleNumber}
      data-state={bundle.state}
      data-active={active || undefined}
      data-tone={tone}
      data-celebrate={celebrating || undefined}
      className="prompt-bundle-card"
      aria-labelledby={`prompt-bundle-${bundle.bundleNumber}`}
      aria-busy={busy}
    >
      <button
        type="button"
        className="prompt-bundle-preview"
        aria-label={`Open full bundle preview for Bundle ${bundle.bundleNumber}`}
        disabled={disabled || !onLoadPreview || busy || !bundle.pictureNumbers.length}
        onClick={() => void onLoadPreview?.(request)}
      >
        {bundle.previewDataUrl ? (
          <img src={bundle.previewDataUrl} alt={`First picture in Bundle ${bundle.bundleNumber}`} />
        ) : bundle.pictureNumbers.length ? (
          <FileImage size={22} aria-hidden="true" />
        ) : (
          <FileText size={22} aria-hidden="true" />
        )}
      </button>
      <div className="prompt-bundle-body">
        <div className="prompt-bundle-heading">
          <h3 id={`prompt-bundle-${bundle.bundleNumber}`}>Bundle {bundle.bundleNumber}</h3>
          <div className="prompt-bundle-states">
            {savedLocally && (
              <span className="prompt-bundle-state prompt-bundle-state-saved">Saved locally</span>
            )}
            {bundle.opened && !bundle.error && (
              <span className="prompt-bundle-state prompt-bundle-state-saved" role="status">
                {bundle.opened === 'folder' ? 'Export folder opened' : 'Files opened'}
              </span>
            )}
            {bundle.outcome && bundle.outcome !== 'opened' && !bundle.error && (
              <span className="prompt-bundle-state prompt-bundle-state-success" role="status">
                <Check size={13} aria-hidden="true" /> Last copied: {outcomeLabels[bundle.outcome]}
              </span>
            )}
          </div>
        </div>
        <details className="prompt-bundle-files">
          <summary title="Show size and file details">
            {content.length ? content.map((part) => <span key={part}>{part}</span>) : 'Details'}
          </summary>
          <dl className="prompt-bundle-facts">
            {bundle.width > 0 && bundle.height > 0 && (
              <div>
                <dt>Canvas</dt>
                <dd>
                  {bundle.width} × {bundle.height}
                </dd>
              </div>
            )}
            <div>
              <dt>Size</dt>
              <dd>{formatBytes(bundle.estimatedBytes)}</dd>
            </div>
          </dl>
          {bundle.filenames?.length ? (
            <ul>
              {bundle.filenames.map((filename) => (
                <li key={filename}>{filename}</li>
              ))}
            </ul>
          ) : null}
        </details>
        {(bundle.warning || bundle.delivery === 'file-only') && (
          <p className="prompt-bundle-warning" role={bundle.delivery === 'clipboard' ? 'alert' : undefined}>
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              {bundle.warning ??
                'This full-resolution prompt exceeds safe clipboard limits. Use the saved files instead.'}
            </span>
          </p>
        )}
        {bundle.error && !errorReported && (
          <p className="prompt-bundle-error" role="alert">
            {bundle.error}
          </p>
        )}
        {savedLocally && onAgentHandoff && (
          <Button
            variant="ghost"
            data-testid={`agent-handoff-${bundle.bundleNumber}`}
            disabled={busy || disabled || !bundle.artifactSessionId}
            onClick={() => void onAgentHandoff(request)}
          >
            Agent handoff
          </Button>
        )}
        {showFallbacks && (
          <div
            className="prompt-bundle-fallbacks"
            aria-label={`Bundle ${bundle.bundleNumber} fallback actions`}
          >
            <Button
              variant="ghost"
              disabled={busy || disabled || !onCopyMarkdown}
              onClick={() => void onCopyMarkdown?.(request)}
            >
              <FileText size={14} aria-hidden="true" /> Copy Markdown only
            </Button>
            <Button
              variant="ghost"
              disabled={busy || disabled || !onCopyImage || !bundle.pictureNumbers.length}
              onClick={() => void onCopyImage?.(request)}
            >
              <FileImage size={14} aria-hidden="true" /> Copy image only
            </Button>
            <Button
              variant="ghost"
              disabled={busy || disabled || !onOpenFiles}
              onClick={() => void onOpenFiles?.(request)}
            >
              <FolderOpen size={14} aria-hidden="true" /> Open files
            </Button>
            <Button
              variant="ghost"
              disabled={busy || disabled || !onCopyPaths}
              onClick={() => void onCopyPaths?.(request)}
            >
              <Copy size={14} aria-hidden="true" /> Copy file paths
            </Button>
          </div>
        )}
      </div>
      <div className={`prompt-bundle-primary${copied ? ' is-copied' : ''}`}>
        {bundle.delivery === 'clipboard' ? (
          <Button
            data-testid={`copy-bundle-${bundle.bundleNumber}`}
            className={`prompt-bundle-copy${copied ? ' is-copied' : ''}`}
            variant="primary"
            aria-label={variantLabels[primaryVariant].label}
            busy={busy}
            disabled={disabled || (primaryVariant !== 'rich' && !onCopyVariant)}
            title={variantLabels[primaryVariant].detail}
            onClick={() => void primaryCopy()}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            <span>{variantLabels[primaryVariant].label}</span>
          </Button>
        ) : (
          <Button
            className="prompt-bundle-copy"
            variant="primary"
            busy={busy}
            disabled={disabled}
            onClick={() => void onPrepareFreshFiles(request)}
          >
            <FolderOpen size={15} aria-hidden="true" /> Prepare files
          </Button>
        )}
        <div className="prompt-bundle-options" ref={optionsRef}>
          <Button
            variant="ghost"
            aria-label="Copy options"
            aria-haspopup="menu"
            aria-expanded={optionsOpen}
            aria-controls={optionsOpen ? optionsMenuId : undefined}
            disabled={busy || disabled}
            onClick={toggleOptions}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
          {optionsOpen &&
            menuPortal &&
            createPortal(
              <div
                ref={menuRef}
                id={optionsMenuId}
                className="prompt-bundle-options-menu"
                role="menu"
                aria-label={`Bundle ${bundle.bundleNumber} options`}
                onKeyDown={moveOptionFocus}
                style={menuPosition}
              >
                {supportsFileVariants && (
                  <div className="prompt-bundle-options-heading">
                    <strong>Default copy format</strong>
                  </div>
                )}
                {supportsFileVariants &&
                  (['files', 'files-rich', 'rich'] as const).map((variant) => (
                    <button
                      key={variant}
                      type="button"
                      role="menuitem"
                      aria-label={variantLabels[variant].label}
                      aria-current={primaryVariant === variant ? 'true' : undefined}
                      disabled={!onSelectCopyVariant}
                      onClick={() => runOption(() => onSelectCopyVariant?.(request, variant))}
                    >
                      {primaryVariant === variant ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      <span>
                        {variantLabels[variant].label}
                        <small>{variantLabels[variant].detail}</small>
                      </span>
                    </button>
                  ))}
                {supportsFileVariants && <div className="prompt-bundle-options-separator" role="separator" />}
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onCopyMarkdown}
                  onClick={() => runOption(onCopyMarkdown)}
                >
                  <FileText size={14} aria-hidden="true" /> Copy Markdown
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onCopyImage || !bundle.pictureNumbers.length}
                  onClick={() => runOption(onCopyImage)}
                >
                  <FileImage size={14} aria-hidden="true" /> Copy PNG
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onCopyPaths}
                  onClick={() => runOption(onCopyPaths)}
                >
                  <Copy size={14} aria-hidden="true" /> Copy file paths
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onCopyForTerminal}
                  onClick={() => runOption((target) => onCopyForTerminal?.(target, false))}
                >
                  <SquareTerminal size={14} aria-hidden="true" /> Copy for terminal
                </button>
                {platform === 'windows' && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!onCopyForTerminal}
                    onClick={() => runOption((target) => onCopyForTerminal?.(target, true))}
                  >
                    <SquareTerminal size={14} aria-hidden="true" /> Copy for terminal (WSL paths)
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onOpenFiles}
                  onClick={() => runOption(onOpenFiles)}
                >
                  <FolderOpen size={14} aria-hidden="true" /> Open files
                </button>
                <button type="button" role="menuitem" onClick={() => runOption(onPrepareFreshFiles)}>
                  <FolderOpen size={14} aria-hidden="true" /> Prepare fresh files
                </button>
              </div>,
              menuPortal,
            )}
        </div>
      </div>
    </article>
  );
}
