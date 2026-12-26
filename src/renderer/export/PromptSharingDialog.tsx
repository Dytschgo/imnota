import { AlertTriangle, CloudUpload, FolderOpen, Square } from 'lucide-react';
import type { PromptBundleProgress } from '../../shared/prompt-bundles';
import type { WindowsCopyVariantId } from '../../shared/workflow-bridge';
import type { ShortcutPlatform } from '../../shared/shortcuts';
import { Button, Modal } from '../components/ui';
import {
  PromptBundleCard,
  type PromptBundleActionRequest,
  type PromptBundleCardModel,
} from './PromptBundleCard';
import type { PromptBundleControllerError, SavedHandoffReceipt } from './prompt-export-controller-core';
import './prompt-bundles.css';

export interface PromptSharingDialogProps {
  hidden?: boolean;
  fileClipboardAvailable?: boolean;
  platform?: ShortcutPlatform;
  defaultCopyVariant?: WindowsCopyVariantId;
  bundles: readonly PromptBundleCardModel[];
  progress?: PromptBundleProgress;
  error?: PromptBundleControllerError;
  preferenceError?: string;
  cleanupPending?: boolean;
  noContentMessage?: string;
  onClose(): void;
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
  onCopyForTerminal?(request: PromptBundleActionRequest, wsl: boolean): void | Promise<void>;
  onLoadPreview?(request: PromptBundleActionRequest): void | Promise<void>;
  onOpenExportFolder?(): void | Promise<void>;
  onCancel?(): void | Promise<void>;
  onRebuild?(): void | Promise<void>;
  onRetry?(): void | Promise<void>;
  onRetryCleanup?(): void | Promise<void>;
  onShareHosted?(): void | Promise<void>;
  savedHandoff?: SavedHandoffReceipt;
  onAgentHandoff?(request: PromptBundleActionRequest): void | Promise<void>;
}

function collectionSummary(bundles: readonly PromptBundleCardModel[]): string {
  const included = bundles.reduce(
    (count, row) => count + row.pictureNumbers.length + (row.textCount ?? 0),
    0,
  );
  const items = included === 1 ? '1 item' : `${included} items`;
  const scope = bundles.length === 1 ? items : `${items} in ${bundles.length} bundles`;
  const excluded = bundles[0].excludedCount;
  return excluded ? `${scope} · ${excluded} excluded` : scope;
}

function progressLabel(progress: PromptBundleProgress): string {
  if (progress.phase === 'complete') return progress.message ?? 'Export complete';
  if (progress.phase === 'cancelled') return progress.message ?? 'Export cancelled';
  if (progress.phase === 'error') return progress.message ?? 'Export failed';
  if (progress.message) return progress.message;
  if (progress.bundleNumber && progress.totalBundles) {
    const action = {
      checking: 'Loading saved',
      planning: 'Preparing',
      rendering: 'Rendering',
      writing: 'Writing',
      copying: 'Copying',
    }[progress.phase];
    return `${action} Bundle ${progress.bundleNumber} of ${progress.totalBundles}`;
  }
  return 'Preparing bundles';
}

export function PromptSharingDialog({
  bundles,
  hidden = false,
  fileClipboardAvailable = false,
  platform = 'windows',
  defaultCopyVariant = 'files',
  progress,
  error,
  preferenceError,
  cleanupPending = false,
  noContentMessage,
  onClose,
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
  onOpenExportFolder,
  onCancel,
  onRetryCleanup,
  onRebuild,
  onRetry,
  onShareHosted,
  savedHandoff,
  onAgentHandoff,
}: PromptSharingDialogProps) {
  const busy = progress
    ? ['checking', 'planning', 'rendering', 'writing', 'copying'].includes(progress.phase)
    : false;
  const saved = savedHandoff?.selection;
  const singleHandoff =
    bundles.length === 1 &&
    saved?.artifactSessionId &&
    saved.artifactSessionId === bundles[0].artifactSessionId &&
    saved.bundleNumber === bundles[0].bundleNumber &&
    saved.planId === bundles[0].planId;
  const summary =
    bundles.length && !error && (!progress || progress.phase === 'complete')
      ? collectionSummary(bundles)
      : undefined;
  const privacy = onShareHosted && bundles.length ? 'Copy doesn’t upload files.' : undefined;
  // Splitting can advance progress before the replacement cards arrive. Their
  // numbers no longer identify the same content, so show continuation on the last
  // row and explain it in the status rather than implying an exact bundle match.
  const updatingRows = Boolean(
    busy &&
    progress?.bundleNumber &&
    bundles.length &&
    ((progress.totalBundles !== undefined && progress.totalBundles !== bundles.length) ||
      !bundles.some((bundle) => bundle.bundleNumber === progress.bundleNumber)),
  );
  const activeBundleNumber = busy
    ? updatingRows
      ? bundles.at(-1)?.bundleNumber
      : progress?.bundleNumber
    : undefined;
  // bundleNumber is the item being processed, not completed work, and rendering can
  // split the plan again before writing starts, so it is not shown as a percentage.
  const hasCardResult =
    progress?.phase === 'complete' &&
    !progress.message &&
    bundles.some((card) => card.bundleNumber === progress.bundleNumber && (card.outcome || card.warning));
  const progressValue = progress?.phase === 'complete' ? 100 : undefined;
  const showProgressBar =
    progress && ['planning', 'rendering', 'writing', 'complete'].includes(progress.phase);
  const rebuildBundle =
    bundles.find(
      (bundle) =>
        bundle.planId === error?.bundle?.planId &&
        bundle.artifactSessionId === error.bundle.artifactSessionId &&
        bundle.bundleNumber === error.bundle.bundleNumber,
    ) ??
    bundles.find((bundle) => bundle.state === 'error') ??
    bundles[0];
  // The hairline mirrors the status below it; it never shows a measured amount.
  const hairlineTone = busy
    ? 'busy'
    : error || progress?.phase === 'error'
      ? 'error'
      : progress?.phase === 'complete' && !hasCardResult
        ? 'complete'
        : 'idle';
  return (
    <Modal
      hidden={hidden}
      title="Share bundles"
      description={[summary, privacy].filter(Boolean).join(' · ')}
      onClose={onClose}
      closeTestId="prompt-sharing-close"
    >
      <section className="prompt-sharing-dialog" aria-busy={busy} data-testid="prompt-sharing-dialog">
        <div className="prompt-sharing-hairline" data-tone={hairlineTone} aria-hidden="true">
          <span />
        </div>
        {progress && !hasCardResult && !(error && progress.phase === 'error') && (
          <div className={`prompt-sharing-progress prompt-sharing-progress-${progress.phase}`} role="status">
            <div>
              <span>{progressLabel(progress)}</span>
              {progressValue !== undefined && <strong>{progressValue}%</strong>}
            </div>
            {updatingRows && <p>Updating bundles…</p>}
            {showProgressBar && (
              <progress value={progressValue} max={100} aria-label="Prompt export progress" />
            )}
          </div>
        )}
        {error && (
          <div className="prompt-sharing-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <div className="prompt-sharing-error-content">
              <span>{error.message}</span>
              {error.technicalDetails && (
                <details>
                  <summary>Technical details</summary>
                  <p>{error.technicalDetails}</p>
                </details>
              )}
            </div>
            {/* A pending cleanup blocks every other export action, so it always wins. */}
            {(cleanupPending || error.recovery === 'retry-cleanup') && onRetryCleanup ? (
              <Button variant="soft" disabled={busy} onClick={() => void onRetryCleanup()}>
                Retry cleanup
              </Button>
            ) : error.retryable && error.recovery === 'retry' && onRetry ? (
              <Button variant="soft" disabled={busy} onClick={() => void onRetry()}>
                Try again
              </Button>
            ) : error.retryable && error.recovery === 'rebuild' && (rebuildBundle || onRebuild) ? (
              <Button
                variant="soft"
                disabled={busy || cleanupPending}
                onClick={() => {
                  if (rebuildBundle)
                    void onPrepareFreshFiles({
                      planId: rebuildBundle.planId,
                      artifactSessionId: rebuildBundle.artifactSessionId,
                      bundleNumber: rebuildBundle.bundleNumber,
                    });
                  else void onRebuild?.();
                }}
              >
                Rebuild bundles
              </Button>
            ) : null}
          </div>
        )}
        {preferenceError && (
          <div className="prompt-sharing-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{preferenceError}</span>
          </div>
        )}
        {!bundles.length && (busy || error) ? null : !bundles.length ? (
          <div className="prompt-sharing-empty">
            <AlertTriangle size={20} aria-hidden="true" />
            <div>
              <h3>Nothing to export yet</h3>
              <p>{noContentMessage ?? 'Include a picture, text block or drawing.'}</p>
            </div>
          </div>
        ) : (
          <div className="prompt-bundle-list">
            {bundles.map((bundle) => (
              <PromptBundleCard
                key={bundle.bundleNumber}
                bundle={bundle}
                active={activeBundleNumber === bundle.bundleNumber}
                disabled={busy}
                fileClipboardAvailable={fileClipboardAvailable}
                platform={platform}
                defaultCopyVariant={defaultCopyVariant}
                errorReported={Boolean(error)}
                fallbackAvailable={Boolean(error?.fallbackAvailable && bundle === rebuildBundle)}
                onCopyFresh={onCopyFresh}
                onCopyVariant={onCopyVariant}
                onSelectCopyVariant={onSelectCopyVariant}
                onPrepareFreshFiles={onPrepareFreshFiles}
                onCopyMarkdown={onCopyMarkdown}
                onCopyImage={onCopyImage}
                onOpenFiles={onOpenFiles}
                onCopyPaths={onCopyPaths}
                onCopyForTerminal={onCopyForTerminal}
                onLoadPreview={onLoadPreview}
                onAgentHandoff={singleHandoff ? undefined : onAgentHandoff}
              />
            ))}
          </div>
        )}
        <footer className="prompt-sharing-footer">
          {bundles.some((bundle) => bundle.pictureNumbers.length > 0) && (
            <details className="prompt-sharing-info">
              <summary>Copy help</summary>
              <p>
                {fileClipboardAvailable && 'Set the default format in Copy options. '}
                If your app accepts only one format, copy Markdown and PNG separately.
              </p>
            </details>
          )}
          <div>
            {savedHandoff && onAgentHandoff && (
              <Button
                variant="ghost"
                data-testid="last-saved-handoff"
                title={savedHandoff.collectionName}
                disabled={busy}
                onClick={() => void onAgentHandoff(savedHandoff.selection)}
              >
                {singleHandoff ? 'Agent handoff' : 'Last saved handoff'}
              </Button>
            )}
            {onOpenExportFolder && (
              <Button variant="ghost" disabled={busy} onClick={() => void onOpenExportFolder()}>
                <FolderOpen size={14} aria-hidden="true" /> Open export folder
              </Button>
            )}
            {onShareHosted && (
              <Button variant="soft" disabled={busy || !bundles.length} onClick={() => void onShareHosted()}>
                <CloudUpload size={14} aria-hidden="true" /> Share online
              </Button>
            )}
            {busy && onCancel && (
              <Button variant="soft" onClick={() => void onCancel()}>
                <Square size={12} aria-hidden="true" /> Cancel
              </Button>
            )}
          </div>
        </footer>
      </section>
    </Modal>
  );
}
