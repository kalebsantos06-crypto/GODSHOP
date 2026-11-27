/**
 * Safe fetch helper that validates response status and Content-Type,
 * preventing HTML parse errors (Unexpected token '<') on static hosting (e.g. Cloudflare Pages)
 * and gracefully recovering from transient network hiccups.
 */
export async function safeFetchJson<T>(
  url: string,
  options?: RequestInit,
  fallbackData?: T,
  timeoutMs = 7000
): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallbackData as T;
  }

  const method = (options?.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' || method === 'HEAD' ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = !options?.signal ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const res = await fetch(url, {
        ...options,
        signal: options?.signal ?? controller?.signal,
      });

      if (timeoutId) clearTimeout(timeoutId);

      if (!res.ok) {
        if (attempt < maxAttempts - 1 && (res.status >= 500 || res.status === 429)) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return fallbackData as T;
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return fallbackData as T;
      }

      return (await res.json()) as T;
    } catch {
      if (timeoutId) clearTimeout(timeoutId);
      if (attempt < maxAttempts - 1 && !options?.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      return fallbackData as T;
    }
  }

  return fallbackData as T;
}
