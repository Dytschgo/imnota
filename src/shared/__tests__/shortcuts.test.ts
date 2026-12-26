import { describe, expect, it } from 'vitest';
import {
  SHORTCUT_ACTIONS,
  describeCommonShortcut,
  findShortcutConflicts,
  formatShortcut,
  getDefaultShortcut,
  getDefaultShortcuts,
  isReservedShortcut,
  keyboardEventToShortcut,
  normalizeShortcut,
  resolveShortcutBindings,
  shortcutMatchesEvent,
  shouldIgnoreShortcutEvent,
  validateShortcut,
} from '../shortcuts';

describe('shortcut normalization', () => {
  it('normalizes aliases and platform modifiers', () => {
    expect(normalizeShortcut('cmd + shift + c', 'mac')).toBe('Meta+Shift+C');
    expect(normalizeShortcut('mod+shift+c', 'windows')).toBe('Ctrl+Shift+C');
    expect(normalizeShortcut('option + down', 'mac')).toBe('Alt+ArrowDown');
    expect(normalizeShortcut('Ctrl+A+B', 'windows')).toBeNull();
  });

  it('creates platform-aware defaults and resets overrides', () => {
    expect(getDefaultShortcuts('mac')['edit.deleteAnnotation']).toBe('Backspace');
    expect(getDefaultShortcuts('windows')['edit.deleteAnnotation']).toBe('Delete');
    expect(
      resolveShortcutBindings({ 'edit.deleteAnnotation': null }, 'mac')['edit.deleteAnnotation'],
    ).toBeNull();
    expect(resolveShortcutBindings({ 'edit.deleteAnnotation': 'X' }, 'mac')['edit.deleteAnnotation']).toBe(
      'X',
    );
    expect(getDefaultShortcuts('mac')['prompt.copy']).toBe('Meta+Shift+C');
    expect(getDefaultShortcuts('windows')['prompt.copy']).toBe('Ctrl+Shift+C');
    expect(resolveShortcutBindings({ 'tool.text': 'x', 'tool.arrow': null }, 'windows')).toMatchObject({
      'tool.text': 'X',
      'tool.arrow': null,
      'canvas.fit': '0',
      'edit.save': 'Ctrl+S',
    });
  });

  it('detects conflicts and explains reserved combinations', () => {
    const bindings = getDefaultShortcuts('windows');
    bindings['tool.arrow'] = 'T';
    expect(findShortcutConflicts(bindings)).toEqual([
      { binding: 'T', actionIds: ['tool.text', 'tool.arrow'] },
    ]);
    expect(validateShortcut('tool.arrow', 'T', bindings, 'windows')).toMatchObject({ kind: 'conflict' });
    expect(isReservedShortcut('Alt+F4', 'windows')).toBe(true);
    expect(isReservedShortcut('option+cmd+escape', 'mac')).toBe(true);
    expect(validateShortcut('tool.arrow', 'Alt+F4', bindings, 'windows')).toMatchObject({ kind: 'reserved' });
  });

  it('explains common operating-system and app combinations without blocking them', () => {
    expect(describeCommonShortcut('ctrl+shift+s', 'windows')).toContain('Ctrl + Shift + S is also used by');
    expect(describeCommonShortcut('cmd+shift+5', 'mac')).toContain('⌘⇧5 is also used by');
    expect(describeCommonShortcut('Ctrl+Shift+5', 'windows')).toBeNull();
    expect(
      validateShortcut('capture.region', 'Ctrl+Shift+S', getDefaultShortcuts('windows'), 'windows'),
    ).toBeNull();
    expect(getDefaultShortcut('capture.region', 'windows')).toBe('Ctrl+Shift+5');
    expect(getDefaultShortcut('capture.region', 'mac')).toBe('Ctrl+Shift+5');
    expect(getDefaultShortcut('capture.repeatLastRegion', 'windows')).toBe('Ctrl+Shift+6');
    expect(getDefaultShortcut('capture.repeatLastRegion', 'mac')).toBe('Meta+Shift+6');
  });

  it('formats compact macOS labels', () => {
    expect(formatShortcut('Meta+Shift+C', 'mac')).toBe('⌘⇧C');
    expect(formatShortcut('Ctrl+Shift+C', 'windows')).toBe('Ctrl + Shift + C');
  });

  it('preserves explicit capture overrides and cleared bindings when the Mac default changes', () => {
    expect(resolveShortcutBindings({ 'capture.region': 'Meta+Shift+5' }, 'mac')['capture.region']).toBe(
      'Meta+Shift+5',
    );
    expect(resolveShortcutBindings({ 'capture.region': null }, 'mac')['capture.region']).toBeNull();
    expect(formatShortcut(getDefaultShortcut('capture.region', 'mac')!, 'mac')).toBe('⌃⇧5');
  });

  it.each(['windows', 'mac', 'linux'] as const)('ships defaults on %s that bind every action once', (os) => {
    const defaults = getDefaultShortcuts(os);
    expect(findShortcutConflicts(defaults)).toEqual([]);
    for (const action of SHORTCUT_ACTIONS) {
      expect(defaults[action.id], action.id).toBeTruthy();
      expect(isReservedShortcut(defaults[action.id]!, os), action.id).toBe(false);
    }
  });

  it('gives the newer actions platform-aware defaults', () => {
    expect(isReservedShortcut('Ctrl+=', 'windows')).toBe(true);
    expect(isReservedShortcut('Meta+-', 'mac')).toBe(true);
    expect(isReservedShortcut('Ctrl+0', 'linux')).toBe(true);
    expect(getDefaultShortcuts('windows')).toMatchObject({
      'tool.redact': 'M',
      'tool.crop': 'C',
      'tool.freehand': 'P',
      'tool.ellipse': 'O',
      'canvas.zoomIn': '=',
      'canvas.zoomOut': '-',
      'item.duplicate': 'Ctrl+D',
      'item.delete': 'Ctrl+Delete',
      'navigation.settings': 'Ctrl+,',
    });
    expect(getDefaultShortcuts('mac')).toMatchObject({
      'item.duplicate': 'Meta+D',
      'item.delete': 'Meta+Backspace',
      'navigation.settings': 'Meta+,',
    });
    expect(
      keyboardEventToShortcut(
        { key: ',', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        'windows',
      ),
    ).toBe('Ctrl+,');
  });

  it('keeps stored bindings from older versions and leaves a colliding new default unbound', () => {
    // Saved before Redact (M) and Duplicate (Ctrl+D) existed.
    const stored = { 'tool.text': 'M', 'prompt.copy': 'Ctrl+D', 'tool.arrow': null };
    const resolved = resolveShortcutBindings(stored, 'windows');
    expect(resolved).toMatchObject({
      'tool.text': 'M',
      'tool.redact': null,
      'prompt.copy': 'Ctrl+D',
      'item.duplicate': null,
      'tool.arrow': null,
      'tool.crop': 'C',
      'navigation.back': 'Alt+ArrowLeft',
    });
    expect(findShortcutConflicts(resolved)).toEqual([]);
    // Two stored bindings that collide are still reported rather than silently resolved.
    expect(
      findShortcutConflicts(resolveShortcutBindings({ 'tool.text': 'M', 'tool.redact': 'M' }, 'windows')),
    ).toEqual([{ binding: 'M', actionIds: ['tool.text', 'tool.redact'] }]);
  });

  it('lets rail reorder keys share a combination with a global action but not with each other', () => {
    const defaults = getDefaultShortcuts('windows');
    expect(defaults['item.moveUp']).toBe(defaults['screenshot.previous']);
    // "Reset defaults" in an older version stored the global binding explicitly.
    expect(resolveShortcutBindings({ 'screenshot.previous': 'Alt+ArrowUp' }, 'windows')['item.moveUp']).toBe(
      'Alt+ArrowUp',
    );
    expect(validateShortcut('item.moveUp', 'Alt+ArrowUp', defaults, 'windows')).toBeNull();
    expect(validateShortcut('item.moveUp', 'Alt+ArrowDown', defaults, 'windows')).toMatchObject({
      kind: 'conflict',
      conflictingActionId: 'item.moveDown',
    });
    expect(validateShortcut('screenshot.next', 'Alt+ArrowUp', defaults, 'windows')).toMatchObject({
      conflictingActionId: 'screenshot.previous',
    });
  });
});

describe('shortcut runtime matching', () => {
  it('matches normalized keyboard events', () => {
    const event = { key: 'c', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true };
    expect(keyboardEventToShortcut(event, 'windows')).toBe('Ctrl+Shift+C');
    expect(shortcutMatchesEvent(event, 'Ctrl+Shift+C', 'windows')).toBe(true);
  });

  it('uses Digit codes for shifted top-row numbers from real keyboard events', () => {
    const collections = new KeyboardEvent('keydown', {
      key: '!',
      code: 'Digit1',
      ctrlKey: true,
      shiftKey: true,
    });
    const inspector = new KeyboardEvent('keydown', {
      key: '@',
      code: 'Digit2',
      metaKey: true,
      shiftKey: true,
    });

    expect(keyboardEventToShortcut(collections, 'windows')).toBe('Ctrl+Shift+1');
    expect(shortcutMatchesEvent(collections, 'Ctrl+Shift+1', 'windows')).toBe(true);
    expect(keyboardEventToShortcut(inspector, 'mac')).toBe('Meta+Shift+2');
    expect(shortcutMatchesEvent(inspector, 'Meta+Shift+2', 'mac')).toBe(true);
  });

  it('continues to use layout-aware key values for letters', () => {
    const letter = new KeyboardEvent('keydown', { key: 'z', code: 'KeyY', ctrlKey: true });
    expect(keyboardEventToShortcut(letter, 'windows')).toBe('Ctrl+Z');
  });

  it.each(['isComposing', 'repeat'] as const)('ignores %s outside editable fields', (flag) => {
    const target = document.createElement('div');
    const event = new KeyboardEvent('keydown', { key: 't', [flag]: true });
    Object.defineProperty(event, 'target', { value: target });
    expect(shouldIgnoreShortcutEvent(event)).toBe(true);
    const ordinary = new KeyboardEvent('keydown', { key: 't' });
    Object.defineProperty(ordinary, 'target', { value: target });
    expect(shouldIgnoreShortcutEvent(ordinary)).toBe(false);
  });

  it('ignores typing, dialogs, and reserved bindings', () => {
    const input = document.createElement('input');
    const typingEvent = new KeyboardEvent('keydown', { key: 't' });
    input.dispatchEvent(typingEvent);
    Object.defineProperty(typingEvent, 'target', { value: input });
    expect(shouldIgnoreShortcutEvent(typingEvent)).toBe(true);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    dialog.append(button);
    const dialogEvent = new KeyboardEvent('keydown', { key: 't' });
    Object.defineProperty(dialogEvent, 'target', { value: button });
    expect(shouldIgnoreShortcutEvent(dialogEvent)).toBe(true);

    expect(
      shortcutMatchesEvent(
        { key: 'F4', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
        'Alt+F4',
        'windows',
      ),
    ).toBe(false);
  });
});
