/**
 * Addendum 23, Stage 3.5: pure new-id-detection helper shared by the
 * notification hook. An item present on the very FIRST successful load must
 * never trigger a notification — only ids that appear AFTER that point do.
 * Kept as a standalone pure function (no React) so it can be unit-tested in
 * isolation from the hook/polling/realtime plumbing around it.
 */
export interface DetectionState {
  seen: Set<string>;
  initialized: boolean;
}

export function createDetectionState(): DetectionState {
  return { seen: new Set(), initialized: false };
}

/**
 * Given the latest full list of ids, returns the ids that are newly arrived
 * since the last call, and mutates `state` in place to record them as seen.
 * The FIRST call for a given `state` only initializes the seen-set (marks
 * every id as already-seen) and returns an empty array — never treating the
 * initial load's own items as "new".
 */
export function detectNewIds(state: DetectionState, currentIds: string[]): string[] {
  if (!state.initialized) {
    state.initialized = true;
    for (const id of currentIds) state.seen.add(id);
    return [];
  }
  const newIds: string[] = [];
  for (const id of currentIds) {
    if (!state.seen.has(id)) {
      state.seen.add(id);
      newIds.push(id);
    }
  }
  return newIds;
}
