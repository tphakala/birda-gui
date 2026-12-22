<script lang="ts">
  import { CircleCheckBig, Loader, Download, Cpu } from '@lucide/svelte';
  import TermsDialog from './gallery/TermsDialog.svelte';
  import type { InstalledModel, AvailableModel, ModelManifest } from '$shared/types';
  import { documentKey, requiredDocuments } from '$shared/model-terms';
  import { familyLogo } from '$lib/gallery/logos';
  import { acceptTerms } from '$lib/stores/gallery.svelte';
  import { modelInstall, startModelInstall } from '$lib/stores/modelInstall.svelte';
  import { getModelManifest } from '$lib/utils/ipc';
  import * as m from '$paraglide/messages';

  /**
   * The classic model catalog: one card per available model, shared by the
   * setup wizard and the Models settings on a birda that has no regional
   * manifests. The parent reports how each install ends
   * (reportInstallOutcomes), since the outcome can arrive after a reload.
   */
  interface Props {
    installed: InstalledModel[];
    available: AvailableModel[];
    /** Called when an install is about to start, so the parent can clear an earlier error. */
    onstart?: () => void;
  }

  const { installed, available, onstart }: Props = $props();

  // What the user is asked to accept, and by whom the model is.
  let terms = $state.raw<{ manifest: ModelManifest; vendor: string } | null>(null);
  // The install in flight, whichever window or component started it.
  const installing = $derived(modelInstall.current?.request.id ?? null);
  const installProgress = $derived(modelInstall.current?.progress?.line ?? '');
  const installedIds = $derived(new Set(installed.map((mod) => mod.id)));

  const LICENSE_URLS = new Map([
    ['CC-BY-NC-SA-4.0', 'https://creativecommons.org/licenses/by-nc-sa/4.0/'],
    ['Apache-2.0', 'https://www.apache.org/licenses/LICENSE-2.0'],
    ['MIT', 'https://opensource.org/licenses/MIT'],
  ]);

  /** What the model list says about a model's terms, for a birda that has no manifests. */
  const listedTerms = (model: AvailableModel): ModelManifest => ({
    id: model.id,
    name: model.name,
    version: model.version,
    model_type: model.model_type,
    license: {
      type: model.license,
      url: LICENSE_URLS.get(model.license) ?? '',
      commercial_use: model.commercial_use,
      attribution_required: false,
      share_alike: model.share_alike ?? false,
    },
    variants: [],
  });

  async function promptTerms(model: AvailableModel): Promise<void> {
    const manifest = await getModelManifest(model.id).catch(() => listedTerms(model));
    terms = { manifest, vendor: model.vendor };
  }

  async function install(manifest: ModelManifest): Promise<void> {
    terms = null;
    acceptTerms(manifest);
    onstart?.();
    await startModelInstall({
      id: manifest.id,
      agreedDocuments: requiredDocuments(manifest.documents).map(documentKey),
    });
  }
</script>

<div class="grid grid-cols-1 gap-4 md:grid-cols-2">
  {#each available as model (model.id)}
    {@const isInstalled = installedIds.has(model.id)}
    {@const logo = familyLogo(model.id)}
    {@const isInstalling = installing === model.id}
    <div class="card border-base-300 bg-base-200 border">
      <div class="card-body gap-3 p-4">
        <div class="flex items-start gap-3">
          {#if logo}
            <img src={logo} alt="" class="size-10 shrink-0 rounded-lg" />
          {:else}
            <div class="bg-primary/10 shrink-0 rounded-lg p-2.5">
              <Cpu size={24} class="text-primary" />
            </div>
          {/if}
          <div class="min-w-0 flex-1">
            <h4 class="text-sm font-semibold">{model.name}</h4>
            {#if model.description}
              <p class="text-base-content/70 mt-0.5 line-clamp-2 text-xs">{model.description}</p>
            {/if}
            <p class="text-base-content/60 mt-1 text-xs">{model.vendor}</p>
          </div>
        </div>

        <div class="border-base-300 flex items-center justify-between border-t pt-3">
          <div class="flex items-center gap-2">
            <span class="text-base-content/60 text-xs">v{model.version}</span>
            {#if !model.commercial_use}
              <span class="badge badge-warning badge-sm">{m.settings_models_nonCommercial()}</span>
            {/if}
          </div>
          {#if isInstalled}
            <span class="badge badge-success badge-sm gap-1">
              <CircleCheckBig size={10} />
              {m.settings_models_installedBadge()}
            </span>
          {:else if isInstalling}
            <span class="text-primary flex items-center gap-1.5 text-xs">
              <Loader size={12} class="motion-safe:animate-spin" />
              {m.settings_models_installing()}
            </span>
          {:else}
            <button
              onclick={() => promptTerms(model)}
              disabled={installing !== null}
              class="btn btn-primary btn-xs gap-1"
            >
              <Download size={12} />
              {m.settings_models_install()}
            </button>
          {/if}
        </div>

        {#if isInstalling && installProgress}
          <p class="text-base-content/50 truncate text-xs">{installProgress}</p>
        {/if}
      </div>
    </div>
  {/each}
</div>

{#if terms}
  {@const { manifest, vendor } = terms}
  <TermsDialog {manifest} {vendor} onaccept={() => install(manifest)} oncancel={() => (terms = null)} />
{/if}
