<script lang="ts">
  import {
    AudioLines,
    X,
    FileHeadphone,
    FolderOpen,
    Play,
    Square,
    Calendar,
    TriangleAlert,
    Check,
    Minus,
  } from '@lucide/svelte';
  import CoordinateInput from '$lib/components/CoordinateInput.svelte';
  import DatePicker from '$lib/components/DatePicker.svelte';
  import SourceFilesPanel from '$lib/components/SourceFilesPanel.svelte';
  import TimeZoneSelect from '$lib/components/TimeZoneSelect.svelte';
  import { appState, requestTab } from '$lib/stores/app.svelte';
  import { analysisState, dismissAnalysis } from '$lib/stores/analysis.svelte';
  import { browseModels, galleryStore, loadModels, modelName, modelTitle } from '$lib/stores/gallery.svelte';
  import { lockedTitle } from '$lib/utils/runLock';
  import {
    openFileDialog,
    openFolderDialog,
    readCoordinates,
    getLocations,
    scanSource,
    getSettings,
    setSettings,
  } from '$lib/utils/ipc';
  import { baseName, parseLocalDate, parseRecordingStart } from '$lib/utils/format';
  import { parseRecordingName } from '$shared/recording-name';
  import { isValidTimeZone, systemTimeZone } from '$shared/time-zone';
  import type { Location, SourceScanResult } from '$shared/types';
  import { onMount, tick, untrack } from 'svelte';
  import * as m from '$paraglide/messages';

  const {
    onstart,
    onstop,
  }: {
    onstart: (opts: {
      locationName: string;
      latitude: number;
      longitude: number;
      month?: number | undefined;
      day?: number | undefined;
      timezoneOffsetMin?: number | undefined;
      timezone?: string | undefined;
    }) => void;
    onstop: () => void;
  } = $props();

  // --- Analysis configuration state ---
  let latitude = $state(0);
  let longitude = $state(0);
  let autoDetected = $state(false);
  let recordingDate = $state('');
  let locationName = $state('');
  let showNoFilterWarning = $state(false);
  let previousLocations = $state<Location[]>([]);

  // --- Source scan state ---
  let scanResult = $state<SourceScanResult | null>(null);
  let scanning = $state(false);

  // --- Time zone of file name timestamps ---
  let filenameTimezone = $state(systemTimeZone());
  // Files that carry no AudioMoth header time but are named YYYYMMDD_HHMMSS: their clock is the recorder's, so the user says which zone it is in.
  // When the scan failed there is no file list, so the source's own name decides.
  const filenameTimestamped = $derived(
    scanResult
      ? scanResult.files.some(
          (f) => !f.audiomoth?.recordedAt && parseRecordingName(f.name, { allowSuffix: true }) !== null,
        )
      : !scanning &&
          appState.sourcePath !== null &&
          parseRecordingName(appState.sourcePath, { allowSuffix: true }) !== null,
  );

  function rememberTimezone(zone: string) {
    void setSettings({ filename_timezone: zone }).catch((err: unknown) => {
      console.error('Could not save the file name time zone:', err);
    });
  }

  // --- Date picker state ---
  let showDatePicker = $state(false);

  const selectedDateObj = $derived(recordingDate ? parseLocalDate(recordingDate) : null);
  const formattedDate = $derived(
    selectedDateObj
      ? selectedDateObj.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
      : '',
  );

  // --- Derived values for analysis config ---
  // The whole path, parsed the way the main process parses it for birda.
  const fileDate = $derived(appState.sourcePath ? parseRecordingStart(appState.sourcePath) : null);
  const needsDateInput = $derived(!fileDate);
  const hasCoords = $derived(latitude !== 0 || longitude !== 0);
  const hasDate = $derived(!!fileDate || !!recordingDate);
  const missingRangeFilter = $derived(!hasCoords || !hasDate);

  $effect(() => {
    if (!missingRangeFilter) showNoFilterWarning = false;
  });

  // Auto-detect coordinates and scan files when the source path changes. The path
  // is the only trigger; onSourceChanged reads other state that must not re-run it.
  $effect(() => {
    const currentPath = appState.sourcePath;
    untrack(() => {
      onSourceChanged(currentPath);
    });
  });

  function onSourceChanged(currentPath: string | null) {
    if (!currentPath) {
      scanResult = null;
      scanning = false;
      // Clearing the source ends what the panel described
      if (!appState.isAnalysisRunning) dismissAnalysis();
      return;
    }
    // A finished or stopped analysis's per-file statuses belong to its source, not this one.
    // Only a different source dismisses it: the page remounts on every visit to the tab.
    if (!appState.isAnalysisRunning && analysisState.source !== currentPath) dismissAnalysis();
    // Scan source files
    scanning = true;
    scanResult = null;
    const pathAtStart = currentPath;
    void (async () => {
      try {
        const res = await scanSource(pathAtStart);
        if (appState.sourcePath === pathAtStart) {
          scanResult = res;
        }
      } catch {
        if (appState.sourcePath === pathAtStart) {
          scanResult = null;
        }
      } finally {
        if (appState.sourcePath === pathAtStart) {
          scanning = false;
        }
      }
    })();
    // Auto-detect coordinates, except for a running analysis this window
    // joined: the form shows that analysis's own coordinates.
    void (async () => {
      if (appState.isAnalysisRunning) return;
      try {
        const coords = await readCoordinates(pathAtStart);
        if (coords && appState.sourcePath === pathAtStart) {
          latitude = coords.latitude;
          longitude = coords.longitude;
          autoDetected = true;
        }
      } catch {
        // No coordinates file found
      }
    })();
  }

  function selectLocation(loc: Location) {
    latitude = loc.latitude;
    longitude = loc.longitude;
    locationName = loc.name ?? '';
    autoDetected = false;
  }

  // birda has answered that no model is installed. While its answer is missing, Start stays available.
  const noModel = $derived(
    galleryStore.installedKnown && galleryStore.installed.length === 0 && !appState.isAnalysisRunning,
  );
  // Which files carry a name timestamp is only known once the scan finished, and that decides whether the zone is asked for.
  const startBlocked = $derived((scanning && !appState.isAnalysisRunning) || noModel);

  function openModels() {
    browseModels();
    appState.settingsTab = 'models';
    requestTab('settings');
  }

  let startStopButton = $state<HTMLButtonElement | undefined>();
  let startAnywayButton = $state<HTMLButtonElement | undefined>();

  async function handleStartClick() {
    if (missingRangeFilter) {
      showNoFilterWarning = true;
      // The Start button is replaced by the warning; move focus into it.
      await tick();
      startAnywayButton?.focus();
      return;
    }
    doStart();
  }

  async function startAnyway() {
    // A new source may be scanning behind the open warning.
    if (startBlocked) return;
    startClickedAt = performance.now();
    doStart();
    // The warning is replaced by the Start/Stop button again; keep focus on it.
    await tick();
    startStopButton?.focus();
  }

  // A double click on Start would otherwise land on Stop and stop the analysis
  // it just started. A held Enter key is handled by ignoring key repeats.
  const STOP_GRACE_MS = 600;
  let startClickedAt = 0;

  function ignoreKeyRepeat(event: KeyboardEvent) {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  }

  function handleStartStopClick() {
    if (appState.isAnalysisStopping) return;
    if (appState.isAnalysisRunning) {
      if (performance.now() - startClickedAt < STOP_GRACE_MS) return;
      onstop();
      return;
    }
    if (startBlocked) return;
    startClickedAt = performance.now();
    void handleStartClick();
  }

  function doStart() {
    showNoFilterWarning = false;
    let month: number | undefined;
    let day: number | undefined;
    if (recordingDate) {
      const d = parseLocalDate(recordingDate);
      month = d.getMonth() + 1;
      day = d.getDate();
    }
    // Extract timezone offset from AudioMoth metadata of the first scanned file
    const timezoneOffsetMin = scanResult?.files[0]?.audiomoth?.timezoneOffsetMin ?? undefined;
    onstart({
      locationName,
      latitude,
      longitude,
      month,
      day,
      timezoneOffsetMin,
      timezone: filenameTimestamped ? filenameTimezone : undefined,
    });
  }

  // The location and date of a running analysis this window joined (after a
  // reload) replace the form's once; App sets its model and confidence.
  $effect(() => {
    const joined = appState.joinedSettings;
    if (!joined) return;
    latitude = joined.latitude ?? 0;
    longitude = joined.longitude ?? 0;
    locationName = joined.location_name ?? '';
    // Only month and day reach birda; the year is a placeholder, a leap year so February 29 stays valid.
    recordingDate =
      joined.month !== undefined && joined.day !== undefined
        ? `2024-${String(joined.month).padStart(2, '0')}-${String(joined.day).padStart(2, '0')}`
        : '';
    if (joined.timezone) filenameTimezone = joined.timezone;
    appState.joinedSettings = null;
  });

  async function backFromWarning() {
    showNoFilterWarning = false;
    // The warning is replaced by the Start/Stop button again; keep focus on it.
    await tick();
    startStopButton?.focus();
  }

  async function handleOpenFile() {
    const path = await openFileDialog();
    if (path) appState.sourcePath = path;
  }

  async function handleOpenFolder() {
    const path = await openFolderDialog();
    if (path) appState.sourcePath = path;
  }

  onMount(async () => {
    // Does nothing once the models are known.
    loadModels().catch(() => {
      // birda is missing or failed; the next visit tries again
    });
    try {
      const saved = (await getSettings()).filename_timezone;
      if (saved && isValidTimeZone(saved)) filenameTimezone = saved;
    } catch {
      // Keep the system zone
    }
    try {
      previousLocations = await getLocations();
    } catch {
      // No locations yet
    }
  });
</script>

{#if !appState.sourcePath}
  <!-- No source: centered file selection -->
  <div class="flex flex-1 flex-col items-center justify-center gap-6">
    <h1 class="text-2xl font-semibold">{m.analysis_title()}</h1>
    <div class="grid w-full max-w-md grid-cols-2 gap-4 px-6">
      <button
        type="button"
        onclick={handleOpenFile}
        class="card border-base-300 bg-base-100 hover:bg-base-200 border p-5 text-left transition-colors"
      >
        <FileHeadphone size={28} class="text-primary mb-2" />
        <span class="font-medium">{m.analysis_selectFile()}</span>
        <span class="text-base-content/50 mt-1 text-sm">{m.analysis_selectFileDesc()}</span>
      </button>
      <button
        type="button"
        onclick={handleOpenFolder}
        class="card border-base-300 bg-base-100 hover:bg-base-200 border p-5 text-left transition-colors"
      >
        <FolderOpen size={28} class="text-primary mb-2" />
        <span class="font-medium">{m.analysis_selectFolder()}</span>
        <span class="text-base-content/50 mt-1 text-sm">{m.analysis_selectFolderDesc()}</span>
      </button>
    </div>
  </div>
{:else}
  <!-- Source selected: two-column layout -->
  <div class="flex flex-1 overflow-hidden">
    <!-- Left column: Configuration -->
    <div class="border-base-300 flex w-80 shrink-0 flex-col space-y-4 overflow-y-auto border-r p-4 pb-0">
      <h1 class="text-lg font-semibold">{m.analysis_title()}</h1>

      <!-- Compact Open File / Open Folder buttons -->
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          onclick={handleOpenFile}
          disabled={appState.isAnalysisRunning}
          title={lockedTitle()}
          aria-describedby={appState.isAnalysisRunning ? 'analysis-locked' : undefined}
          class="btn btn-outline btn-sm flex-1 gap-1.5"
        >
          <FileHeadphone size={14} />
          {m.analysis_openFile()}
        </button>
        <button
          type="button"
          onclick={handleOpenFolder}
          disabled={appState.isAnalysisRunning}
          title={lockedTitle()}
          aria-describedby={appState.isAnalysisRunning ? 'analysis-locked' : undefined}
          class="btn btn-outline btn-sm flex-1 gap-1.5"
        >
          <FolderOpen size={14} />
          {m.analysis_openFolder()}
        </button>
      </div>

      <!-- Selected source (compact) -->
      <div class="border-base-300 bg-base-200/50 flex items-center gap-2 rounded-lg border px-3 py-2">
        <AudioLines size={16} class="text-primary shrink-0" />
        <span class="min-w-0 flex-1 truncate text-sm">{baseName(appState.sourcePath)}</span>
        <button
          type="button"
          onclick={() => (appState.sourcePath = null)}
          disabled={appState.isAnalysisRunning}
          class="btn btn-ghost btn-xs btn-square"
          title={lockedTitle(m.common_button_clear())}
          aria-label={m.common_button_clear()}
        >
          <X size={14} />
        </button>
      </div>

      <!-- The configuration applies to the next analysis, so it is locked while
           one runs, with the reason shown for everyone, not only on hover. -->
      {#if appState.isAnalysisRunning}
        <p id="analysis-locked" class="text-base-content/60 text-xs">{m.analysis_lockedDuringRun()}</p>
      {/if}
      <fieldset
        disabled={appState.isAnalysisRunning}
        aria-describedby={appState.isAnalysisRunning ? 'analysis-locked' : undefined}
        class="space-y-4"
      >
        <!-- Model -->
        {#if !noModel}
          <label class="block">
            <span class="text-base-content/70 text-xs font-medium">{m.analysis_model()}</span>
            <select bind:value={appState.selectedModel} class="select select-bordered select-sm mt-1 w-full">
              {#each galleryStore.installed as model (model.id)}
                <option value={model.id}>{modelTitle(model)}</option>
              {/each}
              <!-- Before the models are known, and while an analysis runs with one that was removed. -->
              {#if !galleryStore.installed.some((model) => model.id === appState.selectedModel)}
                <option value={appState.selectedModel}>{modelName(appState.selectedModel)}</option>
              {/if}
            </select>
          </label>
        {/if}

        <!-- Confidence -->
        <label class="block">
          <span class="text-base-content/70 text-xs font-medium">{m.filter_minConfidence()}</span>
          <div class="mt-1 flex items-center gap-2">
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              bind:value={appState.analysisConfidence}
              class="range range-primary range-sm flex-1"
            />
            <span class="w-10 text-xs tabular-nums">{(appState.analysisConfidence * 100).toFixed(0)}%</span>
          </div>
        </label>

        <!-- Location & Date section -->
        <div class="border-base-300 space-y-3 rounded-lg border p-3">
          <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <h3 class="text-base-content/50 text-xs font-medium whitespace-nowrap">{m.analysis_locationDate()}</h3>
            <div class="ml-auto flex shrink-0 gap-1">
              <span class="badge badge-xs gap-0.5 {hasCoords ? 'badge-success' : 'badge-ghost text-base-content/30'}">
                {#if hasCoords}<Check size={10} />{:else}<Minus size={10} />{/if}
                {m.analysis_statusCoords()}
              </span>
              <span class="badge badge-xs gap-0.5 {hasDate ? 'badge-success' : 'badge-ghost text-base-content/30'}">
                {#if hasDate}<Check size={10} />{:else}<Minus size={10} />{/if}
                {m.analysis_statusDate()}
              </span>
            </div>
          </div>

          <!-- Previous locations dropdown -->
          {#if previousLocations.length > 0}
            <select
              class="select select-bordered select-sm w-full"
              onchange={(e) => {
                const idx = Number((e.target as HTMLSelectElement).value);
                if (idx >= 0) selectLocation(previousLocations[idx]);
              }}
            >
              <option value="-1">{m.analysis_previousLocation()}</option>
              {#each previousLocations as loc, i (loc.id)}
                <option value={i}>
                  {loc.name
                    ? `${loc.name} (${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)})`
                    : `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`}
                </option>
              {/each}
            </select>
          {/if}

          <CoordinateInput bind:latitude bind:longitude {autoDetected} />

          <!-- Recording date -->
          {#if needsDateInput}
            <button
              type="button"
              onclick={() => (showDatePicker = true)}
              class="btn btn-outline btn-sm w-full justify-start gap-2 font-normal {recordingDate
                ? ''
                : 'text-base-content/40'}"
            >
              <Calendar size={14} />
              {formattedDate || m.analysis_recordingDatePlaceholder()}
            </button>
          {:else if fileDate}
            <div class="flex items-center gap-2 text-xs">
              <Calendar size={14} class="text-base-content/50" />
              <span class="text-base-content/70">{m.analysis_recordingDate()}</span>
              <span class="badge badge-success badge-xs">
                {fileDate.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}
              </span>
            </div>
          {/if}

          <!-- Location name -->
          <input
            type="text"
            bind:value={locationName}
            placeholder={m.analysis_locationNamePlaceholder()}
            class="input input-bordered input-sm w-full"
          />
        </div>

        <!-- Time zone of the clock in the file names -->
        {#if filenameTimestamped}
          <div class="space-y-1">
            <label for="filename-timezone" class="text-base-content/70 text-xs font-medium">
              {m.analysis_filenameTimezone()}
            </label>
            <TimeZoneSelect
              id="filename-timezone"
              bind:value={filenameTimezone}
              onchange={rememberTimezone}
              class="w-full"
            />
            <p class="text-base-content/60 text-xs">{m.analysis_filenameTimezoneHint()}</p>
          </div>
        {/if}
      </fieldset>

      <!-- Stays at the bottom of the scroll area so Start is reachable when the settings are taller than the window. -->
      <div class="bg-base-100 border-base-content/20 sticky bottom-0 -mx-4 mt-auto space-y-4 border-t px-4 pt-3 pb-4">
        {#if noModel}
          <div id="no-model" class="alert alert-warning py-2 text-xs">
            <TriangleAlert size={14} />
            <div>
              <p class="font-medium">{m.gallery_installed_empty_title()}</p>
              <p class="mt-0.5">{m.gallery_installed_empty_body()}</p>
              <button type="button" onclick={openModels} class="btn btn-sm mt-2">
                {m.gallery_installed_empty_cta()}
              </button>
            </div>
          </div>
        {/if}
        <!-- Range filter warning -->
        {#if showNoFilterWarning}
          <div role="alert" class="alert alert-warning py-2 text-xs">
            <TriangleAlert size={14} />
            <div>
              <p class="font-medium">{m.analysis_noRangeFiltering()}</p>
              <p class="mt-0.5">
                {!hasCoords && !hasDate
                  ? m.analysis_noRangeWarningBoth()
                  : !hasCoords
                    ? m.analysis_noRangeWarningNoCoords()
                    : m.analysis_noRangeWarningNoDate()}
              </p>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              onclick={() => void backFromWarning()}
              onkeydown={ignoreKeyRepeat}
              class="btn btn-sm flex-1"
            >
              {m.common_button_back()}
            </button>
            <button
              type="button"
              bind:this={startAnywayButton}
              onclick={() => void startAnyway()}
              onkeydown={ignoreKeyRepeat}
              aria-disabled={startBlocked}
              class="btn btn-warning btn-sm flex-1 {startBlocked ? 'btn-disabled' : ''}"
            >
              {#if scanning}
                <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
                {m.sourceFiles_scanning()}
              {:else}
                {m.analysis_startAnyway()}
              {/if}
            </button>
          </div>
        {:else}
          <!-- One Start / Stop button, so focus stays on it as the analysis starts, stops and ends. -->
          <button
            type="button"
            bind:this={startStopButton}
            onclick={handleStartStopClick}
            onkeydown={ignoreKeyRepeat}
            aria-disabled={appState.isAnalysisStopping || startBlocked}
            aria-describedby={noModel ? 'no-model' : undefined}
            class="btn w-full gap-2 {appState.isAnalysisRunning
              ? 'btn-error'
              : 'btn-primary transition-all duration-200 hover:brightness-110'} {appState.isAnalysisStopping ||
            startBlocked
              ? 'btn-disabled'
              : ''}"
          >
            {#if appState.isAnalysisStopping}
              <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
              {m.analysis_stopping()}
            {:else if scanning && !appState.isAnalysisRunning}
              <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
              {m.sourceFiles_scanning()}
            {:else if appState.isAnalysisRunning}
              <Square size={18} />
              {m.analysis_stopAnalysis()}
            {:else}
              <Play size={18} />
              {m.analysis_startAnalysis()}
            {/if}
          </button>
        {/if}
      </div>
    </div>

    <!-- Right column: Source files panel -->
    <div class="bg-base-100 flex flex-1 flex-col overflow-hidden">
      <SourceFilesPanel {scanResult} {scanning} analysisRunning={appState.isAnalysisRunning} />
    </div>
  </div>
{/if}

{#if showDatePicker}
  <DatePicker
    value={recordingDate}
    onchange={(date: string) => {
      recordingDate = date;
      showDatePicker = false;
    }}
    onclose={() => (showDatePicker = false)}
  />
{/if}
