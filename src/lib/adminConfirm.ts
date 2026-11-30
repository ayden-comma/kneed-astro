// In-page "are you sure?" for the admin, replacing the browser's grey confirm() box.
//
//   if (!(await adminConfirm({ title: 'Delete "Cobb Lane"?', body: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
//
// Resolves true only when the confirm button is pressed. Cancel, Escape and a click
// outside the box all resolve false. For destructive actions (danger: true) the
// keyboard focus starts on Cancel, so pressing Enter by reflex never deletes.
// Styles: .admin-confirm-* in public/admin.css.
export type AdminConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

export function adminConfirm(opts: AdminConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const overlay = document.createElement('div');
    overlay.className = 'admin-confirm-overlay';
    const box = document.createElement('div');
    box.className = 'admin-confirm-box';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');

    const title = document.createElement('div');
    title.className = 'admin-confirm-title';
    title.textContent = opts.title; // textContent: names and emails are never parsed as HTML
    box.appendChild(title);

    if (opts.body) {
      const body = document.createElement('p');
      body.className = 'admin-confirm-body';
      body.textContent = opts.body;
      box.appendChild(body);
    }

    const actions = document.createElement('div');
    actions.className = 'admin-confirm-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'admin-btn admin-btn-ghost';
    cancel.textContent = opts.cancelLabel ?? 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'admin-btn ' + (opts.danger ? 'admin-btn-danger admin-confirm-danger' : 'admin-btn-primary');
    ok.textContent = opts.confirmLabel ?? 'Confirm';
    actions.appendChild(cancel);
    actions.appendChild(ok);
    box.appendChild(actions);
    overlay.appendChild(box);

    let done = false;
    const finish = (answer: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      previouslyFocused?.focus?.();
      resolve(answer);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      // Keep Tab inside the two buttons.
      if (e.key === 'Tab') {
        e.preventDefault();
        (document.activeElement === cancel ? ok : cancel).focus();
      }
    };

    cancel.addEventListener('click', (e) => { e.stopPropagation(); finish(false); });
    ok.addEventListener('click', (e) => { e.stopPropagation(); finish(true); });
    // Clicks in the box must not reach page-level "click outside" handlers.
    box.addEventListener('click', (e) => e.stopPropagation());
    overlay.addEventListener('click', (e) => { e.stopPropagation(); finish(false); });
    document.addEventListener('keydown', onKey, true);

    document.body.appendChild(overlay);
    (opts.danger ? cancel : ok).focus();
  });
}
