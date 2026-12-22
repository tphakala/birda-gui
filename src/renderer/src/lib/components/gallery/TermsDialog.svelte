<script lang="ts">
  import { showModal } from '$lib/utils/dialog';
  import { ExternalLink } from '@lucide/svelte';
  import * as m from '$paraglide/messages';
  import { getModelDocument } from '$lib/utils/ipc';
  import { documentKey, requiredDocuments } from '$shared/model-terms';
  import { readDocument } from '$lib/gallery/terms';
  import type { ModelDocument, ModelManifest } from '$shared/types';

  /** Shows a family's license and documents, and asks to accept them before an install. */
  const {
    manifest,
    vendor,
    onaccept,
    oncancel,
  }: { manifest: ModelManifest; vendor?: string | undefined; onaccept: () => void; oncancel: () => void } = $props();

  let dialog = $state<HTMLDialogElement>();
  const titleId = $props.id();

  const required = $derived(requiredDocuments(manifest.documents));
  // What the user has to read comes first.
  const documents = $derived([...required, ...(manifest.documents ?? []).filter((doc) => !doc.requires_agreement)]);
  let agreed = $state(false);

  // The required documents are what the user has to read, so one of them is open at first.
  let shown = $state.raw<ModelDocument | undefined>();
  const current = $derived(shown ?? required.at(0));

  function documentName(doc: ModelDocument): string {
    if (doc.kind === 'license') return m.gallery_document_license();
    if (doc.kind === 'acceptable_use') return m.gallery_document_acceptableUse();
    return doc.kind.replaceAll('_', ' ');
  }
</script>

<dialog class="modal" bind:this={dialog} {@attach showModal} onclose={oncancel} aria-labelledby={titleId}>
  <div class="modal-box terms">
    <header>
      <h2 id={titleId} class="text-lg font-semibold">{m.gallery_terms_title({ model: manifest.name })}</h2>
      {#if vendor}<p class="text-base-content/65 text-sm">{vendor}</p>{/if}
    </header>

    <dl class="facts">
      <div>
        <dt>{m.settings_licenseModal_license()}</dt>
        <dd>
          {#if manifest.license.url}
            <a href={manifest.license.url} target="_blank" rel="noopener noreferrer" class="link link-primary">
              {manifest.license.type}
            </a>
          {:else}
            {manifest.license.type}
          {/if}
        </dd>
      </div>
      <div>
        <dt>{m.settings_licenseModal_commercialUse()}</dt>
        <dd class:font-semibold={!manifest.license.commercial_use}>
          {manifest.license.commercial_use ? m.settings_licenseModal_allowed() : m.settings_licenseModal_notAllowed()}
        </dd>
      </div>
      {#if manifest.license.attribution_required}
        <div>
          <dt>{m.gallery_terms_attribution()}</dt>
          <dd>{m.gallery_license_required()}</dd>
        </div>
      {/if}
      {#if manifest.license.share_alike}
        <div>
          <dt>{m.gallery_license_shareAlike()}</dt>
          <dd>{m.gallery_license_required()}</dd>
        </div>
      {/if}
    </dl>

    {#if current}
      <section class="document">
        <div class="flex items-center gap-2">
          {#each documents as doc (documentKey(doc))}
            <button
              class="btn btn-sm"
              class:btn-active={doc === current}
              aria-pressed={doc === current}
              onclick={() => (shown = doc)}
            >
              {documentName(doc)}
            </button>
          {/each}
          <a
            href={current.url}
            target="_blank"
            rel="noopener noreferrer"
            class="link text-base-content/65 ms-auto flex items-center gap-1 text-xs"
          >
            {m.gallery_document_openInBrowser()}<ExternalLink size={12} />
          </a>
        </div>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_autofocus (focus lets the keyboard scroll the text, and the dialog starts at what has to be read) -->
        <div class="text" role="region" aria-label={documentName(current)} tabindex="0" autofocus>
          {#if current.sha256}
            {#await getModelDocument(manifest.id, current.sha256)}
              <span class="loading loading-spinner loading-sm" role="status" aria-label={m.common_loading()}></span>
            {:then text}
              {#each readDocument(text) as block, i (i)}
                {#if block.kind === 'heading'}
                  <p class="heading" class:top={block.level === 1}>{block.text}</p>
                {:else if block.kind === 'list'}
                  <ul>
                    {#each block.items as item, j (j)}<li>{item}</li>{/each}
                  </ul>
                {:else if block.kind === 'verbatim'}
                  <pre>{block.text}</pre>
                {:else}
                  <p>{block.text}</p>
                {/if}
              {/each}
            {:catch}
              <p>{m.gallery_document_unavailable()}</p>
            {/await}
          {:else}
            <p>{m.gallery_document_linkOnly()}</p>
          {/if}
        </div>
      </section>
    {/if}

    {#if required.length > 0}
      <label class="flex cursor-pointer items-start gap-3 text-sm">
        <input type="checkbox" class="checkbox checkbox-primary checkbox-sm mt-0.5" bind:checked={agreed} />
        <span>{m.gallery_terms_agree({ documents: required.map(documentName).join(', ') })}</span>
      </label>
    {:else}
      <p class="text-base-content/65 text-sm">{m.gallery_license_agree({ license: manifest.license.type })}</p>
    {/if}

    <div class="flex justify-end gap-2">
      <button class="btn btn-sm" onclick={() => dialog?.close()}>{m.common_button_cancel()}</button>
      <button class="btn btn-primary btn-sm" disabled={required.length > 0 && !agreed} onclick={onaccept}>
        {required.length > 0 ? m.gallery_terms_agreeInstall() : m.gallery_license_acceptInstall()}
      </button>
    </div>
  </div>
  <form method="dialog" class="modal-backdrop">
    <button tabindex="-1" aria-label={m.common_button_close()}>close</button>
  </form>
</dialog>

<style>
  .terms {
    display: grid;
    gap: 1rem;
    max-width: 42rem;
  }

  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 2rem;
    font-size: 0.875rem;
  }

  .facts dt {
    color: color-mix(in oklab, var(--color-base-content) 65%, transparent);
    font-size: 0.75rem;
  }

  .document {
    display: grid;
    gap: 0.5rem;
  }

  .text {
    height: min(20rem, 40vh);
    padding: 0.875rem 1rem;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--color-base-300);
    border-radius: var(--radius-box);
    background: var(--color-base-200);
    font-size: 0.8125rem;
    line-height: 1.55;
  }

  .text:focus-visible {
    outline: 2px solid var(--color-primary);
  }

  .text > :global(* + *) {
    margin-block-start: 0.625rem;
  }

  .text .heading {
    font-weight: 600;
  }

  .text .heading.top {
    font-size: 0.9375rem;
  }

  .text ul {
    padding-inline-start: 1.125rem;
    list-style: disc;
  }

  .text pre {
    font-size: 0.6875rem;
    white-space: pre-wrap;
  }
</style>
