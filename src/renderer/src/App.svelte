<script lang="ts">
  import * as m from '$paraglide/messages';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import StatusBar from '$lib/components/StatusBar.svelte';
  import ProgressPanel from '$lib/components/ProgressPanel.svelte';
  import LogPanel from '$lib/components/LogPanel.svelte';
  import SetupWizard from '$lib/components/SetupWizard.svelte';
  import LicenseViewer from '$lib/components/LicenseViewer.svelte';
  import AnnotationEditor from '$lib/components/AnnotationEditor.svelte';
  import { annotationEditor } from '$lib/stores/annotation.svelte';
  import ToastOutlet from '$lib/components/ToastOutlet.svelte';
  import AnalysisPage from './pages/AnalysisPage.svelte';
  import DetectionsPage from './pages/DetectionsPage.svelte';
  import MapPage from './pages/MapPage.svelte';
  import SpeciesPage from './pages/SpeciesPage.svelte';
  import SettingsPage from './pages/SettingsPage.svelte';
  import { appState, catalogChanged, isDark, refreshCatalogStats } from '$lib/stores/app.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { galleryStore, loadModels, setInstalled } from '$lib/stores/gallery.svelte';
  import { followModelInstalls } from '$lib/stores/modelInstall.svelte';
  import {
    analysisState,
    handleAnalysisEvent,
    joinRunningAnalysis,
    resetAnalysis,
    type BirdaEventEnvelope,
  } from '$lib/stores/analysis.svelte';
  import { addLog, type LogEntry } from '$lib/stores/log.svelte';
  import {
    getSettings,
    startAnalysis,
    cancelAnalysis,
    getAnalysisStatus,
    onAnalysisProgress,
    onAnalysisStatusChanged,
    onLog,
    onModelInstallFinished,
    onModelsChanged,
    onSetupWizard,
    onShowLicenses,
  } from '$lib/utils/ipc';
  import { setupMenuListeners, isTab } from '$lib/utils/shortcuts';
  import { followSelectedModel } from '$lib/utils/models';
  import { completedRunNavigation } from '$lib/utils/navigation';
  import { onMount, untrack } from 'svelte';
  import type { AnalysisResult, AnalysisStatus } from '$shared/types';
  import { COMPLETE_RUN_STATUSES } from '$shared/constants';

  let showWizard = $state<boolean | null>(null); // null = loading, true/false = resolved
  let showLicenses = $state(false);

  /** Loads the installed models if they are not known yet; birda may be missing until the user sets its path. */
  const loadKnownModels = (): void =>
    void loadModels().catch((e: unknown) => {
      console.warn('Could not load the installed models:', e);
    });

  // Track which expensive tabs have been visited (lazy keep-alive)
  const visited = $state({ detections: false, map: false, species: false });

  $effect(() => {
    const tab = appState.activeTab;
    if (tab in visited) {
      visited[tab as keyof typeof visited] = true;
    }
  });

  // Kept-alive pages are hidden, not unmounted, on a tab switch. A modal
  // dialog left open inside one would stay modal while invisible and block
  // the whole window, so close it; its close event resets its own state.
  $effect(() => {
    const _tab = appState.activeTab; // re-run on every tab switch
    for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
      if (!dialog.checkVisibility()) dialog.close();
    }
  });

  async function handleWizardComplete() {
    try {
      const settings = await getSettings();
      appState.theme = settings.theme;
      appState.analysisConfidence = settings.default_confidence;
    } catch {
      // proceed with existing state
    }
    await refreshCatalogStats();
    showWizard = false;
  }

  // True while this window's startAnalysis call is pending. That call owns the
  // running flags until it settles; status events only drive a window that did
  // not start the analysis, for example one reloaded mid-run.
  // A default confidence saved during an analysis reaches the slider once it has ended
  $effect(() => {
    if (appState.isAnalysisRunning || appState.pendingConfidence === null) return;
    appState.analysisConfidence = appState.pendingConfidence;
    appState.pendingConfidence = null;
  });

  // Runs when birda lists its models, and when an analysis ends, so a change made during it applies then.
  const nextSelection = followSelectedModel();
  $effect(() => {
    const models = galleryStore.installedKnown ? galleryStore.installed : null;
    const running = appState.isAnalysisRunning;
    untrack(() => {
      appState.selectedModel = nextSelection(models, appState.selectedModel, running);
    });
  });

  let startPending = false;
  // Set once this window has shown the outcome of its own analysis, so the idle
  // status event for it (which may arrive after the start call settles) is not
  // shown a second time. Cleared when the next analysis starts.
  let shownOwnOutcome = false;

  type Outcome = AnalysisResult & { error?: string | undefined };

  // Stop outcomes can say results were deleted, so they stay up longer than the default toast.
  const STOP_TOAST_MS = 8000;

  /** Shows how an analysis ended and reloads what it changed in the catalog. */
  function showOutcome(outcome: Outcome) {
    analysisState.rangeFilterNote = outcome.rangeFilterNote ?? null;
    if (outcome.status === 'cancelled') {
      // The panel stays, showing what was analysed before the Stop.
      const nothingKept = outcome.runId === null || analysisState.totalDetections === 0;
      analysisState.status = 'stopped';
      analysisState.discarded = outcome.discardedPartial;
      // The file that was being analysed was not finished.
      analysisState.currentFile = null;
      showToast(
        outcome.discardedPartial
          ? m.analysis_stoppedDiscarded()
          : nothingKept
            ? m.analysis_stopped()
            : m.analysis_stoppedKept(),
        { durationMs: STOP_TOAST_MS },
      );
    } else if (outcome.status === 'failed') {
      analysisState.status = 'failed';
      analysisState.currentFile = null;
      // A returned failure is a run in which no file was analysed or imported.
      analysisState.error = outcome.error ?? m.analysis_allFilesFailed();
    } else {
      analysisState.status = 'completed';
      analysisState.hadErrors = outcome.status === 'completed_with_errors';
    }
    catalogChanged();
  }

  function applyAnalysisStatus(status: AnalysisStatus) {
    if (startPending) return;
    if (status.state !== 'idle') shownOwnOutcome = false;
    else if (shownOwnOutcome) return;
    appState.isAnalysisRunning = status.state !== 'idle';
    appState.isAnalysisStopping = status.state === 'stopping';
    if (status.state !== 'idle') {
      // Joining a running analysis: show its source (so Stop is on screen), its
      // settings and its counts so far.
      if (analysisState.status === 'idle' || analysisState.status === 'stopped') {
        appState.sourcePath = status.sourcePath;
        appState.selectedModel = status.settings.model;
        appState.analysisConfidence = status.settings.min_confidence;
        appState.joinedSettings = status.settings;
        joinRunningAnalysis(status.sourcePath, status.progress);
      }
    } else if (status.finished && analysisState.status !== 'idle') {
      showOutcome(status.finished);
    } else if (status.finished) {
      catalogChanged();
    }
  }

  // Start stays unavailable until the analysis has finished: the main process
  // keeps its lock until then.
  async function handleStop() {
    appState.isAnalysisStopping = true;
    try {
      const wasRunning = await cancelAnalysis();
      if (!wasRunning && !startPending) {
        appState.isAnalysisRunning = false;
        appState.isAnalysisStopping = false;
      }
    } catch {
      appState.isAnalysisStopping = false;
      showToast(m.analysis_stopFailed(), { severity: 'error' });
    }
  }

  async function handleStartAnalysis(opts: {
    locationName: string;
    latitude: number;
    longitude: number;
    month?: number | undefined;
    day?: number | undefined;
    timezoneOffsetMin?: number | undefined;
    timezone?: string | undefined;
  }) {
    const sourcePath = appState.sourcePath;
    if (!sourcePath || appState.isAnalysisRunning) return;

    resetAnalysis(sourcePath);
    appState.isAnalysisRunning = true;
    startPending = true;
    shownOwnOutcome = false;
    // Set when the start was refused because another analysis holds the lock,
    // and this window joined that one instead.
    let joined = false;

    try {
      const result = await startAnalysis({
        source_path: sourcePath,
        model: appState.selectedModel,
        min_confidence: appState.analysisConfidence,
        latitude: opts.latitude || undefined,
        longitude: opts.longitude || undefined,
        location_name: opts.locationName || undefined,
        month: opts.month,
        day: opts.day,
        timezone_offset_min: opts.timezoneOffsetMin,
        timezone: opts.timezone,
      });
      showOutcome(result);
      shownOwnOutcome = true;
      if (result.runId !== null && (COMPLETE_RUN_STATUSES as readonly string[]).includes(result.status)) {
        appState.lastRunId = result.runId;
        appState.lastSourceFile = sourcePath;
        // Only a user waiting on the Analysis tab is taken to the results; a Settings
        // page may hold unsaved edits, and a dialog on another page would be closed.
        const navigation = completedRunNavigation(appState.activeTab, appState.selectedRunId);
        if (navigation.select) appState.selectedRunId = result.runId;
        if (navigation.switchTab) appState.activeTab = 'detections';
        else showToast(m.analysis_resultsReady());
      }
    } catch (err) {
      // A window that did not know about a running analysis (its status reply
      // had not arrived yet) is refused by the lock: join that analysis instead.
      const current = await getAnalysisStatus().catch(() => null);
      if (current && current.state !== 'idle') {
        joined = true;
        startPending = false;
        applyAnalysisStatus(current);
      } else {
        showOutcome({ runId: null, status: 'failed', discardedPartial: false, error: (err as Error).message });
        shownOwnOutcome = true;
      }
    } finally {
      startPending = false;
      if (!joined) {
        appState.isAnalysisRunning = false;
        appState.isAnalysisStopping = false;
      }
    }
  }

  onMount(() => {
    // Restore active tab after locale change reload
    const savedTab = sessionStorage.getItem('activeTabBeforeReload');
    if (isTab(savedTab)) {
      console.log('[App] Restoring activeTab from sessionStorage:', savedTab);
      appState.activeTab = savedTab;
      sessionStorage.removeItem('activeTabBeforeReload');
    }

    // Async init (no cleanup needed from these)
    void (async () => {
      try {
        const settings = await getSettings();
        appState.theme = settings.theme;
        appState.analysisConfidence = settings.default_confidence;
        showWizard = !settings.setup_completed;
      } catch {
        // Failed to load settings, show wizard as fallback
        showWizard = true;
      }

      loadKnownModels();
      await refreshCatalogStats();
    })();

    const unsubscribes = [
      onSetupWizard(() => {
        showWizard = true;
      }),
      onShowLicenses(() => {
        showLicenses = true;
      }),
      setupMenuListeners({
        canOpenFile: () => {
          if (!appState.isAnalysisRunning) return true;
          showToast(m.analysis_lockedDuringRun(), { severity: 'warning' });
          return false;
        },
        onOpenFile: (path: string) => {
          // The analysis may have started while the dialog was open.
          if (!appState.isAnalysisRunning) appState.sourcePath = path;
        },
        onFocusSearch: () => {
          // The visible species search that is not behind the annotation editor.
          const inputs = document.querySelectorAll<HTMLInputElement>('input[data-focus-search]');
          [...inputs].find((input) => input.checkVisibility() && !input.closest('[inert]'))?.focus();
        },
      }),
      // One progress listener for the window's lifetime, so a Stop then Start
      // never leaves two listeners counting the same events.
      onAnalysisProgress((envelope) => {
        const event = envelope as BirdaEventEnvelope;
        handleAnalysisEvent(event);
        // The run exists once birda starts; views that list runs can show it.
        if (event.event === 'pipeline_started') appState.runsVersion++;
      }),
      onAnalysisStatusChanged(applyAnalysisStatus),
      followModelInstalls(),
      // However it ended, the install can have changed the list. The main process sends the new one next. When birda
      // gives it none, the next view that needs the list asks.
      onModelInstallFinished(() => {
        galleryStore.installedKnown = false;
      }),
      onModelsChanged((models) => {
        appState.namesVersion++;
        setInstalled(models);
        loadKnownModels();
      }),
      onLog((entry) => {
        const { level, source, message } = entry as { level: LogEntry['level']; source: string; message: string };
        addLog(level, source, message);
      }),
    ];

    // Pick up an analysis that was already running when this window loaded.
    getAnalysisStatus()
      .then(applyAnalysisStatus)
      .catch(() => {
        // Assume idle
      });

    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  });

  $effect(() => {
    document.documentElement.setAttribute('data-theme', isDark() ? 'birda-dark' : 'birda-light');
    document.documentElement.style.colorScheme = isDark() ? 'dark' : 'light';
  });
</script>

{#if showWizard === null}
  <main class="bg-base-100 flex h-screen items-center justify-center select-none">
    <span class="loading loading-spinner loading-lg text-primary" role="status" aria-label={m.common_loading()}></span>
  </main>
{:else if showWizard}
  <main class="bg-base-100 text-base-content h-screen">
    <SetupWizard oncomplete={handleWizardComplete} />
  </main>
{:else}
  <!-- The annotation editor overlays the app; keep the page behind it out of reach. -->
  <main class="bg-base-100 text-base-content flex h-screen" inert={annotationEditor.open}>
    <Sidebar />

    <div class="flex flex-1 flex-col overflow-hidden">
      <!-- Lazy keep-alive: mount on first visit, then toggle via CSS -->
      {#if visited.detections}
        <div class={['flex flex-1 flex-col overflow-hidden', { hidden: appState.activeTab !== 'detections' }]}>
          <DetectionsPage />
        </div>
      {/if}
      {#if visited.map}
        <div class={['flex flex-1 flex-col overflow-hidden', { hidden: appState.activeTab !== 'map' }]}>
          <MapPage />
        </div>
      {/if}
      {#if visited.species}
        <div class={['flex flex-1 flex-col overflow-hidden', { hidden: appState.activeTab !== 'species' }]}>
          <SpeciesPage />
        </div>
      {/if}

      <!-- Conditionally rendered (cheap to recreate) -->
      {#if appState.activeTab === 'analysis'}
        <div class="flex flex-1 flex-col overflow-hidden">
          <AnalysisPage onstart={handleStartAnalysis} onstop={handleStop} />
        </div>
      {:else if appState.activeTab === 'settings'}
        <div class="flex flex-1 flex-col overflow-hidden">
          <SettingsPage />
        </div>
      {/if}

      <ProgressPanel />
      <LogPanel />
      <StatusBar />
    </div>
  </main>
{/if}

<LicenseViewer bind:open={showLicenses} />
<AnnotationEditor />
<ToastOutlet />
