import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { Tabs } from '../components/ui/Tabs';
import { SkipLink } from '../components/ui/SkipLink';
import { Modal } from '../components/ui/Modal';
import { Tooltip } from '../components/ui/Tooltip';
import BrandLogo from '../components/BrandLogo';

const tabs = [
  { value: 'a', label: 'Alpha', content: <p>A</p> },
  { value: 'b', label: 'Beta', content: <p>B</p> },
  { value: 'c', label: 'Gamma', content: <p>C</p> },
];

describe('Tabs aria-controls integrity', () => {
  it('every aria-controls IDREF resolves to a rendered panel', () => {
    const html = renderToString(<Tabs tabs={tabs} ariaLabel="Test sections" />);
    const controls = [...html.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]);
    const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    expect(controls).toHaveLength(3);
    for (const c of controls) expect(ids).toContain(c);
  });

  it('renders one panel per tab with only the active one visible', () => {
    const html = renderToString(<Tabs tabs={tabs} ariaLabel="Test sections" />);
    expect([...html.matchAll(/role="tabpanel"/g)]).toHaveLength(3);
    expect([...html.matchAll(/\shidden=""/g)]).toHaveLength(2);
  });
});

describe('SkipLink', () => {
  it('points at the main landmark and carries the focus-reveal class', () => {
    const html = renderToString(<SkipLink />);
    expect(html).toContain('href="#main-content"');
    expect(html).toContain('class="skip-link"');
  });
});

describe('Modal', () => {
  it('renders nothing when closed', () => {
    expect(renderToString(<Modal isOpen={false} onClose={() => {}} title="T">body</Modal>)).toBe('');
  });

  it('exposes a single labelled dialog and no full-viewport button backdrop', () => {
    const html = renderToString(
      <Modal isOpen onClose={() => {}} title="Confirm">body</Modal>,
    );
    expect([...html.matchAll(/role="dialog"/g)]).toHaveLength(1);
    expect(html).toContain('aria-modal="true"');
    // The old backdrop was a <button aria-label="Close dialog overlay" tabIndex="-1">
    expect(html).not.toContain('Close dialog overlay');
    // Only the explicit close control remains, at the 44px touch target.
    expect([...html.matchAll(/aria-label="Close dialog"/g)]).toHaveLength(1);
    expect(html).toContain('h-11 w-11');
  });
});

describe('Tooltip & BrandLogo', () => {
  it('hides inactive tooltips from hit-testing and assistive tech', () => {
    const html = renderToString(
      <Tooltip content="Details">
        <button type="button">Trigger</button>
      </Tooltip>,
    );
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('invisible');
  });

  it('supports inverted light-on-dark wordmark for dark footers', () => {
    const html = renderToString(<BrandLogo to="" subtitle="Sub" inverted />);
    expect(html).toContain('#FAF8F5');
    expect(html).toContain('#A8A29E');
  });
});
