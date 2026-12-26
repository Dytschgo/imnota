import { ArrowLeft, ArrowRight, FolderOpen, Heart, PanelLeft, Plus, Search, Sparkles } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button, IconButton } from '../components/ui';
import { collectionDisplayName } from '../collection/collection-display-name';
import { useAppStore, type AppView } from '../store';
import { SideNav } from './SideNav';

export interface AppShellProps {
  children: ReactNode;
  searchShortcut?: string;
  saveState?: 'saved' | 'saving' | 'error';
  onRetrySave?(): void;
  onNavigate(view: AppView): void | Promise<void>;
  onNewProject(): void;
  onOpenProject(): void | Promise<void>;
  onOpenCollection(projectPath: string, collectionId: string): void | Promise<void>;
  onSearch(): void | Promise<void>;
  onBack?(): void | Promise<void>;
  onForward?(): void | Promise<void>;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onOpenPromptBundles(): void | Promise<void>;
  onToggleFavourite(): void | Promise<void>;
  onSelectProject?(projectPath: string): void | Promise<void>;
  onSetProjectPinned?(projectPath: string, pinned: boolean): void | Promise<void>;
  onAbout(): void;
  onDropFiles?(files: FileList): void | Promise<void>;
  navigationShortcuts?: Partial<
    Record<'projects' | 'recent' | 'favourites' | 'back' | 'forward' | 'settings', string>
  >;
  /** Rendered beside About while navigation is open; otherwise in the top bar. */
  renderUpdateControl?(placement: 'nav' | 'topbar'): ReactNode;
}

export function AppShell({
  children,
  searchShortcut,
  saveState,
  onRetrySave,
  onNavigate,
  onNewProject,
  onOpenProject,
  onOpenCollection,
  onSearch,
  onBack,
  onForward,
  canGoBack = false,
  canGoForward = false,
  onOpenPromptBundles,
  onToggleFavourite,
  onSelectProject,
  onSetProjectPinned,
  onAbout,
  onDropFiles,
  navigationShortcuts,
  renderUpdateControl,
}: AppShellProps) {
  const store = useAppStore(
    useShallow((state) => ({
      settings: state.settings,
      projects: state.projects,
      recentCollections: state.recentCollections,
      snapshot: state.snapshot,
      activeCollectionId: state.activeCollectionId,
      navigationOpen: state.navigationOpen,
      view: state.view,
      set: state.set,
    })),
  );
  const shellRef = useRef<HTMLDivElement>(null);
  const previousNavigationOpen = useRef(store.navigationOpen);
  const previousView = useRef(store.view);
  useLayoutEffect(() => {
    if (previousNavigationOpen.current !== store.navigationOpen) {
      shellRef.current
        ?.querySelector<HTMLButtonElement>(store.navigationOpen ? '.sidebar-toggle' : '.navigation-restore')
        ?.focus();
      previousNavigationOpen.current = store.navigationOpen;
    }
  }, [store.navigationOpen]);
  useLayoutEffect(() => {
    if (previousView.current === store.view) return;
    const target =
      store.view === 'settings'
        ? '.settings-navigation .settings-exit'
        : previousView.current === 'settings'
          ? store.navigationOpen
            ? '.side-nav [data-testid="settings-button"]'
            : '.navigation-restore'
          : null;
    if (target) shellRef.current?.querySelector<HTMLButtonElement>(target)?.focus();
    previousView.current = store.view;
  }, [store.navigationOpen, store.view]);
  const recentCollections = store.recentCollections;
  const activeProjectPath = store.snapshot?.projectPath;
  const activeCollection = store.snapshot?.project.collections.find(
    (collection) => collection.id === store.activeCollectionId,
  );
  return (
    <div
      ref={shellRef}
      className={`app-shell ${navigator.platform.toLowerCase().includes('mac') ? 'platform-mac' : ''} ${store.navigationOpen ? '' : 'navigation-hidden'} ${store.view === 'settings' ? 'settings-focused' : ''}`}
      data-testid="app-shell"
      onDragOver={(event) => {
        if (store.snapshot && onDropFiles) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!store.snapshot || !onDropFiles) return;
        event.preventDefault();
        void onDropFiles(event.dataTransfer.files);
      }}
    >
      <SideNav
        activeCollectionId={store.activeCollectionId}
        activeProjectPath={activeProjectPath}
        navigationOpen={store.navigationOpen}
        projects={store.projects}
        recentCollections={recentCollections}
        navigationShortcuts={navigationShortcuts}
        view={store.view}
        onAbout={onAbout}
        onNavigate={onNavigate}
        onNewProject={onNewProject}
        onOpenCollection={onOpenCollection}
        onSelectProject={onSelectProject}
        onSetProjectPinned={onSetProjectPinned}
        onSetNavigationOpen={(navigationOpen) => store.set({ navigationOpen })}
        updateControl={store.navigationOpen ? renderUpdateControl?.('nav') : undefined}
      />
      <main className="main-shell">
        <header className="topbar">
          {!store.navigationOpen && (
            <IconButton
              className="navigation-restore"
              label="Show navigation"
              onClick={() => store.set({ navigationOpen: true })}
            >
              <PanelLeft size={16} aria-hidden="true" />
            </IconButton>
          )}
          {!store.navigationOpen && renderUpdateControl?.('topbar')}
          <div className="topbar-navigation" aria-label="Navigation history">
            <IconButton
              label="Back"
              title={navigationShortcuts?.back ? `Back (${navigationShortcuts.back})` : 'Back'}
              disabled={!canGoBack}
              onClick={() => void onBack?.()}
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </IconButton>
            {canGoForward && (
              <IconButton
                label="Forward"
                title={navigationShortcuts?.forward ? `Forward (${navigationShortcuts.forward})` : 'Forward'}
                onClick={() => void onForward?.()}
              >
                <ArrowRight size={16} aria-hidden="true" />
              </IconButton>
            )}
          </div>
          <div className="crumbs">
            <span
              className="crumb-muted"
              title={store.view !== 'settings' && store.snapshot ? store.snapshot.project.name : undefined}
            >
              {store.view === 'settings'
                ? 'Settings'
                : store.snapshot
                  ? store.snapshot.project.name
                  : 'Projects'}
            </span>
            {store.snapshot && store.view !== 'settings' && (
              <>
                <span className="crumb-separator">/</span>
                <span
                  className="crumb-current"
                  title={
                    activeCollection
                      ? collectionDisplayName(
                          activeCollection.name,
                          store.snapshot!.projectPath,
                          store
                            .snapshot!.project.collections.filter((other) => other.id !== activeCollection.id)
                            .map((other) => other.name),
                        )
                      : undefined
                  }
                >
                  {activeCollection
                    ? collectionDisplayName(
                        activeCollection.name,
                        store.snapshot!.projectPath,
                        store
                          .snapshot!.project.collections.filter((other) => other.id !== activeCollection.id)
                          .map((other) => other.name),
                      )
                    : 'Collection'}
                </span>
                {saveState && (
                  <span className={`save-state ${saveState}`} data-testid="save-state" role="status">
                    <span className="save-dot" aria-hidden="true" />
                    {saveState === 'saving'
                      ? 'Saving\u2026'
                      : saveState === 'error'
                        ? 'Save failed'
                        : 'Saved'}
                  </span>
                )}
                {saveState === 'error' && onRetrySave && (
                  <Button variant="ghost" onClick={onRetrySave}>
                    Retry save
                  </Button>
                )}
              </>
            )}
          </div>
          <div className="topbar-actions">
            <button
              className="search-trigger"
              data-testid="search-trigger"
              onClick={() => void onSearch()}
              disabled={!store.settings.workspacePath}
              aria-label={searchShortcut ? `Search (${searchShortcut})` : 'Search'}
            >
              <Search size={15} aria-hidden="true" />
              <span>Search</span>
              {searchShortcut && <kbd>{searchShortcut}</kbd>}
            </button>
            {store.snapshot ? (
              <>
                <Button
                  variant="primary"
                  onClick={() => void onOpenPromptBundles()}
                  data-testid="share-prompt-bundles"
                  aria-haspopup="dialog"
                  title="Review and copy bundles"
                >
                  <Sparkles size={15} aria-hidden="true" />
                  Bundles
                </Button>
                <IconButton
                  label={store.snapshot.project.favourite ? 'Remove from favourites' : 'Add to favourites'}
                  onClick={() => void onToggleFavourite()}
                >
                  <Heart
                    size={16}
                    fill={store.snapshot.project.favourite ? 'currentColor' : 'none'}
                    aria-hidden="true"
                  />
                </IconButton>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => void onOpenProject()}>
                  <FolderOpen size={15} aria-hidden="true" />
                  Open
                </Button>
                <Button variant="primary" onClick={onNewProject} data-testid="new-project-button">
                  <Plus size={15} aria-hidden="true" />
                  New project
                </Button>
              </>
            )}
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}
