import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TOAST_ACTION_MS, TOAST_STATUS_MS, useToast } from './useToast';

function Fixture({ project }: { project?: string }) {
  const { showToast, notification } = useToast(project, false);
  return (
    <>
      <button onClick={() => showToast('Deleted', { label: 'Undo', run: () => showToast('Restored') })}>
        Delete
      </button>
      {notification}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('keeps Undo available until both the pointer and keyboard leave', () => {
  vi.useFakeTimers();
  render(<Fixture />);
  fireEvent.click(screen.getByText('Delete'));
  const undo = screen.getByText('Undo');
  fireEvent.mouseOver(undo);
  fireEvent.focus(undo);
  fireEvent.mouseOut(undo);
  act(() => vi.advanceTimersByTime(TOAST_ACTION_MS));
  expect(undo).toBeVisible();
  fireEvent.blur(undo);
  act(() => vi.advanceTimersByTime(TOAST_ACTION_MS));
  expect(undo).not.toBeInTheDocument();
});

it('keeps the confirmation created by an action until its own deadline', () => {
  vi.useFakeTimers();
  render(<Fixture />);
  fireEvent.click(screen.getByText('Delete'));
  fireEvent.click(screen.getByText('Undo'));
  act(() => vi.advanceTimersByTime(TOAST_STATUS_MS - 1));
  expect(screen.getByRole('status')).toHaveTextContent('Restored');
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('removes an action when switching projects', () => {
  const { rerender } = render(<Fixture />);
  fireEvent.click(screen.getByText('Delete'));
  expect(screen.getByText('Undo')).toBeVisible();
  rerender(<Fixture project="/different" />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('expires an untouched action toast on its initial deadline', () => {
  vi.useFakeTimers();
  render(<Fixture />);
  fireEvent.click(screen.getByText('Delete'));
  act(() => vi.advanceTimersByTime(TOAST_ACTION_MS - 1));
  expect(screen.getByText('Undo')).toBeVisible();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
