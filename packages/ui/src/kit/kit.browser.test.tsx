import { render, screen } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { AppTheme } from '../color-mode/AppTheme';
import { BrandLockup } from './BrandLockup';
import { StatTile } from './StatTile';
import { WindowRing } from './WindowRing';

const arcs = (container: HTMLElement) =>
  container.querySelectorAll('circle[stroke="currentColor"]');

describe('kit (real Chromium)', () => {
  it('BrandLockup names the product with or without the wordmark', () => {
    const { rerender } = render(<BrandLockup />);
    expect(screen.getByTestId('brand-lockup')).toHaveTextContent('Setubandh AI');
    rerender(<BrandLockup hasWordmark={false} />);
    expect(screen.getByText('Setubandh AI')).toHaveClass('sr-only');
  });

  it('WindowRing drains with the time left and draws no arc once closed', () => {
    const { container, rerender } = render(<WindowRing tone="open" remaining={0.5} size={28} />);
    const arc = arcs(container)[0] as SVGCircleElement;
    const dash = Number(arc.getAttribute('stroke-dasharray'));
    expect(Number(arc.getAttribute('stroke-dashoffset'))).toBeCloseTo(dash / 2, 3);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    rerender(<WindowRing tone="warning" remaining={0.05} size={28} />);
    expect(arcs(container)[0]).toHaveClass('text-chip-amber');

    rerender(<WindowRing tone="closed" remaining={0.9} size={28} />);
    expect(arcs(container)).toHaveLength(0);
    expect(container.querySelector('circle')).toHaveAttribute('stroke-dasharray', '2 3');
  });

  it('StatTile shows a mono tabular figure with its label', () => {
    render(
      <AppTheme>
        <StatTile
          variant="featured"
          hue="amber"
          icon={Inbox}
          label="Needs reply"
          value={12}
          hint="Oldest 42 min"
          testId="tile"
        />
      </AppTheme>,
    );
    const value = screen.getByText('12');
    expect(value).toHaveClass('font-mono', 'tabular-nums');
    expect(getComputedStyle(value).fontVariantNumeric).toContain('tabular-nums');
    expect(screen.getByTestId('tile')).toHaveClass('bg-tint-amber');
    expect(screen.getByText('Needs reply')).toBeVisible();
  });
});
