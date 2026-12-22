// Tiny history-based router (no dependency needed for four pages).
import { useEffect, useLayoutEffect, useState } from 'react';
import { ROOMS_BY_ID } from '../shared/locations';

const here = () => location.pathname + location.search;
const isEditor = (path: string) => /^\/(d|new)\/[\w-]+/.test(path);
const scrolled = new Map<string, number>(); // how far down each list was when it was left
let restore: string | null = null;

export function navigate(to: string, replace = false) {
  if (to === here()) return;
  // Each page remembers the one it was opened from. Going from diagram to diagram (a copy) keeps the first one.
  const from: string | undefined = replace || (isEditor(here()) && isEditor(to)) ? history.state?.from : here();
  scrolled.set(here(), window.scrollY);
  history[replace ? 'replaceState' : 'pushState'](from ? { from } : null, '', to);
  window.dispatchEvent(new Event('np:navigate'));
}

/** Back to the page this one was opened from, at the same place in it. */
export function goBack(fallback: string) {
  const to: string = history.state?.from ?? fallback;
  restore = to;
  navigate(to);
}

/** The list a room is chosen from. A diagram opened from its own address belongs to My Diagrams. */
export function roomList(roomId: string, isNew: boolean): string {
  const parents = ROOMS_BY_ID.get(roomId)?.pathIds;
  return isNew && parents?.length ? `/new?at=${parents[parents.length - 1]}` : '/';
}

/** For lists: once there is something to scroll, go back to where they were. */
export function useScrollBack(ready: boolean) {
  const at = here();
  useLayoutEffect(() => {
    if (!ready) return;
    window.scrollTo(0, restore === at ? scrolled.get(at) ?? 0 : 0);
    restore = null;
  }, [ready, at]);
}

export function useLocation() {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  useEffect(() => {
    const update = () => setLoc({ path: location.pathname, search: location.search });
    window.addEventListener('popstate', update);
    window.addEventListener('np:navigate', update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('np:navigate', update);
    };
  }, []);
  return loc;
}

/** Lets a page block navigation (e.g. while saving). Return a message to warn. */
let guard: (() => string | null) | null = null;
export function setNavigationGuard(g: (() => string | null) | null) { guard = g; }
export function checkNavigationGuard(): string | null { return guard ? guard() : null; }
