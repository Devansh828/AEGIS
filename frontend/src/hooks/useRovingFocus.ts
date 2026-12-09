import { useCallback, useRef } from 'react';
import type { KeyboardEvent } from 'react';

export interface RovingFocusOptions {
  /** Which arrow axis moves focus. `both` accepts all four arrows. */
  orientation?: 'vertical' | 'horizontal' | 'both';
  /** Selector for the focusable items inside the container. */
  itemSelector?: string;
  /** Escape handler (menus close, drawers dismiss …). */
  onEscape?: () => void;
  /** Called on Tab so a menu can close before focus leaves it. */
  onTabExit?: () => void;
  /** Called after focus lands on an item — tablists use it to auto-activate. */
  onFocusItem?: (item: HTMLElement) => void;
}

function visibleItems(container: HTMLElement | null, selector: string): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (item) =>
      item.offsetParent !== null &&
      !item.hasAttribute('disabled') &&
      item.getAttribute('aria-disabled') !== 'true',
  );
}

/**
 * Keyboard model for composite widgets that announce themselves as such:
 * `role="menu"`, `role="tablist"`, `role="listbox"`.
 * Arrow keys / Home / End move focus between items; Escape and Tab exit.
 */
export function useRovingFocus<T extends HTMLElement>({
  orientation = 'vertical',
  itemSelector = '[role^="menuitem"], [role="tab"], [role="option"]',
  onEscape,
  onTabExit,
  onFocusItem,
}: RovingFocusOptions = {}) {
  const containerRef = useRef<T>(null);
  const nextKeys = orientation === 'vertical' ? ['ArrowDown'] : orientation === 'horizontal' ? ['ArrowRight'] : ['ArrowDown', 'ArrowRight'];
  const previousKeys = orientation === 'vertical' ? ['ArrowUp'] : orientation === 'horizontal' ? ['ArrowLeft'] : ['ArrowUp', 'ArrowLeft'];

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape' && onEscape) {
        event.preventDefault();
        onEscape();
        return;
      }
      if (event.key === 'Tab') {
        onTabExit?.();
        return;
      }

      const items = visibleItems(containerRef.current, itemSelector);
      if (items.length === 0) return;

      const focusItem = (item: HTMLElement | undefined) => {
        if (!item) return;
        item.focus();
        onFocusItem?.(item);
      };

      const currentIndex = items.indexOf(document.activeElement as HTMLElement);

      if (nextKeys.includes(event.key)) {
        event.preventDefault();
        focusItem(items[currentIndex < 0 ? 0 : (currentIndex + 1) % items.length]);
      } else if (previousKeys.includes(event.key)) {
        event.preventDefault();
        focusItem(items[currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length]);
      } else if (event.key === 'Home') {
        event.preventDefault();
        focusItem(items[0]);
      } else if (event.key === 'End') {
        event.preventDefault();
        focusItem(items[items.length - 1]);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemSelector, onEscape, onTabExit, onFocusItem, orientation],
  );

  return { containerRef, onKeyDown };
}
