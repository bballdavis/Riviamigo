import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { moveItem, ReorderableList } from './ReorderableList';
import { autoScrollStep, slotOffset, targetIndex } from './reorderGeometry';

const PAGES = ['Overview', 'Battery', 'Charging', 'Trips'];
const onMove = vi.fn();

function Harness({ disabled = false, moveButtons = false, labels = PAGES }) {
  const [items, setItems] = React.useState(() => labels.map((label) => ({ id: label, label })));
  React.useEffect(() => { setItems(labels.map((label) => ({ id: label, label }))); }, [labels]);
  return (
    <>
      <ReorderableList
        items={items}
        disabled={disabled}
        moveButtons={moveButtons}
        onMove={(from, to) => { onMove(from, to); setItems((current) => moveItem(current, from, to)); }}
        renderContent={(item) => <span>{item.label}</span>}
        renderTrailing={(item) => <button type="button" role="switch" aria-checked="true" aria-label={`Show ${item.label}`} />}
      />
      <button type="button">Elsewhere</button>
    </>
  );
}

const order = () => screen.getAllByRole('listitem').map((row) => row.textContent);
const grip = (label: string) => screen.getByRole('button', { name: `Reorder ${label}` });
const said = (text: string) => expect(screen.getByText(text)).toHaveAttribute('aria-live', 'polite');
const lifted = () => document.querySelector('[data-lifted]');

/** jsdom lays nothing out: give every row 50px, one under the next. */
function layOut() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = this.tagName === 'LI' ? Array.from(this.parentElement!.children).indexOf(this) : 0;
    const height = this.tagName === 'LI' ? 50 : 200;
    const top = 300 + index * 50;
    return { top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) };
  });
}

const finger = { pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch' };
const mouse = { ...finger, pointerType: 'mouse' };
const press = (target: Element, clientY: number, pointer = mouse) => fireEvent.pointerDown(target, { ...pointer, clientX: 20, clientY });
const moveTo = (clientY: number, pointer = mouse, more: object = {}) =>
  fireEvent.pointerMove(window, { ...pointer, buttons: 1, clientX: 20, clientY, ...more });
const lift = (clientY: number, pointer = mouse) => fireEvent.pointerUp(window, { ...pointer, clientX: 20, clientY });

afterEach(() => { onMove.mockReset(); vi.restoreAllMocks(); });

describe('ReorderableList by keyboard', () => {
  it('picks up, moves and drops with one onMove, keeping focus on the grip', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(grip('Trips')).toHaveAccessibleDescription(/Press Space or Enter to pick up/);
    grip('Trips').focus();

    await user.keyboard('{Enter}');
    said('Picked up Trips, position 4 of 4.');
    await user.keyboard('{ArrowUp}{ArrowUp}');
    said('Trips moved to position 2 of 4.');
    expect(onMove).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown} ');
    said('Trips dropped at position 3 of 4.');

    expect(onMove.mock.calls).toEqual([[3, 2]]);
    expect(order()).toEqual(['Overview', 'Battery', 'Trips', 'Charging']);
    expect(grip('Trips')).toHaveFocus();
    expect(lifted()).toBeNull();
  });

  it('goes to both ends with Home and End, and stops there', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    grip('Battery').focus();
    await user.keyboard(' {End}{ArrowDown}');
    said('Battery moved to position 4 of 4.');
    await user.keyboard('{Home}{ArrowUp}{Enter}');
    expect(onMove.mock.calls).toEqual([[1, 0]]);
    expect(order()[0]).toBe('Battery');
    expect(grip('Battery')).toHaveFocus();
  });

  it('changes nothing when cancelled with Escape, Tab or by leaving', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    grip('Trips').focus();
    await user.keyboard('{Enter}{Home}{Escape}');
    said('Move cancelled. Trips is at position 4 of 4.');
    expect(grip('Trips')).toHaveFocus();

    await user.keyboard('{Enter}{Home}{Tab}');
    expect(lifted()).toBeNull();

    grip('Trips').focus();
    await user.keyboard('{Enter}{Home}');
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
    expect(lifted()).toBeNull();

    grip('Trips').focus();
    await user.keyboard('{Enter}{Home}');
    fireEvent.pointerDown(document.body);
    expect(lifted()).toBeNull();

    expect(onMove).not.toHaveBeenCalled();
    expect(order()).toEqual(PAGES);
  });

  it('leaves the arrow keys alone until a row is picked up', () => {
    render(<Harness />);
    expect(fireEvent.keyDown(grip('Trips'), { key: 'ArrowUp' })).toBe(true);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('can be done by activating grips alone, as a screen reader or switch does', () => {
    render(<Harness />);
    fireEvent.click(grip('Trips'));
    fireEvent.click(screen.getByRole('button', { name: 'Move Trips to position 2 of 4' }));
    said('Trips dropped at position 2 of 4.');
    expect(onMove.mock.calls).toEqual([[3, 1]]);
    expect(order()).toEqual(['Overview', 'Trips', 'Battery', 'Charging']);
    expect(grip('Trips')).toHaveFocus();
  });
});

describe('ReorderableList by pointer', () => {
  it('calls onMove once, on drop, for a finger on the grip', () => {
    layOut();
    render(<Harness />);
    press(grip('Trips'), 475, finger);
    moveTo(420, finger);
    moveTo(380, finger);
    moveTo(310, finger);
    expect(onMove).not.toHaveBeenCalled();
    expect(lifted()).toHaveTextContent('Trips');
    said('Trips moved to position 1 of 4.');
    lift(310, finger);
    expect(onMove.mock.calls).toEqual([[3, 0]]);
    expect(order()).toEqual(['Trips', 'Overview', 'Battery', 'Charging']);
    // The click a browser sends after a drag does not pick the row up again.
    fireEvent.click(grip('Trips'), { detail: 1 });
    expect(lifted()).toBeNull();
  });

  it('drags a whole row with a mouse, but not a finger or a control in it', () => {
    layOut();
    render(<Harness />);
    for (const [target, pointer] of [[screen.getByText('Battery'), finger], [screen.getByRole('switch', { name: 'Show Battery' }), mouse]] as const) {
      press(target, 375, pointer);
      moveTo(480, pointer);
      expect(lifted()).toBeNull();
      lift(480, pointer);
    }
    press(screen.getByText('Battery'), 375);
    moveTo(480);
    lift(480);
    expect(onMove.mock.calls).toEqual([[1, 3]]);
  });

  it('lets a drag take over from a picked-up row', () => {
    layOut();
    render(<Harness />);
    fireEvent.click(grip('Trips'));
    press(screen.getByText('Overview'), 325);
    moveTo(430);
    expect(lifted()).toHaveTextContent('Overview');
    lift(430);
    expect(onMove.mock.calls).toEqual([[0, 2]]);
  });

  it('drags a row from where the arrow keys left it, and one they pushed aside', () => {
    layOut();
    const view = render(<Harness />);
    const pickUpAndSend = () => {
      fireEvent.click(grip('Trips'));
      for (let step = 0; step < 3; step += 1) fireEvent.keyDown(grip('Trips'), { key: 'ArrowUp' });
    };
    // Trips is drawn first now; one row down from there is second place.
    pickUpAndSend();
    press(screen.getByText('Trips'), 325);
    moveTo(375);
    lift(375);
    expect(onMove.mock.calls).toEqual([[3, 1]]);
    view.unmount();

    // Battery is drawn third; two rows up from there is first place.
    onMove.mockReset();
    render(<Harness />);
    pickUpAndSend();
    press(screen.getByText('Battery'), 425);
    moveTo(325);
    lift(325);
    expect(onMove.mock.calls).toEqual([[1, 0]]);
  });

  it('puts the row back on Escape, on pointercancel and when the release is lost', () => {
    layOut();
    render(<Harness />);
    const aborts = [
      () => fireEvent.keyDown(window, { key: 'Escape' }),
      () => fireEvent.pointerCancel(window, finger),
      () => moveTo(320, mouse, { buttons: 0, button: -1 }),
    ];
    for (const abort of aborts) {
      press(grip('Trips'), 475);
      moveTo(320);
      abort();
      expect(lifted()).toBeNull();
      lift(320);
    }
    expect(onMove).not.toHaveBeenCalled();
    expect(order()).toEqual(PAGES);
  });

  it('ignores a second finger and the right button', () => {
    layOut();
    render(<Harness />);
    press(grip('Trips'), 475, { ...mouse, button: 2 });
    moveTo(320);
    expect(lifted()).toBeNull();

    press(grip('Trips'), 475, finger);
    moveTo(420, finger);
    const second = { ...finger, pointerId: 2, isPrimary: false };
    press(grip('Overview'), 325, second);
    moveTo(480, second);
    lift(480, second);
    expect(lifted()).toHaveTextContent('Trips');
    lift(420, finger);
    expect(onMove.mock.calls).toEqual([[3, 2]]);
  });

  it('cancels when the rows change or saving starts, and unmounts cleanly', () => {
    layOut();
    const removed = vi.spyOn(window, 'removeEventListener');
    const view = render(<Harness />);
    press(grip('Trips'), 475);
    moveTo(320);
    view.rerender(<Harness labels={['Overview', 'Battery', 'Trips']} />);
    expect(lifted()).toBeNull();
    said('Move cancelled. Trips is at position 3 of 3.');
    lift(320);
    // The click that ends the drag does not pick the row up.
    fireEvent.click(grip('Trips'), { detail: 1 });
    expect(lifted()).toBeNull();

    press(grip('Trips'), 425);
    moveTo(320);
    view.rerender(<Harness labels={['Overview', 'Battery', 'Trips']} disabled />);
    expect(lifted()).toBeNull();
    lift(320);
    expect(onMove).not.toHaveBeenCalled();

    view.rerender(<Harness />);
    press(grip('Trips'), 475);
    moveTo(320);
    removed.mockClear();
    expect(document.body.style.cursor).toBe('grabbing');
    view.unmount();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(removed.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel', 'keydown']));
  });

  it('does nothing while disabled', () => {
    layOut();
    render(<Harness disabled />);
    expect(grip('Trips')).toBeDisabled();
    press(screen.getByText('Trips'), 475);
    moveTo(320);
    expect(lifted()).toBeNull();
  });

  it('has up and down buttons only when asked', () => {
    const view = render(<Harness />);
    expect(screen.queryByRole('button', { name: /^Move .* (up|down)$/ })).not.toBeInTheDocument();
    view.unmount();
    render(<Harness moveButtons />);
    fireEvent.click(screen.getByRole('button', { name: 'Move Trips up' }));
    expect(onMove.mock.calls).toEqual([[3, 2]]);
  });
});

describe('reorder geometry', () => {
  const slots = [{ top: 0, height: 50 }, { top: 50, height: 70 }, { top: 120, height: 50 }];

  it('handles rows of different heights in both directions', () => {
    expect(targetIndex(slots, 0, 34)).toBe(0);
    expect(targetIndex(slots, 0, 36)).toBe(1);
    expect(targetIndex(slots, 0, 120)).toBe(2);
    expect(targetIndex(slots, 2, -36)).toBe(1);
    expect(targetIndex(slots, 2, -120)).toBe(0);
    expect(slotOffset(slots, 0, 2)).toBe(120);
    expect(slotOffset(slots, 2, 0)).toBe(-120);
  });

  it('scrolls only near an edge that has more of the list beyond it', () => {
    const screenBounds = { top: 0, bottom: 800 };
    expect(autoScrollStep(400, screenBounds, { top: -100, bottom: 900 })).toBe(0);
    expect(autoScrollStep(790, screenBounds, { top: 100, bottom: 900 })).toBeGreaterThan(0);
    expect(autoScrollStep(790, screenBounds, { top: 100, bottom: 600 })).toBe(0);
    expect(autoScrollStep(10, screenBounds, { top: -100, bottom: 600 })).toBeLessThan(0);
    expect(autoScrollStep(10, screenBounds, { top: 200, bottom: 600 })).toBe(0);
  });
});
