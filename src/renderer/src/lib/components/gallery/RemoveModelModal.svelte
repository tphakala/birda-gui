<script lang="ts">
  import { showModal } from '$lib/utils/dialog';
  import * as m from '$paraglide/messages';

  const {
    modelName,
    busy = false,
    error = null,
    onConfirm,
    onCancel,
  }: {
    modelName: string;
    busy?: boolean;
    /** Why the last removal failed; the dialog stays open, so it shows here. */
    error?: string | null;
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let removeButton = $state<HTMLButtonElement>();

  // The button lost the focus while it was disabled. After a removal that failed it has it again, to try once more.
  $effect(() => {
    if (error && !busy) removeButton?.focus();
  });
</script>

<dialog
  class="modal"
  bind:this={dialog}
  {@attach showModal}
  onclose={onCancel}
  closedby={busy ? 'none' : undefined}
  role="alertdialog"
  aria-labelledby="remove-modal-title"
  aria-describedby="remove-modal-body"
>
  <div class="modal-box">
    <h3 id="remove-modal-title" class="text-base font-semibold">
      {m.gallery_confirmRemove_title({ model: modelName })}
    </h3>
    <p id="remove-modal-body" class="text-base-content/70 mt-2 text-sm">{m.gallery_confirmRemove_body()}</p>
    {#if error}
      <p role="alert" class="text-error mt-3 text-sm">{error}</p>
    {/if}
    <div class="modal-action">
      <button onclick={() => dialog?.close()} class="btn" disabled={busy}>{m.common_button_cancel()}</button>
      <button bind:this={removeButton} onclick={onConfirm} class="btn btn-error" disabled={busy}>
        {m.gallery_remove()}
      </button>
    </div>
  </div>
  <form method="dialog" class="modal-backdrop">
    <button tabindex="-1" aria-label={m.common_button_close()} disabled={busy}>close</button>
  </form>
</dialog>
