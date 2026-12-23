// The right-click menu for anywhere that doesn't have its own.
import type { User } from '../../shared/types';
import { navigate } from '../router';
import { currentTheme, toggleTheme } from '../theme';
import { showMenu, type MenuEntry } from './dialogs';
import { isTyping, openShortcuts } from './keys';
import { touchOnly } from './touch';
import { openReport } from './ReportDialog';
import { startTour } from './tour';

type AnyMouse = Pick<MouseEvent, 'target' | 'defaultPrevented'>;

/** Leave the browser's own menu alone in text boxes, on selected words, and on the setup sheet picture (Save image as…). */
export function keepsOwnMenu(e: AnyMouse) {
  const el = e.target as HTMLElement;
  return isTyping(el) || !!el.closest?.('.preview-modal img, .lightbox') || !!getSelection()?.toString().trim();
}
/** For page-level menus: has something more specific already handled this right-click? */
export const menuTaken = (e: AnyMouse) => e.defaultPrevented || keepsOwnMenu(e) || !!(e.target as HTMLElement).closest('.modal-backdrop, .menu');

export function settingsItems(): MenuEntry[] {
  const dark = currentTheme() === 'dark';
  return [
    { label: 'Tutorial', icon: 'help', onSelect: startTour },
    { label: dark ? 'Light mode' : 'Dark mode', icon: dark ? 'sun' : 'moon', onSelect: toggleTheme },
    ...(touchOnly() ? [] : [{ label: 'Keyboard shortcuts', icon: 'keyboard' as const, shortcut: '?', onSelect: openShortcuts }]),
  ];
}

export function siteItems(user: User): MenuEntry[] {
  const go = (label: string, icon: 'home' | 'plus' | 'trash' | 'users' | 'flag', to: string, shortcut?: string): MenuEntry[] =>
    location.pathname === to ? [] : [{ label, icon, shortcut, onSelect: () => navigate(to) }];
  return [
    ...go('My Diagrams', 'home', '/'),
    ...go('New diagram', 'plus', '/new', location.pathname === '/' ? 'N' : undefined),
    ...go('Recently Deleted', 'trash', '/deleted'),
    ...(user.role === 'manager' ? ['divider' as const, ...go('People', 'users', '/people'), ...go('Reports', 'flag', '/reports')] : []),
    'divider',
    ...settingsItems(),
    { label: 'Send a report…', icon: 'flag', onSelect: () => openReport() },
  ];
}

/** Right-click on anything that nothing else claimed. */
export function onAnyRightClick(e: MouseEvent, user: User) {
  if (e.defaultPrevented || keepsOwnMenu(e)) return;
  e.preventDefault();
  const el = e.target as HTMLElement;
  if (el.closest('.menu, .toast-host')) return;
  const dialog = el.closest('.modal-backdrop');
  if (dialog) {
    const x = dialog.querySelector<HTMLElement>('.modal-head .icon-btn');
    if (x) showMenu(e.clientX, e.clientY, [{ label: 'Close this window', icon: 'close', shortcut: 'Esc', onSelect: () => x.click() }]);
    return;
  }
  showMenu(e.clientX, e.clientY, siteItems(user));
}
