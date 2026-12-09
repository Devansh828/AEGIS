import React, { useEffect, useId } from 'react';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl';
}

export function Modal({
  isOpen,
  onClose,
  title,
  description,
  children,
  maxWidth = 'lg',
}: ModalProps) {
  const titleId = useId();
  const descriptionId = useId();
  // Focus move-in, Tab loop, Escape, scroll lock and focus restore.
  const dialogRef = useFocusTrap<HTMLDivElement>({ active: isOpen, onClose, lockScroll: true });

  // Hide everything outside the dialog from assistive tech for the duration.
  // `aria-modal` alone is not enough: virtual cursors can still reach the page
  // behind, and this dialog renders inline rather than through a portal.
  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const hidden: HTMLElement[] = [];
    let node: HTMLElement | null = dialog;
    while (node && node !== document.body) {
      const parent: HTMLElement | null = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node || !(sibling instanceof HTMLElement)) continue;
        if (sibling.hasAttribute('inert') || sibling.hasAttribute('data-aegis-inert-skip')) continue;
        sibling.setAttribute('inert', '');
        // Only claim aria-hidden if we introduced it, so cleanup never strips a
        // decorative element's own aria-hidden after the dialog closes.
        if (!sibling.hasAttribute('aria-hidden')) {
          sibling.setAttribute('aria-hidden', 'true');
          sibling.dataset.aegisAriaHidden = '1';
        }
        hidden.push(sibling);
      }
      node = parent;
    }
    return () => {
      for (const el of hidden) {
        el.removeAttribute('inert');
        if (el.dataset.aegisAriaHidden) {
          el.removeAttribute('aria-hidden');
          delete el.dataset.aegisAriaHidden;
        }
      }
    };
  }, [isOpen, dialogRef]);

  if (!isOpen) return null;

  const maxWidthClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '3xl': 'max-w-3xl',
    '4xl': 'max-w-4xl',
  }[maxWidth] || 'max-w-lg';

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto p-3 sm:p-6">
      {/* Backdrop: decorative and redundant — Escape and the close button remain
          the accessible exits, so this is not a control in the tab order or a11y tree. */}
      <div
        className="fixed inset-0 cursor-default bg-black/75 backdrop-blur-md transition-opacity duration-200"
        onClick={onClose}
        aria-hidden="true"
        data-aegis-inert-skip
      />

      {/* Modal Dialog Card */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descriptionId : undefined}
        aria-label={!title ? 'Dialog' : undefined}
        tabIndex={-1}
        className={`relative z-10 my-auto flex max-h-[calc(100vh-2.5rem)] w-full ${maxWidthClasses} flex-col overflow-hidden rounded-2xl border border-line-strong bg-paper shadow-2xl`}
      >
        {title || description ? (
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line bg-paper px-6 py-5 sm:px-7">
            <div className="min-w-0 flex-1">
              {title ? (
                <div id={titleId} className="font-sans text-lg font-semibold text-ink">
                  {title}
                </div>
              ) : null}
              {description ? (
                <p id={descriptionId} className="mt-1 text-sm leading-relaxed text-muted">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aegis-focus)]"
              aria-label="Close dialog"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="flex-1 overflow-y-auto overscroll-contain bg-paper p-6 sm:p-7">
          {children}
        </div>
      </div>
    </div>
  );
}
