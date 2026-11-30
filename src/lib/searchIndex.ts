/**
 * Fast normalized text & digit indexing utilities for O(N) single-scan instant search.
 */

export function normalizeSearchText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function normalizeDigits(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\D/g, '');
}

export interface IndexedItem<T> {
  item: T;
  textIndex: string;
  digitsIndex: string;
}

export function buildSearchIndex<T>(
  items: T[],
  getTextFields: (item: T) => Array<unknown>,
  getDigitFields?: (item: T) => Array<unknown>
): IndexedItem<T>[] {
  const result: IndexedItem<T>[] = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const textFields = getTextFields(item);
    let textIndex = '';
    for (let j = 0; j < textFields.length; j++) {
      const norm = normalizeSearchText(textFields[j]);
      if (norm) textIndex += (textIndex ? ' ' : '') + norm;
    }

    let digitsIndex = '';
    if (getDigitFields) {
      const digitFields = getDigitFields(item);
      for (let j = 0; j < digitFields.length; j++) {
        const d = normalizeDigits(digitFields[j]);
        if (d) digitsIndex += (digitsIndex ? ' ' : '') + d;
      }
    }

    result[i] = { item, textIndex, digitsIndex };
  }
  return result;
}

export function filterIndexedItems<T>(indexed: IndexedItem<T>[], query: string): T[] {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) {
    return indexed.map((entry) => entry.item);
  }
  const digitQuery = normalizeDigits(query);
  const terms = normQuery.split(/\s+/).filter(Boolean);

  const matched: T[] = [];
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i];
    let textMatch = true;
    for (let t = 0; t < terms.length; t++) {
      if (!entry.textIndex.includes(terms[t])) {
        textMatch = false;
        break;
      }
    }
    const digitMatch = digitQuery.length > 0 && entry.digitsIndex.includes(digitQuery);
    if (textMatch || digitMatch) {
      matched.push(entry.item);
    }
  }
  return matched;
}
