import { $ } from './core.js';

// Each composer owns a tab-local draft. Do not persist personal text in browser storage.
export function createCaptureDraft(selector) {
  let value = '';
  let revision = 0;
  let saving = false;

  window.addEventListener?.('beforeunload', (event) => {
    if (!value.trim() && !saving) return;
    event.preventDefault();
    event.returnValue = '';
  });

  function setBusy(input, busy) {
    const submit = input?.form?.querySelector('[type="submit"]');
    if (submit) submit.disabled = busy;
  }

  function mount() {
    const input = $(selector);
    input.value = value;
    setBusy(input, saving);
    input.addEventListener('input', () => {
      value = input.value;
      revision++;
    });
    return input;
  }

  async function submit(input, send) {
    if (saving || !input?.value.trim()) return;
    const submitted = input.value;
    const version = revision;
    value = submitted;
    saving = true;
    setBusy(input, true);
    try {
      if (!(await send(submitted.trim()))) return;
      const current = $(selector) || input;
      const cleared = version === revision && current.value === submitted;
      if (cleared) current.value = value = '';
      return { cleared };
    } finally {
      saving = false;
      setBusy($(selector) || input, false);
    }
  }

  return { mount, submit };
}
