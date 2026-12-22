import type { Attachment } from 'svelte/attachments';

/**
 * Opens a <dialog> as a modal when it mounts: the browser puts it in the top
 * layer, makes the rest of the page inert, and closes it on Escape, which fires
 * the dialog's close event. Use as `<dialog {@attach showModal} onclose={...}>`.
 *
 * Closing through the close event (Escape, the backdrop) returns focus to the
 * element that opened the dialog. Unmounting an open dialog does not, so when
 * the dialog is removed and focus has fallen to the body, the cleanup returns
 * it to that element.
 *
 * The dialog ignores the rest of a double click that began before it opened,
 * on the button that opened it or in a dialog that was there before.
 */
export const showModal: Attachment<HTMLDialogElement> = (dialog) => {
  const opener = document.activeElement;
  dialog.showModal();
  const ignoreRepeat = (event: MouseEvent): void => {
    if (event.detail > 1) {
      event.preventDefault();
      event.stopPropagation();
    } else {
      dialog.removeEventListener('click', ignoreRepeat, true);
    }
  };
  dialog.addEventListener('click', ignoreRepeat, true);
  return () => {
    const focused = document.activeElement;
    if (opener instanceof HTMLElement && opener.isConnected && (focused === null || focused === document.body)) {
      opener.focus();
    }
  };
};

/**
 * For a modal-style overlay that is not a <dialog>: focuses the element when it
 * mounts (give it tabindex="-1") and returns focus to the previously focused
 * element when it unmounts.
 */
export const focusWhileMounted: Attachment<HTMLElement> = (element) => {
  const opener = document.activeElement;
  element.focus();
  return () => {
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
};

/**
 * Focuses `fallback` when focus has fallen to the body, for example after a
 * dialog closed and the element that opened it was removed or disabled.
 */
export function focusIfLost(fallback: HTMLElement | undefined): void {
  const focused = document.activeElement;
  if (focused === null || focused === document.body) fallback?.focus();
}

/**
 * Keeps keyboard focus in a part of the page whose controls come and go. A
 * control that is moved, disabled or removed while it has the focus leaves the
 * focus on the body. This moves it to the nearest element around the control
 * that can have it (tabindex="-1" makes one), and back to the control as soon as
 * that can have it again, for example a button that was disabled during its action.
 */
export const keepFocus: Attachment<HTMLElement> = (container) => {
  // What the user last focused or pressed and the elements around it, innermost first.
  let path: HTMLElement[] = [];
  // The one of them this gave the focus to.
  let holder: HTMLElement | null = null;

  function remember(event: Event): void {
    const { target } = event;
    if (target === holder) return;
    holder = null;
    const around = event
      .composedPath()
      .filter((el): el is HTMLElement => el instanceof HTMLElement && container.contains(el));
    // Around a dialog is what it was opened from, wherever the dialog itself is in the page.
    const dialog = target instanceof Element ? target.closest('dialog') : null;
    path = dialog
      ? [...around.filter((el) => dialog.contains(el)), ...path.filter((el) => !dialog.contains(el))]
      : around;
  }

  const observer = new MutationObserver(() => {
    const focused = document.activeElement;
    // A disabled control still counts as focused until the page is next drawn.
    const lost = focused === null || focused === document.body || focused.matches(':disabled');
    if (!lost && focused !== holder) return;
    for (const element of path) {
      if (element.matches(':disabled')) continue;
      holder = element;
      element.focus({ preventScroll: true });
      if (document.activeElement === element) return;
    }
    holder = null;
  });

  document.addEventListener('focusin', remember, true);
  document.addEventListener('pointerdown', remember, true);
  observer.observe(container, { subtree: true, childList: true, attributeFilter: ['disabled'] });
  return () => {
    document.removeEventListener('focusin', remember, true);
    document.removeEventListener('pointerdown', remember, true);
    observer.disconnect();
  };
};
