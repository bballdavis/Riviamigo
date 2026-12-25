import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  InfoCard,
  InfoMark,
  InfoPopup,
  InfoPopupsOff,
  InfoPopupTrigger,
  InfoTip,
  type InfoPopupLink,
} from '@riviamigo/ui/primitives';

const TOUCH = { pointerType: 'touch' };
const MOUSE = { pointerType: 'mouse' };

function tap(element: Element) {
  fireEvent.pointerDown(element, TOUCH);
  fireEvent.click(element, { detail: 1 });
}

function link(onActivate = vi.fn()): InfoPopupLink {
  return { action: 'sort Trip History by efficiency', openLabel: 'Open Trip History', onActivate };
}

function Item({ name = 'Efficiency', to }: { name?: string; to?: InfoPopupLink }) {
  return (
    <InfoPopup label={name} content={<InfoCard info={{ title: name, meaning: `${name} explained` }} />} link={to}>
      {to ? <InfoPopupTrigger aria-label={`Go from ${name}`} /> : null}
      <span>{name} value</span>
      <InfoMark />
      <a href="#elsewhere">{name} notes</a>
    </InfoPopup>
  );
}

const popup = () => screen.queryByText(/ explained$/);

describe('InfoPopup', () => {
  it('opens at once when a mouse is anywhere on the item, and closes when it leaves', () => {
    render(<Item />);
    const value = screen.getByText('Efficiency value');
    fireEvent.pointerEnter(value.parentElement!, MOUSE);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Efficiency explained');
    fireEvent.pointerLeave(value.parentElement!, MOUSE);
    expect(popup()).toBeNull();
  });

  it('leaves the click on a linked item to its link', () => {
    const go = vi.fn();
    render(<Item to={link(go)} />);
    const trigger = screen.getByRole('button', { name: 'Go from Efficiency' });
    fireEvent.pointerEnter(trigger, MOUSE);
    expect(screen.getByTestId('info-popup-link')).toHaveTextContent('Click to sort Trip History by efficiency');
    fireEvent.pointerDown(trigger, MOUSE);
    fireEvent.click(trigger, { detail: 1 });
    expect(go).toHaveBeenCalledTimes(1);
    expect(popup()).toBeNull();
  });

  it('does not open for a touch that has not become a tap', () => {
    render(<Item />);
    const mark = screen.getByRole('button', { name: 'About Efficiency' });
    fireEvent.pointerEnter(mark, TOUCH);
    fireEvent.pointerDown(mark, TOUCH);
    expect(popup()).toBeNull();
  });

  it('on touch the "i" explains, the last line is a button, and the rest of the item follows its link', () => {
    const go = vi.fn();
    const behind = vi.fn();
    render(<div onClick={behind}><Item to={link(go)} /></div>);
    tap(screen.getByRole('button', { name: 'About Efficiency' }));
    const dialog = screen.getByRole('dialog', { name: 'Efficiency' });
    expect(go).not.toHaveBeenCalled();
    behind.mockClear();

    // The rest of the popup does nothing, and nothing behind it hears the tap.
    tap(within(dialog).getByText('Efficiency explained'));
    expect(popup()).not.toBeNull();
    expect(go).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();

    tap(within(dialog).getByRole('button', { name: 'Open Trip History' }));
    expect(go).toHaveBeenCalledTimes(1);
    expect(popup()).toBeNull();

    tap(screen.getByRole('button', { name: 'Go from Efficiency' }));
    expect(go).toHaveBeenCalledTimes(2);
    expect(popup()).toBeNull();
  });

  it('on touch an unlinked item opens from anywhere but its own links, and a second tap keeps it open', () => {
    render(<Item />);
    tap(screen.getByText('Efficiency notes'));
    expect(popup()).toBeNull();
    tap(screen.getByText('Efficiency value'));
    expect(popup()).not.toBeNull();
    tap(screen.getByText('Efficiency value'));
    expect(popup()).not.toBeNull();
    fireEvent.pointerDown(document.body, TOUCH);
    expect(popup()).toBeNull();
  });

  it('opens on keyboard focus of the "i", closes on Escape, and closes when focus moves on', () => {
    render(<Item />);
    const mark = screen.getByRole('button', { name: 'About Efficiency' });
    act(() => mark.focus());
    expect(mark).toHaveAccessibleDescription(/Efficiency explained/);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(popup()).toBeNull();

    fireEvent.click(mark, { detail: 0 });
    expect(popup()).not.toBeNull();
    act(() => screen.getByText('Efficiency notes').focus());
    expect(popup()).not.toBeNull();
    act(() => (document.activeElement as HTMLElement).blur());
    expect(popup()).toBeNull();
  });

  it('closes when its item scrolls away, and stays when something else scrolls', () => {
    render(<Item />);
    const root = screen.getByText('Efficiency value').parentElement!;
    let top = 100;
    root.getBoundingClientRect = () => ({ top, left: 0, right: 100, bottom: top + 20, width: 100, height: 20, x: 0, y: top }) as DOMRect;
    tap(screen.getByText('Efficiency value'));
    fireEvent.scroll(document.body);
    expect(popup()).not.toBeNull();
    top = 60;
    fireEvent.scroll(document.body);
    expect(popup()).toBeNull();
  });

  it('shows one popup at a time', () => {
    render(<><Item name="First" /><Item name="Second" /></>);
    act(() => screen.getByRole('button', { name: 'About First' }).focus());
    fireEvent.pointerEnter(screen.getByText('Second value').parentElement!, MOUSE);
    expect(screen.getAllByText(/ explained$/)).toHaveLength(1);
    expect(popup()).toHaveTextContent('Second explained');
  });

  it('shows no "i" without content, or where popups are off', () => {
    render(
      <>
        <InfoPopup label="Plain" content={null}><InfoMark /><span>Plain value</span></InfoPopup>
        <InfoPopupsOff><Item /><InfoTip label="About a chart" content="How to read it" /></InfoPopupsOff>
      </>,
    );
    expect(screen.queryByTestId('info-mark')).not.toBeInTheDocument();
    fireEvent.pointerEnter(screen.getByText('Plain value').parentElement!, MOUSE);
    fireEvent.pointerEnter(screen.getByText('Efficiency value').parentElement!, MOUSE);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('InfoTip opens from its icon without reaching a sortable header behind it', () => {
    const sort = vi.fn();
    render(<div onClick={sort}>Drain <InfoTip label="About Drain" content="Energy lost while parked" /></div>);
    tap(screen.getByRole('button', { name: 'About Drain' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Energy lost while parked');
    expect(sort).not.toHaveBeenCalled();
  });
});
