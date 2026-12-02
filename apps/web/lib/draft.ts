/** The unsent draft survives the sign-in redirect (per-tab, never sent anywhere). */
export interface Draft {
  url: string;
  quantity: string;
  idempotencyKey: string;
}

const KEY = "analyzer:draft";

export function loadDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: Draft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage unavailable: the draft just won't persist */
  }
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export const newKey = () => crypto.randomUUID();
