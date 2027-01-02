/**
 * Minimal pushable async-iterable queue. Unbounded by design: the ACP harness
 * forwards agent events at wire speed and consumers apply their own batching:
 * the adapter stays ordered, the host batches.
 */
interface Waiter<T> {
  resolve: (result: IteratorResult<T>) => void;
  reject: (error: unknown) => void;
  cleanup?: () => void;
}

export class EventQueue<T> implements AsyncIterable<T> {
  #items: T[] = [];
  #waiters: Waiter<T>[] = [];
  #ended = false;
  #error: { error: unknown } | null = null;

  push(item: T): void {
    if (this.#ended) return;
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter.cleanup?.();
      waiter.resolve({ value: item, done: false });
    } else {
      this.#items.push(item);
    }
  }

  /** Close the queue normally; iterators return. */
  close(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter.cleanup?.();
      waiter.resolve({ value: undefined, done: true });
    }
  }

  /** Close the queue with an error; current and future iterators throw it. */
  fail(error: unknown): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#error = { error };
    for (const waiter of this.#waiters.splice(0)) {
      waiter.cleanup?.();
      waiter.reject(error);
    }
    this.#items.length = 0;
  }

  /**
   * Wait for the next item indefinitely. Throws when the queue failed.
   */
  next(): Promise<IteratorResult<T>> {
    if (this.#items.length > 0) {
      return Promise.resolve({ value: this.#items.shift() as T, done: false });
    }
    if (this.#ended) {
      if (this.#error) return Promise.reject(this.#error.error);
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      this.#waiters.push({ resolve, reject });
    });
  }

  /**
   * Wait for the next item, giving up after `timeoutMs`. On timeout the
   * reservation is removed before resolving; when an item arrives first the
   * timer is cleared immediately so no timers leak during high-rate streaming.
   *
   * The timer stays referenced on purpose: an unref'd timer lets the event
   * loop drain before the timeout fires, so the returned promise would never
   * settle in a process with no other handles (CLI consumers, tests).
   */
  nextWithTimeout(timeoutMs: number): Promise<IteratorResult<T> | 'timeout'> {
    if (this.#items.length > 0) {
      return Promise.resolve({ value: this.#items.shift() as T, done: false });
    }
    if (this.#ended) {
      if (this.#error) return Promise.reject(this.#error.error);
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise<IteratorResult<T> | 'timeout'>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: Waiter<T> = {
        resolve,
        reject,
        cleanup: () => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        },
      };
      this.#waiters.push(waiter);
      timer = setTimeout(() => {
        timer = undefined;
        const index = this.#waiters.indexOf(waiter);
        if (index >= 0) this.#waiters.splice(index, 1);
        resolve('timeout');
      }, timeoutMs);
    });
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      const result = await this.next();
      if (result.done) return;
      yield result.value;
    }
  }
}
