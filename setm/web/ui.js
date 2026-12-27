// The dialog, the messages at the bottom, and the light/dark switch.

import { h } from './forms.js';

const el = (id) => document.getElementById(id);

/**
 * Open the dialog. ``onConfirm`` may throw: its message is shown and the dialog
 * stays open with everything typed so far. Enter in any one-line field confirms.
 */
export function openModal(title, body, onConfirm, { confirmLabel = 'Save', wide = false, cancel = true, confirm = true, focus = null } = {}) {
  el('modal-backdrop').querySelector('.modal').classList.toggle('modal-wide', wide);
  el('modal-cancel').classList.toggle('hidden', !cancel);
  el('modal-confirm').classList.toggle('hidden', !confirm);
  el('modal-title').textContent = title;
  el('modal-error').textContent = '';
  el('modal-confirm').textContent = confirmLabel;
  el('modal-backdrop').classList.remove('hidden');

  // Fresh nodes each time, so no listener of an earlier dialog survives.
  const button = el('modal-confirm').cloneNode(true);
  // The earlier dialog may still be finishing, with its button switched off.
  button.disabled = false;
  el('modal-confirm').replaceWith(button);
  const host = el('modal-body').cloneNode(false);
  host.append(body);
  el('modal-body').replaceWith(host);

  const run = async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await onConfirm();
      // The action may have opened another dialog in this one's place.
      if (el('modal-confirm') === button) closeModal();
    } catch (error) {
      // Closed or replaced meanwhile: the message must not land in another dialog.
      if (el('modal-confirm') === button && modalOpen()) el('modal-error').textContent = error.message;
      else toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  };
  button.addEventListener('click', run);
  host.addEventListener('submit', (event) => { event.preventDefault(); if (confirm) run(); });
  host.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !confirm || event.defaultPrevented) return;
    if (event.target.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="file"])')) {
      event.preventDefault();
      run();
    }
  });

  const first = focus || body.querySelector('input:not([type="hidden"]), select, textarea');
  if (first) setTimeout(() => first.focus(), 40);
}

export function closeModal() {
  el('modal-backdrop').classList.add('hidden');
  el('modal-body').replaceChildren();
}

export function modalOpen() {
  return !el('modal-backdrop').classList.contains('hidden');
}

export function modalError(message) {
  el('modal-error').textContent = message;
}

/**
 * A short message. With an ``action`` {label, change, onClick} it stays longer
 * and carries a button; ``change`` is the change that button would undo.
 */
export function toast(message, kind = 'info', action = null) {
  // Undo only ever applies to the latest change, so an older offer is withdrawn.
  if (action) withdrawUndoOffers();
  // Good news replaces good news; an error stays until it has been read.
  if (kind !== 'error') for (const old of el('toasts').querySelectorAll('.toast:not(.error):not(.has-action)')) old.remove();
  const node = h('div', { class: `toast ${kind}${action ? ' has-action' : ''}`, 'data-change': action?.change }, [
    h('span', { text: message }),
    action ? h('button', { class: 'toast-action', text: action.label, onClick: () => { node.remove(); action.onClick(); } }) : null,
  ]);
  el('toasts').append(node);
  setTimeout(() => node.remove(), kind === 'error' ? 7000 : action ? 9000 : 3200);
}

/** Take down offers to undo, except for the change that is still the latest. */
export function withdrawUndoOffers(latest = null) {
  for (const old of el('toasts').querySelectorAll('.has-action')) {
    if (latest === null || old.dataset.change !== String(latest)) old.remove();
  }
}

export function restoreTheme() {
  const stored = localStorage.getItem('setm.theme');
  if (stored) document.documentElement.dataset.theme = stored;
}

export function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('setm.theme', next);
}
