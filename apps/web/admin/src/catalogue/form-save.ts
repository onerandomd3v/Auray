export type SaveAttempt<T, R> = { ok: true; draft: T; result: R } | { ok: false; draft: T; error: unknown };

export function hasDraftChanges<T>(draft: T, initialDraft: T): boolean {
  return JSON.stringify(draft) !== JSON.stringify(initialDraft);
}

export class SubmissionLock {
  #locked = false;

  tryAcquire(): boolean {
    if (this.#locked) return false;
    this.#locked = true;
    return true;
  }

  release(): void {
    this.#locked = false;
  }
}

export async function attemptSave<T, R>(draft: T, save: (value: T) => Promise<R>): Promise<SaveAttempt<T, R>> {
  try {
    return { ok: true, draft, result: await save(draft) };
  } catch (error) {
    return { ok: false, draft, error };
  }
}
