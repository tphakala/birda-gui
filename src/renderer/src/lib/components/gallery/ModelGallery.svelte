<script lang="ts">
  import { onMount } from 'svelte';
  import CoverageColors from './CoverageColors.svelte';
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
  import { removeModel, setDefaultModel } from '$lib/utils/ipc';
  import { familyOf, hasUpdate, regionalVariants, variantForModel } from '$lib/gallery/logic';
  import { mapColors } from '$lib/gallery/mapStyle';
  import { termsPending } from '$lib/gallery/terms';
  import type { GalleryActions } from '$lib/gallery/actions';
  import { appState } from '$lib/stores/app.svelte';
  import {
    acceptTerms,
    galleryStore,
    loadGallery,
    loadPlaces,
    manifestOf,
    modelTitle,
    refreshInstalled,
    refreshManifest,
    titleOf,
  } from '$lib/stores/gallery.svelte';
  import {
    cancelModelInstall,
    modelInstall,
    reportInstallOutcomes,
    startModelInstall,
  } from '$lib/stores/modelInstall.svelte';
  import { documentKey, requiredDocuments } from '$shared/model-terms';
  import type { InstalledModel, ManifestVariant, ModelInstallRequest, ModelManifest } from '$shared/types';

  let error = $state<string | null>(null);
  let announcement = $state('');
  let changing = $state(false);
  let terms = $state.raw<{ manifest: ModelManifest; answer: (accepted: boolean) => void } | null>(null);
  let removing = $state.raw<InstalledModel | null>(null);
  // Why the removal failed, shown inside the dialog that stays open.
  let removeError = $state<string | null>(null);

  const family = $derived(galleryStore.available.find((model) => model.id === galleryStore.family));
  const manifest = $derived(manifestOf(galleryStore.family));
  const manifestError = $derived(Object.entries(galleryStore.manifestErrors).find(([id]) => id === family?.id)?.[1]);
  // A birda without manifests can still install its models one by one.
  const legacy = $derived(galleryStore.available.length > 0 && Object.keys(galleryStore.manifests).length === 0);
  const colors = $derived(mapColors(appState.isDark));

  const updates = $derived(
    galleryStore.installed.flatMap((model) => {
      const source = manifestOf(familyOf(model));
      const variant = variantForModel(model, source);
      return source && variant && hasUpdate(model, source) ? [{ manifest: source, variant }] : [];
    }),
  );

  const actions: GalleryActions = {
    get busy() {
      return changing || modelInstall.current !== null;
    },
    install: (source, variant) => void installModels([{ manifest: source, variant }]),
    cancelInstall: () => void cancelModelInstall(),
    setDefault: (model) => void makeDefault(model),
    remove: (model) => {
      removeError = null;
      removing = model;
    },
  };

  const requestedVariant = ({ id, region }: ModelInstallRequest): ManifestVariant | undefined =>
    manifestOf(id)?.variants.find((v) => v.region === region);

  function askTerms(source: ModelManifest): Promise<boolean> {
    return new Promise((resolve) => {
      terms = {
        manifest: source,
        answer: (accepted) => {
          terms = null;
          resolve(accepted);
        },
      };
    });
  }

  /** Installs one after another, asking for terms first where needed. Stops at the first that is declined, cancelled or fails. */
  async function installModels(items: { manifest: ModelManifest; variant: ManifestVariant }[]): Promise<void> {
    error = null;
    for (const { manifest: source, variant } of items) {
      if (termsPending(source, galleryStore.acceptedTerms)) {
        if (!(await askTerms(source))) return;
        acceptTerms(source);
      }
      const agreedDocuments = requiredDocuments(source.documents).map(documentKey);
      if (!(await startModelInstall({ id: source.id, region: variant.region, agreedDocuments }))) return;
    }
  }

  // Report each install that ends once, wherever it was started: this window's
  // own installs and one followed after a reload or remount.
  reportInstallOutcomes((finished) => {
    const model = titleOf(finished.request.id, finished.request.region);
    if (finished.outcome === 'installed') {
      announcement = m.gallery_installedToast({ model });
      refreshInstalled().catch((e: unknown) => {
        error = e instanceof Error ? e.message : String(e);
      });
    } else if (finished.outcome === 'cancelled') {
      announcement = m.gallery_download_cancelled();
    } else if (finished.errorCode === 'agreement_required') {
      // The documents changed after the manifest was read; with the new manifest the next try asks again.
      error = m.gallery_terms_changed({ model });
      refreshManifest(finished.request.id).catch(() => undefined);
    } else {
      error = m.gallery_download_failed({ model, error: finished.error ?? '' });
    }
  });

  async function load(): Promise<void> {
    error = null;
    try {
      await loadGallery();
    } catch (e) {
      console.error('Failed to load the models:', e);
      error = m.gallery_error_loadFailed();
    }
  }

  onMount(() => {
    void load();
    void loadPlaces();
  });

  async function makeDefault(model: InstalledModel): Promise<void> {
    changing = true;
    error = null;
    try {
      await setDefaultModel(model.id);
      await refreshInstalled();
    } catch (e) {
      error = (e as Error).message;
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
      const message = (e as Error).message;
      // The page behind the dialog is inert, so a failed removal shows in the dialog.
      if (removing) removeError = m.settings_models_failedRemove({ modelId: modelTitle(model), error: message });
      else error = message;
    } finally {
      changing = false;
    }
  }
</script>

<div class="flex min-h-0 flex-1 flex-col gap-3" style:--map-covered={colors.covered} style:--map-partly={colors.zone}>
  <CoverageColors />

  <div class="flex min-h-10 items-center gap-3">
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
      {#if modelInstall.current}
        <span class="truncate text-sm font-medium">
          {titleOf(modelInstall.current.request.id, modelInstall.current.request.region)}
        </span>
        <div class="w-52 shrink-0">
          <DownloadProgress
            progress={modelInstall.current.progress}
            size={requestedVariant(modelInstall.current.request)?.size_bytes}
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
    <button class="btn btn-ghost btn-sm gap-1.5" onclick={load} disabled={galleryStore.loading}>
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

  {#if galleryStore.available.length === 0 && galleryStore.loading}
    <div class="grid flex-1 place-items-center py-12">
      <span class="loading loading-spinner" role="status" aria-label={m.common_loading()}></span>
    </div>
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
    />
  {:else if family}
    <FamilyPicker />
    {#if !manifest}
      <div role="alert" class="alert alert-warning">
        <span class="flex-1">{m.gallery_family_failed({ model: family.name, error: manifestError ?? '' })}</span>
        <button class="btn btn-sm" onclick={load}>{m.gallery_error_retry()}</button>
      </div>
    {:else if regionalVariants(manifest).length > 0}
      <RegionExplorer {manifest} {actions} />
    {:else}
      <SingleModel {family} {manifest} {actions} />
    {/if}
  {:else}
    <button class="btn btn-sm mx-auto my-12" onclick={load}>{m.gallery_error_retry()}</button>
  {/if}

  {#if terms}
    {@const { manifest: source, answer } = terms}
    <TermsDialog
      manifest={source}
      vendor={galleryStore.available.find((model) => model.id === source.id)?.vendor}
      onaccept={() => {
        answer(true);
      }}
      oncancel={() => {
        answer(false);
      }}
    />
  {/if}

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
