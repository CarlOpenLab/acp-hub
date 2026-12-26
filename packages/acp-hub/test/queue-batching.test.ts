import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { batchEvents, EventQueue, type SessionEvent } from '../src/index.js';

describe('EventQueue', () => {
  it('delivers queued items, handles timeout without losing next item, and clears timers', async () => {
    const queue = new EventQueue<number>();
    const timedOut = await queue.nextWithTimeout(15);
    assert.equal(timedOut, 'timeout');

    queue.push(42);
    const hit = await queue.nextWithTimeout(5000);
    assert.notEqual(hit, 'timeout');
    assert.deepEqual(hit, { value: 42, done: false });

    const waiting = queue.nextWithTimeout(5000);
    queue.push(99);
    assert.deepEqual(await waiting, { value: 99, done: false });
    queue.close();
    assert.deepEqual(await queue.next(), { value: undefined, done: true });
  });
});

describe('batchEvents', () => {
  it('coalesces adjacent deltas when coalesceDeltas is enabled', async () => {
    const queue = new EventQueue<SessionEvent>();
    queue.push({ type: 'message_delta', text: 'Hello ' });
    queue.push({ type: 'message_delta', text: 'world' });
    queue.push({ type: 'thought_delta', text: 'a' });
    queue.push({ type: 'thought_delta', text: 'b' });
    queue.push({ type: 'plan', entries: [] });
    queue.close();

    const batches: SessionEvent[][] = [];
    for await (const batch of batchEvents(queue, {
      firstWindowMs: 20,
      windowMs: 50,
      coalesceDeltas: true,
    })) {
      batches.push(batch);
    }

    assert.equal(batches.length, 2);
    assert.deepEqual(batches[0], [
      { type: 'message_delta', text: 'Hello world' },
      { type: 'thought_delta', text: 'ab' },
    ]);
    assert.deepEqual(batches[1], [{ type: 'plan', entries: [] }]);
  });

  it('calls return() on the source iterator when consumer breaks early', async () => {
    let returned = false;
    const source: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]() {
        let count = 0;
        return {
          async next() {
            count += 1;
            await new Promise((resolve) => setTimeout(resolve, 5));
            return { value: { type: 'plan', entries: [] } as SessionEvent, done: false };
          },
          async return() {
            returned = true;
            return { value: undefined, done: true };
          },
        };
      },
    };

    for await (const _batch of batchEvents(source)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(returned, true);
  });
});
