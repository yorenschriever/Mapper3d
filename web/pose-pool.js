/** Runs independent initial-pose estimates on a bounded pool of workers. */
export class PosePool {
  constructor(spawn, size) {
    if (!Number.isInteger(size) || size < 1) throw new RangeError("Pose pool size must be a positive integer");
    this.spawn = spawn;
    this.size = size;
    this.workers = [];
    this.batch = null;
    this.error = null;
  }

  map(jobs) {
    if (this.error) return Promise.reject(this.error);
    if (this.batch) return Promise.reject(new Error("Pose pool already has a batch"));
    if (!jobs.length) return Promise.resolve([]);
    if (!this.workers.length) {
      try {
        for (let i = 0; i < this.size; i++) {
          const worker = this.spawn();
          this.workers.push(worker);
          worker.onMessage(message => this.complete(worker, message));
          worker.onError(error => this.fail(error));
        }
      } catch (error) {
        this.fail(error);
        this.terminate();
        return Promise.reject(this.error);
      }
    }
    return new Promise((resolve, reject) => {
      this.batch = { jobs, results: new Array(jobs.length), next: 0, remaining: jobs.length, resolve, reject };
      for (const worker of this.workers) this.next(worker);
    });
  }

  next(worker) {
    const batch = this.batch;
    if (!batch || batch.next >= batch.jobs.length) return;
    const index = batch.next++;
    try {
      worker.post({ index, ...batch.jobs[index] });
    } catch (error) {
      this.fail(error);
    }
  }

  complete(worker, { index, pose, error }) {
    if (!this.batch) return;
    if (error) return this.fail(new Error(error));
    const batch = this.batch;
    batch.results[index] = pose;
    if (--batch.remaining === 0) {
      this.batch = null;
      batch.resolve(batch.results);
    } else this.next(worker);
  }

  fail(error) {
    this.error = error instanceof Error ? error : new Error(String(error));
    if (this.batch) {
      const { reject } = this.batch;
      this.batch = null;
      reject(this.error);
    }
  }

  terminate() {
    if (!this.error) this.fail(new Error("Pose pool terminated"));
    this.workers.forEach(worker => worker.terminate());
  }
}
