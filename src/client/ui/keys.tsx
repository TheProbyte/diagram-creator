// Keyboard helpers and the "Keyboard shortcuts" window.
import { useEffect, useRef } from 'react';
import { Modal, mountDialog } from './dialogs';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl+';

export function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
}
/** A dialog, menu or full-screen picture is open, so page shortcuts should wait. */
export const isCovered = () => !!document.querySelector('.modal-backdrop:not(.leaving), .lightbox, .menu:not(.leaving)');

/** Single-key shortcuts for a page, e.g. `{ n: startNew, '/': focusSearch }`. */
export function useKeys(keys: Record<string, () => void>) {
  const now = useRef(keys);
  now.current = keys;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || isCovered()) return;
      const fn = now.current[e.key.toLowerCase()];
      if (fn) { e.preventDefault(); fn(); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
}

const LIST: [string, [string, string][]][] = [
  ['Tools', [['V', 'Select and move'], ['H', 'Move the map (or hold Space)'], ['M', 'Measuring tape'], ['W', 'Make rows'], ['A', 'Fill an area'], ['G', 'Check walking space']]],
  ['Add', [['T', 'Text'], ['R', 'Rectangle'], ['C', 'Circle'], ['L', 'Line'], ['E', 'Arrow'], ['Shift+E', 'Curved arrow'], ['/', 'Find furniture']]],
  ['View', [['Z', 'Zoom in'], ['Shift+Z', 'Zoom out'], ['F', 'Fit the whole room'], ['S', 'Snapping on or off']]],
  ['Select several', [['Drag a box', 'Everything it touches'], ['Shift+click', 'Add or take away one'], [`${MOD}A`, 'Select all']]],
  ['Selected items', [['Arrow keys', 'Nudge (Shift: farther)'], ['Shift+drag', 'Move in a straight line'], ['Alt+drag', 'Drag out a copy'], [`${MOD}D`, 'Duplicate'], ['Q', 'Turn a quarter turn'], [`${MOD}G`, 'Group or ungroup'], ['K', 'Lock in place'], ['Del', 'Delete'], ['Shift+]', 'Bring forward one layer'], ['Shift+[', 'Send back one layer'], ['Esc', 'Deselect']]],
  ['Everything else', [[`${MOD}Z`, 'Undo'], [`${MOD}Shift+Z`, 'Redo'], [`${MOD}C, ${MOD}V`, 'Copy, paste'], [`${MOD}S`, 'Save now'], [`${MOD}P`, 'Download or print']]],
  ['My Diagrams', [['N', 'Start a new diagram'], ['/', 'Search'], ['?', 'Show this list']]],
];

export function openShortcuts() {
  void mountDialog<void>((done) => (
    <Modal title="Keyboard shortcuts" width={780} onClose={() => done()}>
      <p className="muted small">You never need these, they're just quicker. Right-clicking almost anything shows what you can do with it, too.</p>
      <div className="keys">
        {LIST.map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>{rows.map(([k, what]) => <div key={k}><dt>{what}</dt><dd><kbd>{k}</kbd></dd></div>)}</dl>
          </section>
        ))}
      </div>
    </Modal>
  ));
}
