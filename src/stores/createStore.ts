import { useCallback, useRef, useSyncExternalStore } from 'react';

export type StoreUpdater<T> = Partial<T> | ((prev: T) => T);

export interface Store<T> {
  getState: () => T;
  setState: (updater: StoreUpdater<T>) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<T>(initialState: T): Store<T> {
  let state = initialState;
  const listeners = new Set<() => void>();

  return {
    getState: () => state,
    setState: (updater) => {
      const next = typeof updater === 'function' ? updater(state) : { ...state, ...updater };
      if (Object.is(next, state)) return;
      state = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false;
    }
  }
  return true;
}

export function useStoreSelector<TState, TSelected>(
  store: Store<TState>,
  selector: (state: TState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  const cachedRef = useRef<{
    hasValue: boolean;
    state: TState;
    selector: (state: TState) => TSelected;
    selected: TSelected;
  }>({
    hasValue: false,
    state: undefined as unknown as TState,
    selector,
    selected: undefined as unknown as TSelected,
  });

  const getSnapshot = useCallback(() => {
    const nextState = store.getState();
    if (
      cachedRef.current.hasValue &&
      Object.is(cachedRef.current.state, nextState) &&
      Object.is(cachedRef.current.selector, selector)
    ) {
      return cachedRef.current.selected;
    }
    const nextSelected = selector(nextState);
    if (cachedRef.current.hasValue && isEqual(cachedRef.current.selected, nextSelected)) {
      cachedRef.current.state = nextState;
      cachedRef.current.selector = selector;
      return cachedRef.current.selected;
    }
    cachedRef.current = {
      hasValue: true,
      state: nextState,
      selector,
      selected: nextSelected,
    };
    return nextSelected;
  }, [store, selector, isEqual]);

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
