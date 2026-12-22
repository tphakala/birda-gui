<script lang="ts">
  import {
    FileHeadphone,
    FolderOpen,
    Check,
    X,
    Loader,
    Clock,
    HardDrive,
    WavesHorizontal,
    CircleDot,
    Cpu,
    Battery,
    Thermometer,
    Calendar,
    Play,
  } from '@lucide/svelte';
  import { analysisState } from '$lib/stores/analysis.svelte';
  import { formatDuration, formatFileSize, parseRecordingStart } from '$lib/utils/format';
  import type { SourceScanResult } from '$shared/types';
  import type { FileStatus } from '$shared/analysis-progress';
  import * as m from '$paraglide/messages';
  import { lockedTitle } from '$lib/utils/runLock';
  import { openAnnotationEditor } from '$lib/stores/annotation.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { resolveAnnotationFile } from '$lib/utils/ipc';
  import { appState } from '$lib/stores/app.svelte';

  const {
    scanResult,
    scanning,
    analysisRunning,
  }: {
    scanResult: SourceScanResult | null;
    scanning: boolean;
    analysisRunning: boolean;
  } = $props();

  // Reads one entry per row, so a progress event does not copy every file's status.
  function getStatus(filePath: string): FileStatus | null {
    if (!analysisRunning && analysisState.status === 'idle') return null;
    if (analysisState.currentFile?.path === filePath) return 'processing';
    return analysisState.fileStatuses.get(filePath) ?? 'pending';
  }

  function getPercent(filePath: string): number {
    if (analysisState.currentFile?.path === filePath) {
      return analysisState.currentFile.percent;
    }
    return 0;
  }

  // Set while a file is being resolved, so a double click cannot open two editors at once.
  let annotating = $state(false);

  async function annotate(filePath: string): Promise<void> {
    if (annotating) return;
    annotating = true;
    // The files listed are the source of the last analysis when the paths match, so its run is the one to look in;
    // the run selected on Detections may belong to another source.
    const runId =
      appState.lastSourceFile !== null && appState.lastSourceFile === appState.sourcePath
        ? (appState.lastRunId ?? appState.selectedRunId)
        : (appState.selectedRunId ?? appState.lastRunId ?? null);
    try {
      const id = await resolveAnnotationFile(filePath, runId);
      if (id !== null) {
        openAnnotationEditor(id, filePath);
      } else {
        // No analyzed audio_file row exists for this path yet; annotation needs an analysis run first.
        showToast(m.sourceFiles_annotateNotAnalyzed(), { severity: 'warning' });
      }
    } catch (err) {
      console.error('Failed to resolve audio file for annotation:', err);
      showToast(m.sourceFiles_annotateNotAnalyzed(), { severity: 'warning' });
    } finally {
      annotating = false;
    }
  }
</script>

{#if scanning}
  <div class="flex flex-1 items-center justify-center">
    <Loader size={24} class="text-primary motion-safe:animate-spin" />
    <span class="text-base-content/50 ml-2 text-sm">{m.sourceFiles_scanning()}</span>
  </div>
{:else if scanResult?.files.length === 1}
  <!-- Single file info card -->
  {const file = $derived(scanResult.files[0])}
  {const parsedNameStart = $derived(parseRecordingStart(file.name))}
  {const recordedAtDate = $derived(file.audiomoth?.recordedAt ? new Date(file.audiomoth.recordedAt) : null)}
  {const validRecorded = $derived(recordedAtDate && !Number.isNaN(recordedAtDate.getTime()) ? recordedAtDate : null)}
  {const recStart = $derived(validRecorded ?? parsedNameStart)}
  {const isUtc = $derived(file.audiomoth?.timezoneOffsetMin === 0)}
  {const tzOpt = $derived(isUtc ? { timeZone: 'UTC' as const } : undefined)}
  <div class="flex flex-1 flex-col p-6">
    <h3 class="text-base-content/70 mb-4 text-sm font-medium">{m.sourceFiles_sourceFile()}</h3>
    <div class="card border-base-300 bg-base-100 border p-5">
      <div class="flex items-center gap-3">
        <FileHeadphone size={24} class="text-primary shrink-0" />
        <div class="min-w-0">
          <p class="truncate font-medium">{file.name}</p>
          <span class="badge badge-sm mt-1">{file.format.toUpperCase()}</span>
        </div>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div class="flex items-center gap-2">
          <Clock size={14} class="text-base-content/40" />
          <span class="text-base-content/60">{m.sourceFiles_duration()}</span>
          <span class="ml-auto font-medium tabular-nums">{formatDuration(file.durationSec)}</span>
        </div>
        <div class="flex items-center gap-2">
          <HardDrive size={14} class="text-base-content/40" />
          <span class="text-base-content/60">{m.sourceFiles_size()}</span>
          <span class="ml-auto font-medium">{formatFileSize(file.size)}</span>
        </div>
        {#if file.sampleRate}
          <div class="flex items-center gap-2">
            <WavesHorizontal size={14} class="text-base-content/40" />
            <span class="text-base-content/60">{m.sourceFiles_sampleRate()}</span>
            <span class="ml-auto font-medium">{(file.sampleRate / 1000).toFixed(1)} kHz</span>
          </div>
        {/if}
        {#if file.channels}
          <div class="flex items-center gap-2">
            <CircleDot size={14} class="text-base-content/40" />
            <span class="text-base-content/60">{m.sourceFiles_channels()}</span>
            <span class="ml-auto font-medium">
              {file.channels === 1
                ? m.sourceFiles_mono()
                : file.channels === 2
                  ? m.sourceFiles_stereo()
                  : file.channels}
            </span>
          </div>
        {/if}
        <div class="flex items-center gap-2">
          <Calendar size={14} class="text-base-content/40" />
          <span class="text-base-content/60">{m.sourceFiles_recordingDate()}</span>
          <span class="ml-auto font-medium">
            {recStart
              ? recStart.toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                  ...tzOpt,
                })
              : m.sourceFiles_recordingDateUnknown()}
          </span>
        </div>
        {#if recStart}
          <div class="flex items-center gap-2">
            <Play size={14} class="text-base-content/40" />
            <span class="text-base-content/60">{m.sourceFiles_recordingStartTime()}</span>
            <span class="ml-auto font-medium tabular-nums">
              {recStart.toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
                timeZoneName: 'short',
                ...tzOpt,
              })}
            </span>
          </div>
        {/if}
      </div>
      {#if file.audiomoth}
        <div class="border-base-300 mt-4 border-t pt-3">
          <div class="text-base-content/50 mb-2 flex items-center gap-2 text-xs font-medium">
            <Cpu size={12} />
            AudioMoth {file.audiomoth.deviceId}
          </div>
          <div class="grid grid-cols-2 gap-3 text-sm">
            {#if file.audiomoth.batteryV !== null}
              <div class="flex items-center gap-2">
                <Battery size={14} class="text-base-content/40" />
                <span class="text-base-content/60">{m.sourceFiles_battery()}</span>
                <span class="ml-auto font-medium">{file.audiomoth.batteryV}V</span>
              </div>
            {/if}
            {#if file.audiomoth.temperatureC !== null}
              <div class="flex items-center gap-2">
                <Thermometer size={14} class="text-base-content/40" />
                <span class="text-base-content/60">{m.sourceFiles_temperature()}</span>
                <span class="ml-auto font-medium">{file.audiomoth.temperatureC}°C</span>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </div>
{:else if scanResult && scanResult.files.length > 1}
  <!-- Folder file list -->
  <div class="flex flex-1 flex-col overflow-hidden">
    <div class="border-base-300 bg-base-200/50 flex items-center gap-3 border-b px-4 py-2.5">
      <FolderOpen size={16} class="text-primary" />
      <span class="text-sm font-medium">{m.sourceFiles_fileCount({ count: String(scanResult.files.length) })}</span>
      <span class="text-base-content/40 text-xs">|</span>
      <span class="text-base-content/50 text-xs">{formatDuration(scanResult.totalDuration)}</span>
      <span class="text-base-content/40 text-xs">|</span>
      <span class="text-base-content/50 text-xs">{formatFileSize(scanResult.totalSize)}</span>
    </div>
    <div class="flex-1 overflow-y-auto pr-4">
      <table class="table-xs table w-full">
        <thead class="bg-base-100 sticky top-0">
          <tr class="text-base-content/50 text-xs">
            <th class="w-8 text-center">#</th>
            <th>{m.sourceFiles_columnName()}</th>
            <th class="w-20 text-right">{m.sourceFiles_duration()}</th>
            <th class="w-16 text-center">{m.sourceFiles_columnFormat()}</th>
            <th class="w-20 text-right">{m.sourceFiles_size()}</th>
            {#if analysisRunning || analysisState.status !== 'idle'}
              <th class="w-20 text-center">{m.sourceFiles_columnStatus()}</th>
            {/if}
            <th class="w-20"><span class="sr-only">{m.annotation_annotate()}</span></th>
          </tr>
        </thead>
        <tbody>
          {#each scanResult.files as file, i (file.path)}
            {const status = $derived(getStatus(file.path))}
            <tr
              class="hover:bg-base-200/50 {status === 'processing' ? 'bg-primary/5' : ''} {status === 'failed'
                ? 'bg-error/5'
                : ''}"
            >
              <td class="text-base-content/30 text-center">{i + 1}</td>
              <td class="max-w-0 truncate">{file.name}</td>
              <td class="text-base-content/60 text-right tabular-nums">{formatDuration(file.durationSec)}</td>
              <td class="text-center"><span class="badge badge-ghost badge-xs">{file.format}</span></td>
              <td class="text-base-content/50 text-right">{formatFileSize(file.size)}</td>
              {#if analysisRunning || analysisState.status !== 'idle'}
                <td class="text-center">
                  {#if status === 'processing'}
                    <div class="flex items-center justify-center gap-1">
                      <Loader size={12} class="text-primary motion-safe:animate-spin" />
                      <span class="text-primary text-xs tabular-nums">{getPercent(file.path).toFixed(0)}%</span>
                    </div>
                  {:else if status === 'completed'}
                    <Check size={14} class="text-success mx-auto" aria-hidden="true" />
                    <span class="sr-only">{m.sourceFiles_statusDone()}</span>
                  {:else if status === 'failed'}
                    <X size={14} class="text-error mx-auto" aria-hidden="true" />
                    <span class="sr-only">{m.sourceFiles_statusFailed()}</span>
                  {:else if status === 'skipped'}
                    <span class="text-warning text-xs">{m.sourceFiles_statusSkip()}</span>
                  {:else if status === 'pending'}
                    <span class="text-base-content/50 text-xs" aria-hidden="true">...</span>
                    <span class="sr-only">{m.sourceFiles_statusPending()}</span>
                  {/if}
                </td>
              {/if}
              <td class="text-center">
                <!-- Unavailable during a run: a stopped re-analysis can discard the run an annotation would be saved on. -->
                <button
                  type="button"
                  class="btn btn-outline btn-primary btn-xs"
                  disabled={analysisRunning || annotating}
                  onclick={() => {
                    void annotate(file.path);
                  }}
                  title={lockedTitle(m.annotation_annotateFile())}
                >
                  {m.annotation_annotate()}
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{:else if scanResult?.files.length === 0}
  <div class="text-base-content/40 flex flex-1 flex-col items-center justify-center gap-2">
    <FolderOpen size={32} />
    <p class="text-sm">{m.sourceFiles_noAudioFiles()}</p>
    <p class="text-xs">{m.sourceFiles_supportedFormats()}</p>
  </div>
{/if}
