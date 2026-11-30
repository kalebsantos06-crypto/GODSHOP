import { useEffect, useState } from 'react';

/**
 * Debounces rapidly changing values (such as search inputs) without delaying UI echo.
 * Default delay: 250ms.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = 250): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
