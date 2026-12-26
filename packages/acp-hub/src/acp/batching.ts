import type { SessionEvent } from '../events.js';
import { EventQueue } from './queue.js';

export interface BatchOptions {
  /** Coalesce window after the first delta of a burst. Default 10ms. */
  firstWindowMs?: number;
  /** Coalesce window for subsequent deltas. Default 100ms. */
  windowMs?: number;
  /**
   * When true, adjacent `message_delta` or `thought_delta` events (without
   * custom `meta`) inside a batch are concatenated into a single delta event.
   * Default false (preserves individual delta items).
   */
  coalesceDeltas?: boolean;
}

const DELTA_TYPES = new Set(['message_delta', 'thought_delta']);

function isDelta(event: SessionEvent): boolean {
  return DELTA_TYPES.has(event.type);
}

function finalizeBatch(events: SessionEvent[], coalesce: boolean): SessionEvent[] {
  if (!coalesce || events.length <= 1) return events;
  const merged: SessionEvent[] = [];
  for (const event of events) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      (event.type === 'message_delta' || event.type === 'thought_delta') &&
      prev.type === event.type &&
      prev.meta === undefined &&
      event.meta === undefined
    ) {
      merged[merged.length - 1] = { ...prev, text: prev.text + event.text };
    } else {
      merged.push(event);
    }
  }
  return merged;
}

/**
 * Coalesce streaming delta events into bounded batches — the downstream
 * push-half of the 10ms/100ms window scheme. Deltas arriving inside a
 * window are merged into one batch; non-delta events always flush pending
 * deltas first and are emitted as singletons (order preserved).
 *
 * Loss-free by construction: a background pump drains `source` into an
 * internal queue, and early consumer exit cleanly stops the source iterator.
 */
export function batchEvents(
  source: AsyncIterable<SessionEvent>,
  options: BatchOptions = {}
): AsyncIterable<SessionEvent[]> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<SessionEvent[]> {
      const queue = new EventQueue<SessionEvent>();
      const iterator = source[Symbol.asyncIterator]();
      let stopped = false;

      void (async () => {
        try {
          while (!stopped) {
            const next = await iterator.next();
            if (stopped || next.done) break;
            queue.push(next.value);
          }
          queue.close();
        } catch (error) {
          if (!stopped) queue.fail(error);
        }
      })();

      const stop = () => {
        if (stopped) return;
        stopped = true;
        queue.close();
        void iterator.return?.().catch(() => {});
      };

      return batchFromQueue(queue, options, stop);
    },
  };
}

async function* batchFromQueue(
  queue: EventQueue<SessionEvent>,
  options: BatchOptions,
  onStop: () => void
): AsyncGenerator<SessionEvent[]> {
  const firstWindowMs = options.firstWindowMs ?? 10;
  const windowMs = options.windowMs ?? 100;
  const coalesce = options.coalesceDeltas === true;
  let pending: SessionEvent[] = [];

  try {
    while (true) {
      const head = await queue.next();
      if (head.done) return;
      if (!isDelta(head.value)) {
        yield [head.value];
        continue;
      }
      pending = [head.value];
      while (true) {
        const wait = pending.length === 1 ? firstWindowMs : windowMs;
        const result = await queue.nextWithTimeout(wait);
        if (result === 'timeout') {
          yield finalizeBatch(pending, coalesce);
          pending = [];
          break;
        }
        if (result.done) {
          if (pending.length > 0) yield finalizeBatch(pending, coalesce);
          return;
        }
        if (isDelta(result.value)) {
          pending.push(result.value);
          continue;
        }
        yield finalizeBatch(pending, coalesce);
        pending = [];
        yield [result.value];
        break;
      }
    }
  } finally {
    onStop();
  }
}
