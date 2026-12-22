<script lang="ts">
  import { X } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { formatFileSize } from '$lib/utils/format';
  import type { ModelInstallProgress } from '$shared/types';

  const {
    progress,
    size,
    oncancel,
  }: {
    progress: ModelInstallProgress | null;
    /** Size of the download, shown while birda reports no progress. */
    size: number | undefined;
    oncancel: () => void;
  } = $props();

  const amount = $derived(
    progress?.bytesDone !== undefined && progress.bytesTotal !== undefined
      ? m.gallery_download_progress({
          done: formatFileSize(progress.bytesDone),
          total: formatFileSize(progress.bytesTotal),
        })
      : size === undefined
        ? m.gallery_installing()
        : m.gallery_downloading({ size: formatFileSize(size) }),
  );
</script>

<div class="flex items-center gap-2">
  <div class="min-w-0 flex-1">
    <progress
      class="progress progress-primary block h-1.5 w-full"
      value={progress?.percent}
      max="100"
      aria-label={m.gallery_installing()}
    ></progress>
    <p class="text-base-content/70 mt-1 truncate text-xs tabular-nums">{amount}</p>
  </div>
  <button
    class="btn btn-ghost btn-xs btn-square"
    onclick={oncancel}
    aria-label={m.gallery_download_cancel()}
    title={m.gallery_download_cancel()}
  >
    <X size={14} />
  </button>
</div>
