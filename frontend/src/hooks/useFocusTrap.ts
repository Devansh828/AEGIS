import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface UseFocusTrapOptions {
  /** Trap is armed while true (e.g. `isOpen`). */
  active: boolean;
  /** Called on Escape. */
  onClose: () => void;
  /** Lock `document.body` scroll while armed. Default: false. */
  lockScroll?: boolean;
}

/**
 * Keyboard contract for modal surfaces (`role="dialog"` + `aria-modal="true"`):
 * moves focus in, keeps Tab inside, closes on Escape and restores focus on close.
 * Without this an `aria-modal` container leaves focus on the page behind it.
 */
export function useFocusTrap<T extends HTMLElement>({ active, onClose, lockScroll = false }: UseFocusTrapOptions) {
  const containerRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!active) return;

    const container = containerRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    if (lockScroll) document.body.style.overflow = 'hidden';

    const focusableItems = () =>
      container
        ? Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
            (element) => element.offsetParent !== null,
          )
        : [];

    const firstFocusable = focusableItems()[0];
    (firstFocusable || container)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !container) return;

      const focusable = focusableItems();
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
      } else if (event.shiftKey && document.activeElement === focusable[0]) {
        event.preventDefault();
        focusable[focusable.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
        event.preventDefault();
        focusable[0].focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      if (lockScroll) document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [active, lockScroll]);

  return containerRef;
}
