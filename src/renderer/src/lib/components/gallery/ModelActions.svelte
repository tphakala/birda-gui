<script lang="ts">
  import DownloadProgress from './DownloadProgress.svelte';
  import { CircleCheckBig, Download, RefreshCw, Trash } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { focusIfLost } from '$lib/utils/dialog';
  import { hasUpdate } from '$lib/gallery/logic';
  import { installOf } from '$lib/stores/modelInstall.svelte';
  import type { GalleryActions } from '$lib/gallery/actions';
  import type { InstalledModel, ManifestVariant, ModelManifest } from '$shared/types';

  /** Everything that can be done with one model: install it, or update, use by default and remove it. */
  const {
    manifest,
    variant,
    model,
    actions,
  }: {
    /** Absent for a model birda does not offer. */
    manifest?: ModelManifest | undefined;
    variant?: ManifestVariant | undefined;
    /** The installed model, if it is installed. */
    model?: InstalledModel | undefined;
    actions: GalleryActions;
  } = $props();

  const install = $derived(manifest && installOf(manifest.id, variant?.region));

  // Which buttons there are changes when an install starts or ends and when the
  // default changes. When the focused one goes, the group takes the focus.
  let group = $state<HTMLElement>();
  let hadFocus = false;
  const buttons = $derived([install !== null, model?.id, model?.is_default].join());
  $effect.pre(() => {
    const _buttons = buttons; // re-run when the buttons change
    hadFocus = group?.contains(document.activeElement) ?? false;
  });
  $effect(() => {
    const _buttons = buttons; // re-run when the buttons change
    if (hadFocus) focusIfLost(group);
  });
</script>

<div bind:this={group} role="group" tabindex="-1" class="outline-none">
  {#if install}
    <div class="w-56 max-w-full">
      <DownloadProgress progress={install.progress} size={variant?.size_bytes} oncancel={actions.cancelInstall} />
    </div>
  {:else}
    <div class="flex flex-wrap items-center gap-2">
      {#if manifest && variant && (!model || hasUpdate(model, manifest))}
        <button
          class="btn btn-primary btn-sm gap-1.5"
          disabled={actions.busy}
          onclick={() => {
            actions.install(manifest, variant);
          }}
        >
          {#if model}
            <RefreshCw size={14} />{m.gallery_update()}
          {:else}
            <Download size={14} />{m.gallery_install()}
          {/if}
        </button>
      {/if}
      {#if model}
        {#if model.is_default}
          <span class="text-primary flex items-center gap-1.5 px-1 text-sm font-medium">
            <CircleCheckBig size={15} />{m.gallery_default()}
          </span>
        {:else}
          <button
            class="btn btn-sm"
            disabled={actions.busy}
            onclick={() => {
              actions.setDefault(model);
            }}
          >
            {m.gallery_setDefault()}
          </button>
        {/if}
        <button
          class="btn btn-ghost btn-sm btn-square"
          disabled={actions.busy || model.is_default}
          aria-label={model.is_default ? m.gallery_removeDisabledDefault() : m.gallery_remove()}
          title={model.is_default ? m.gallery_removeDisabledDefault() : m.gallery_remove()}
          onclick={() => {
            actions.remove(model);
          }}
        >
          <Trash size={15} />
        </button>
      {/if}
    </div>
  {/if}
</div>
