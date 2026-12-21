// Tiny history-based router (no dependency needed for four pages).
import { useEffect, useState } from 'react';

export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  window.dispatchEvent(new Event('np:navigate'));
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
