import { render, screen, waitFor, within } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { AppTheme } from '../color-mode/AppTheme';
import { BrandLockup } from './BrandLockup';
import { CopyButton } from './CopyButton';
import { CountUp } from './CountUp';
import { PageHeader, PageHeaderProvider, PageHeaderSlot } from './PageHeader';
import { PasswordReveal } from './PasswordReveal';
import { StatTile } from './StatTile';
import { StatusPill } from './StatusPill';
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

  it('StatusPill says the state in words; the dot breathes only while busy', () => {
    const { rerender } = render(<StatusPill tone="success">Connected</StatusPill>);
    const pill = screen.getByText('Connected');
    expect(pill).toHaveClass('bg-success-muted');
    expect(pill.querySelector('[aria-hidden]')).not.toHaveClass('motion-safe:animate-breathe');
    rerender(
      <StatusPill tone="success" isBusy>
        Connected
      </StatusPill>,
    );
    expect(pill).toHaveAttribute('data-busy', 'true');
    expect(pill.querySelector('[aria-hidden]')).toHaveClass('motion-safe:animate-breathe');
  });

  it('PageHeader draws the page h1 in the shell slot, and in place without a shell', () => {
    const { unmount } = render(
      <PageHeaderProvider>
        <header data-testid="bar">
          <PageHeaderSlot />
        </header>
        <main>
          <PageHeader title="Inbox" context="3 open" />
        </main>
      </PageHeaderProvider>,
    );
    const bar = within(screen.getByTestId('bar'));
    expect(bar.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    expect(bar.getByText('3 open')).toHaveClass('font-mono');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    unmount();

    render(<PageHeader title="Inbox" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  });

  it('CountUp counts to the value once; seen again, it shows the value at once', async () => {
    const seen: string[] = [];
    const figure = (
      <CountUp id="kit-test" value={40} format={(n) => (seen.push(String(n)), `${n} open`)} />
    );
    const { unmount } = render(figure);
    expect(await screen.findByText('40 open')).toBeInTheDocument();
    expect(seen[0]).toBe('0');
    unmount();
    seen.length = 0;
    render(figure);
    expect(seen).not.toContain('0');
    expect(screen.getByText('40 open')).toBeInTheDocument();
  });

  it('CopyButton turns into a check and says Copied for a moment', async () => {
    const wrote = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const onFail = vi.fn();
    render(
      <AppTheme>
        <CopyButton
          text="ABCD-1234"
          label="Copy code"
          copiedLabel="Copied"
          announce="Code copied"
          onFail={onFail}
        />
      </AppTheme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    const copied = await screen.findByRole('button', { name: 'Copied' });
    expect(copied.querySelector('svg')).toHaveClass('lucide-check');
    expect(wrote).toHaveBeenCalledWith('ABCD-1234');
    expect(
      await screen.findByRole('button', { name: 'Copy code' }, { timeout: 4000 }),
    ).toBeVisible();
    expect(onFail).not.toHaveBeenCalled();
    wrote.mockRestore();
  });

  it('CopyButton tells the page when the browser refuses, and does not claim success', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    const command = vi.spyOn(document, 'execCommand').mockReturnValue(false);
    const onFail = vi.fn();
    render(
      <AppTheme>
        <CopyButton
          text="ABCD-1234"
          label="Copy code"
          copiedLabel="Copied"
          announce="Code copied"
          onFail={onFail}
        />
      </AppTheme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await waitFor(() => expect(onFail).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    write.mockRestore();
    command.mockRestore();
  });

  it('PasswordReveal switches the field between hidden and readable, and says which', async () => {
    const { container } = render(
      <PasswordReveal
        labels={{
          show: 'Show',
          hide: 'Hide',
          showName: 'Show password',
          hideName: 'Hide password',
          shown: 'Your password is visible',
          hidden: 'Your password is hidden',
        }}
      >
        {(type) => <input aria-label="Password" type={type} />}
      </PasswordReveal>,
    );
    const field = screen.getByLabelText('Password');
    expect(field).toHaveAttribute('type', 'password');
    expect(within(container).getByRole('status')).toBeEmptyDOMElement();
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(within(container).getByRole('status')).toHaveTextContent('Your password is visible');
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(field).toHaveAttribute('type', 'password');
  });
});
