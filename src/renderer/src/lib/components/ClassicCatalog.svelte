<script lang="ts">
  import { CircleCheckBig, Loader, Download } from '@lucide/svelte';
  import FamilyLogo from './gallery/FamilyLogo.svelte';
  import TermsDialog from './gallery/TermsDialog.svelte';
  import type { InstalledModel, AvailableModel } from '$shared/types';
  import type { ModelTerms } from '$shared/model-terms';
  import { acceptTerms, installAccepted } from '$lib/stores/gallery.svelte';
  import { modelInstall } from '$lib/stores/modelInstall.svelte';
  import { keepFocus } from '$lib/utils/dialog';
  import { getModelManifest } from '$lib/utils/ipc';
  import { latestRequest } from '$lib/utils/latest';
  import * as m from '$paraglide/messages';
  import { failureText, isUnknownCommand } from '$shared/birda-error';

  /**
   * The classic model catalog: one card per available model, shared by the
   * setup wizard and the Models settings on a birda that has no regional
   * manifests. The parent reports how each install ends
   * (reportInstallOutcomes), since the outcome can arrive after a reload.
   */
  interface Props {
    installed: InstalledModel[];
    available: AvailableModel[];
    /** Called when the user asks for an install, so the parent can clear an earlier error. */
    onstart?: () => void;
    /** Called with a message when an install cannot start, because birda could not read the model's terms. */
    onfail?: (message: string) => void;
  }

  const { installed, available, onstart, onfail }: Props = $props();

  // The model whose terms the user is asked to accept.
  let asked = $state.raw<{ terms: ModelTerms; vendor: string } | null>(null);
  // The install in flight, whichever window or component started it.
  const installing = $derived(modelInstall.current?.request.id ?? null);
  const installProgress = $derived(modelInstall.current?.progress?.line ?? '');
  const installedIds = $derived(new Set(installed.map((mod) => mod.id)));

  const LICENSE_URLS = new Map([
    ['CC-BY-NC-SA-4.0', 'https://creativecommons.org/licenses/by-nc-sa/4.0/'],
    ['Apache-2.0', 'https://www.apache.org/licenses/LICENSE-2.0'],
    ['MIT', 'https://opensource.org/licenses/MIT'],
  ]);

  const termsRequest = latestRequest();

  async function askTerms(model: AvailableModel): Promise<void> {
    const isLatest = termsRequest();
    onstart?.();
    let terms: ModelTerms | undefined;
    let reason = '';
    try {
      terms = await getModelManifest(model.id);
    } catch (e) {
      reason = failureText(e);
      if (isUnknownCommand(reason)) terms = listedTerms(model);
    }
    // The user may have chosen another model while birda read this one's manifest.
    if (!isLatest()) return;
    if (terms) asked = { terms, vendor: model.vendor };
    else onfail?.(m.gallery_family_failed({ model: model.name, error: reason }));
  }

  /** What the model list says about a model's terms, which is all a birda without manifests has. */
  const listedTerms = (model: AvailableModel): ModelTerms => ({
    id: model.id,
    name: model.name,
    license: {
      type: model.license,
      url: LICENSE_URLS.get(model.license) ?? '',
      commercial_use: model.commercial_use,
      share_alike: model.share_alike ?? false,
    },
  });

  function install(terms: ModelTerms): void {
    asked = null;
    acceptTerms(terms);
    void installAccepted(terms);
  }
</script>

<div class="grid grid-cols-1 gap-4 md:grid-cols-2" {@attach keepFocus}>
  {#each available as model (model.id)}
    {const isInstalled = $derived(installedIds.has(model.id))}
    {const isInstalling = $derived(installing === model.id)}
    <div class="card border-base-300 bg-base-200 border outline-none" tabindex="-1">
      <div class="card-body gap-3 p-4">
        <div class="flex items-start gap-3">
          <FamilyLogo id={model.id} class="size-10" />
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
          {:else}
            {#if isInstalling}
              <span class="text-primary flex items-center gap-1.5 text-xs">
                <Loader size={12} class="motion-safe:animate-spin" />
                {m.settings_models_installing()}
              </span>
            {/if}
            <!-- Hidden rather than removed during its install, so it has the focus again if that fails. -->
            <button
              onclick={() => askTerms(model)}
              disabled={installing !== null}
              class={isInstalling ? 'hidden' : 'btn btn-primary btn-xs gap-1'}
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

{#if asked}
  {const { terms, vendor } = $derived(asked)}
  <TermsDialog
    {terms}
    {vendor}
    onaccept={() => {
      install(terms);
    }}
    oncancel={() => (asked = null)}
  />
{/if}
