import React from 'react';

/**
 * Keyboard bypass link (WCAG 2.4.1). Rendered as the first focusable element on
 * pages that put navigation ahead of the main content. Visually hidden until
 * focused, then pinned to the top-left of the viewport.
 */
export function SkipLink({ target = 'main-content', children = 'Skip to main content' }: {
  target?: string;
  children?: React.ReactNode;
}) {
  return (
    <a href={`#${target}`} className="skip-link">
      {children}
    </a>
  );
}
