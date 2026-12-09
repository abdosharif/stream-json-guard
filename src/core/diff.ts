import type { FieldMap, JsonPatchOp } from '../types.js';
import { joinArrayPath, joinJsonPointer, joinObjectPath } from './path.js';

export interface DiffComputation {
  patches: JsonPatchOp[];
  changedPaths: string[];
  completedFields: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compute RFC 6902-inspired JSON patches, changed canonical paths,
 * and newly completed paths between two consecutive snapshots.
 */
export function computeSnapshotDiff(
  prevHasValue: boolean,
  prevData: unknown,
  prevFields: FieldMap,
  nextHasValue: boolean,
  nextData: unknown,
  nextFields: FieldMap,
): DiffComputation {
  const patches: JsonPatchOp[] = [];
  const changedPathsSet = new Set<string>();
  const completedFields: string[] = [];

  for (const [path, state] of Object.entries(nextFields)) {
    if (state === 'complete' && prevFields[path] !== 'complete') {
      completedFields.push(path);
    }
  }

  if (!prevHasValue && !nextHasValue) {
    return { patches, changedPaths: [], completedFields };
  }

  if (!prevHasValue && nextHasValue) {
    patches.push({ op: 'add', path: '', value: nextData });
    collectAllPaths(nextData, '', changedPathsSet);
    return {
      patches,
      changedPaths: Array.from(changedPathsSet),
      completedFields,
    };
  }

  if (prevHasValue && !nextHasValue) {
    patches.push({ op: 'remove', path: '' });
    changedPathsSet.add('');
    return {
      patches,
      changedPaths: Array.from(changedPathsSet),
      completedFields,
    };
  }

  diffValues(prevData, nextData, '', '', patches, changedPathsSet);

  return {
    patches,
    changedPaths: Array.from(changedPathsSet),
    completedFields,
  };
}

function collectAllPaths(
  value: unknown,
  canonicalPath: string,
  out: Set<string>,
): void {
  out.add(canonicalPath);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectAllPaths(value[i], joinArrayPath(canonicalPath, i), out);
    }
  } else if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      collectAllPaths(child, joinObjectPath(canonicalPath, key), out);
    }
  }
}

function diffValues(
  prev: unknown,
  next: unknown,
  canonicalPath: string,
  pointerPath: string,
  patches: JsonPatchOp[],
  changedPaths: Set<string>,
): void {
  if (Object.is(prev, next)) {
    return;
  }

  if (Array.isArray(prev) && Array.isArray(next)) {
    const minLen = Math.min(prev.length, next.length);
    for (let i = 0; i < minLen; i++) {
      diffValues(
        prev[i],
        next[i],
        joinArrayPath(canonicalPath, i),
        joinJsonPointer(pointerPath, i),
        patches,
        changedPaths,
      );
    }
    for (let i = minLen; i < next.length; i++) {
      const childCanonical = joinArrayPath(canonicalPath, i);
      const childPointer = joinJsonPointer(pointerPath, i);
      patches.push({ op: 'add', path: childPointer, value: next[i] });
      collectAllPaths(next[i], childCanonical, changedPaths);
    }
    for (let i = prev.length - 1; i >= minLen; i--) {
      patches.push({
        op: 'remove',
        path: joinJsonPointer(pointerPath, i),
      });
      changedPaths.add(joinArrayPath(canonicalPath, i));
    }
    return;
  }

  if (isPlainObject(prev) && isPlainObject(next)) {
    for (const key of Object.keys(prev)) {
      if (!(key in next)) {
        patches.push({
          op: 'remove',
          path: joinJsonPointer(pointerPath, key),
        });
        changedPaths.add(joinObjectPath(canonicalPath, key));
      }
    }
    for (const key of Object.keys(next)) {
      const childCanonical = joinObjectPath(canonicalPath, key);
      const childPointer = joinJsonPointer(pointerPath, key);
      if (!(key in prev)) {
        patches.push({
          op: 'add',
          path: childPointer,
          value: next[key],
        });
        collectAllPaths(next[key], childCanonical, changedPaths);
      } else {
        diffValues(
          prev[key],
          next[key],
          childCanonical,
          childPointer,
          patches,
          changedPaths,
        );
      }
    }
    return;
  }

  patches.push({ op: 'replace', path: pointerPath, value: next });
  collectAllPaths(next, canonicalPath, changedPaths);
}
