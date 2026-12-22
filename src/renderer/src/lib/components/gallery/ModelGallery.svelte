<script lang="ts">
  import { onMount } from 'svelte';
  import DownloadProgress from './DownloadProgress.svelte';
  import FamilyPicker from './FamilyPicker.svelte';
  import InstalledView from './InstalledView.svelte';
  import RegionExplorer from './RegionExplorer.svelte';
  import RemoveModelModal from './RemoveModelModal.svelte';
  import SingleModel from './SingleModel.svelte';
  import TermsDialog from './TermsDialog.svelte';
  import ClassicCatalog from '../ClassicCatalog.svelte';
  import { RefreshCw, X } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { keepFocus } from '$lib/utils/dialog';
  import { removeModel, setDefaultModel } from '$lib/utils/ipc';
  import { familyOf, hasUpdate, regionalVariants, variantFor } from '$lib/gallery/logic';
  import { coverageColorMatrix, mapColors } from '$lib/gallery/mapStyle';
  import { termsPending } from '$lib/gallery/terms';
  import type { GalleryActions } from '$lib/gallery/actions';
  import { isDark } from '$lib/stores/app.svelte';
  import {
    acceptTerms,
    galleryStore,
    installInTurn,
    loadGallery,
    loadManifest,
    loadPlaces,
    modelTitle,
    refreshInstalled,
    stopInstalls,
    titleOf,
  } from '$lib/stores/gallery.svelte';
  import { modelInstall, reportInstallOutcomes } from '$lib/stores/modelInstall.svelte';
  import { failureText, isUnknownCommand } from '$shared/birda-error';
  import type { InstalledModel, ManifestVariant, ModelManifest } from '$shared/types';

  let error = $state<string | null>(null);
  let announcement = $state('');
  let changing = $state(false);
  let terms = $state.raw<{ manifest: ModelManifest; answer: (accepted: boolean) => void } | null>(null);
  let removing = $state.raw<InstalledModel | null>(null);
  // Why the removal failed, shown inside the dialog that stays open.
  let removeError = $state<string | null>(null);

  const family = $derived(galleryStore.available.find((model) => model.id === galleryStore.family));
  const manifest = $derived(galleryStore.manifests[galleryStore.family]);
  const manifestError = $derived(galleryStore.manifestErrors[galleryStore.family]);
  // A birda too old to have manifests can still install its models one by one.
  const legacy = $derived(manifestError !== undefined && isUnknownCommand(manifestError));
  const colors = $derived(mapColors(isDark()));

  const updates = $derived(
    galleryStore.installed.flatMap((model) => {
      const source = galleryStore.manifests[familyOf(model)];
      const variant = variantFor(model, source);
      return source && variant && hasUpdate(model, source) ? [{ manifest: source, variant }] : [];
    }),
  );

  const actions: GalleryActions = {
    get busy() {
      return changing || galleryStore.installing || modelInstall.current !== null;
    },
    install: (source, variant) => void installModels([{ manifest: source, variant }]),
    cancelInstall: stopInstalls,
    setDefault: (model) => void makeDefault(model),
    remove: (model) => {
      removeError = null;
      removing = model;
    },
  };

  async function askTerms(source: ModelManifest): Promise<boolean> {
    const accepted = await new Promise<boolean>((answer) => {
      terms = { manifest: source, answer };
    });
    terms = null;
    if (accepted) acceptTerms(source);
    return accepted;
  }

  /**
   * Installs models one after another. All terms still to be accepted are asked for first, once per
   * family, since nobody may be here to answer later; the models of a family that is declined are left out.
   */
  async function installModels(items: { manifest: ModelManifest; variant: ManifestVariant }[]): Promise<void> {
    error = null;
    const accepted: ModelManifest[] = [];
    for (const source of new Set(items.map((item) => item.manifest))) {
      if (!termsPending(source, galleryStore.acceptedTerms) || (await askTerms(source))) accepted.push(source);
    }
    await installInTurn(items.filter((item) => accepted.includes(item.manifest)));
  }

  // Report each install that ends once, wherever it was started: this window's
  // own installs and one followed after a reload or remount.
  reportInstallOutcomes((finished) => {
    const model = titleOf(finished.request.id, finished.request.region);
    if (finished.outcome === 'installed') {
      announcement = m.gallery_installedToast({ model });
    } else if (finished.outcome === 'cancelled') {
      announcement = m.gallery_download_cancelled();
    } else if (finished.errorCode === 'agreement_required') {
      // The documents changed after the manifest was read; with the new manifest the next try asks again.
      error = m.gallery_terms_changed({ model });
      void loadManifest(finished.request.id);
    } else {
      error = m.gallery_download_failed({ model, error: finished.error ?? '' });
    }
    // However it ended: a Stop can come after birda has added the model.
    refreshInstalled().catch((e: unknown) => {
      error ??= failureText(e);
    });
  });

  async function load(): Promise<void> {
    try {
      await loadGallery();
    } catch (e) {
      console.error('Failed to load the models:', e);
      // Loading on mount leaves a message alone: it can be about an install that ended while the gallery was closed.
      error ??= m.gallery_error_loadFailed();
    }
  }

  onMount(() => {
    void load();
    void loadPlaces();
  });

  function reload(): void {
    error = null;
    void load();
    void loadPlaces();
    // A copy, so birda is asked about the place again too.
    if (galleryStore.place) galleryStore.place = { ...galleryStore.place };
  }

  // The main process sends the new list to every view after each of these changes, if birda gives it one. Asking here
  // too shows the user why when birda does not.
  async function makeDefault(model: InstalledModel): Promise<void> {
    changing = true;
    error = null;
    try {
      await setDefaultModel(model.id);
      await refreshInstalled();
    } catch (e) {
      error = failureText(e);
    } finally {
      changing = false;
    }
  }

  async function confirmRemove(): Promise<void> {
    if (!removing) return;
    const model = removing;
    changing = true;
    removeError = null;
    try {
      await removeModel(model.id);
      removing = null;
      await refreshInstalled();
    } catch (e) {
      const message = failureText(e);
      // The page behind the dialog is inert, so a failed removal shows in the dialog.
      if (removing) removeError = m.settings_models_failedRemove({ modelId: modelTitle(model), error: message });
      else error = message;
    } finally {
      changing = false;
    }
  }

  // birda drops a model from its configuration before it deletes the files. When only that failed, there is nothing
  // left to remove, so the message moves from the dialog to the page. The list and the error come in any order.
  $effect(() => {
    if (!removing || removeError === null || !galleryStore.installedKnown) return;
    if (galleryStore.installed.some((model) => model.id === removing?.id)) return;
    error = removeError;
    removing = null;
  });
</script>

<!-- For when birda has not said anything to show, yet or at all. -->
{#snippet nothing()}
  <div class="grid flex-1 place-items-center py-12">
    {#if galleryStore.loading}
      <span class="loading loading-spinner" role="status" aria-label={m.common_loading()}></span>
    {/if}
    <!-- Hidden rather than removed while loading, so it has the focus again if that fails. -->
    <button class={galleryStore.loading ? 'hidden' : 'btn btn-sm'} disabled={galleryStore.loading} onclick={reload}>
      {m.gallery_error_retry()}
    </button>
  </div>
{/snippet}

<div
  class="flex min-h-0 flex-1 flex-col gap-3 outline-none"
  style:--map-covered={colors.covered}
  style:--map-partly={colors.zone}
  tabindex="-1"
  {@attach keepFocus}
>
  <!-- The filter every CoverageMap on the page refers to. -->
  <svg class="absolute size-0" aria-hidden="true">
    <filter id="coverage-colors" color-interpolation-filters="sRGB">
      <feColorMatrix type="matrix" values={coverageColorMatrix(colors)} />
    </filter>
  </svg>

  <div class="flex min-h-10 items-center gap-3 outline-none" tabindex="-1">
    <div class="tabs tabs-box tabs-sm" role="radiogroup" aria-label={m.gallery_view_label()}>
      <label class="tab gap-1.5">
        <input type="radio" name="gallery-view" value="installed" bind:group={galleryStore.tab} />
        {m.gallery_tab_installed()}
        {#if galleryStore.installed.length > 0}
          <span class="text-base-content/65 tabular-nums">{galleryStore.installed.length}</span>
        {/if}
      </label>
      <label class="tab">
        <input type="radio" name="gallery-view" value="browse" bind:group={galleryStore.tab} />
        {m.gallery_tab_browse()}
      </label>
    </div>

    <!-- The install in flight, on both tabs, so it can be followed and cancelled from anywhere in the gallery. -->
    <div class="flex min-w-0 flex-1 items-center gap-3">
      {#if modelInstall.current !== null || galleryStore.installing}
        {const request = $derived(modelInstall.current?.request)}
        <span class="truncate text-sm font-medium">{request && titleOf(request.id, request.region)}</span>
        <div class="w-52 shrink-0">
          <DownloadProgress
            progress={modelInstall.current?.progress ?? null}
            size={request && variantFor(request, galleryStore.manifests[request.id])?.size_bytes}
            oncancel={actions.cancelInstall}
          />
        </div>
      {/if}
    </div>

    {#if updates.length > 0}
      <button class="btn btn-primary btn-sm" onclick={() => installModels(updates)} disabled={actions.busy}>
        {m.gallery_updateAll()} ({updates.length})
      </button>
    {/if}
    <button class="btn btn-ghost btn-sm gap-1.5" onclick={reload} disabled={galleryStore.loading}>
      <RefreshCw size={14} class={galleryStore.loading ? 'motion-safe:animate-spin' : ''} />{m.gallery_refresh()}
    </button>
  </div>

  {#if error}
    <div role="alert" class="alert alert-error py-2">
      <span class="flex-1">{error}</span>
      <button
        class="btn btn-ghost btn-sm btn-square"
        aria-label={m.common_button_close()}
        onclick={() => (error = null)}
      >
        <X size={16} />
      </button>
    </div>
  {/if}
  <div class="sr-only" aria-live="polite">{announcement}</div>

  {#if galleryStore.available.length === 0 && galleryStore.installed.length === 0}
    {@render nothing()}
  {:else if galleryStore.tab === 'installed'}
    <InstalledView {actions} />
  {:else if legacy}
    <div role="alert" class="alert alert-info">
      <span>{m.gallery_legacy_notice()}</span>
    </div>
    <ClassicCatalog
      installed={galleryStore.installed}
      available={galleryStore.available}
      onstart={() => {
        error = null;
      }}
      onfail={(message: string) => {
        error = message;
      }}
    />
  {:else if family}
    <FamilyPicker />
    {#if manifestError !== undefined}
      <div role="alert" class="alert alert-warning">
        <span class="flex-1">{m.gallery_family_failed({ model: family.name, error: manifestError })}</span>
        <button class="btn btn-sm" onclick={reload}>{m.gallery_error_retry()}</button>
      </div>
    {:else if !manifest}
      {@render nothing()}
    {:else if regionalVariants(manifest).length > 0}
      <RegionExplorer {manifest} {actions} />
    {:else}
      <SingleModel {family} {manifest} {actions} />
    {/if}
  {:else}
    {@render nothing()}
  {/if}

  <!-- A new dialog for each family, with its box unticked. -->
  {#key terms}
    {#if terms}
      {const { manifest: source, answer } = $derived(terms)}
      <TermsDialog
        terms={source}
        vendor={galleryStore.available.find((model) => model.id === source.id)?.vendor}
        onaccept={() => {
          answer(true);
        }}
        oncancel={() => {
          answer(false);
        }}
      />
    {/if}
  {/key}

  {#if removing}
    <RemoveModelModal
      modelName={modelTitle(removing)}
      busy={changing}
      error={removeError}
      onConfirm={confirmRemove}
      onCancel={() => (removing = null)}
    />
  {/if}
</div>
