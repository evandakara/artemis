// Runs EUDR audits off the main thread (area 6). One worker is kept for the page's life so
// archive files downloaded for one plot are reused by the next; cancel() terminates it, which
// is the only way to stop an audit mid-way, and the next run starts a fresh one.
import { runAudit, type AuditPlot, type AuditResult } from './audit';
import type { AuditWorkerRequest, AuditWorkerResponse } from './audit.worker';

/** Rejection reason when cancel() stops a run. */
export class AuditCancelled extends Error {
  constructor() {
    super('The audit was cancelled.');
    this.name = 'AuditCancelled';
  }
}

interface Pending {
  resolve: (r: AuditResult) => void;
  reject: (e: Error) => void;
  onProgress?: (fraction: number) => void;
}

export interface AuditRunner {
  run: (plot: AuditPlot, onProgress?: (fraction: number) => void) => Promise<AuditResult>;
  cancel: () => void;
  dispose: () => void;
}

export function createAuditRunner(): AuditRunner {
  let worker: Worker | null = null;
  let seq = 0;
  const pending = new Map<number, Pending>();

  const spawn = (): Worker | null => {
    if (typeof Worker === 'undefined') return null;
    try {
      const w = new Worker(new URL('./audit.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (event: MessageEvent<AuditWorkerResponse>) => {
        const msg = event.data;
        const p = pending.get(msg.requestId);
        if (!p) return;
        if (msg.type === 'progress') p.onProgress?.(msg.total ? msg.done / msg.total : 0);
        else {
          pending.delete(msg.requestId);
          if (msg.type === 'done') p.resolve(msg.result);
          else p.reject(new Error(msg.message));
        }
      };
      w.onerror = () => {
        const err = new Error('The audit worker stopped unexpectedly.');
        pending.forEach((p) => p.reject(err));
        pending.clear();
        w.terminate();
        if (worker === w) worker = null;
      };
      return w;
    } catch {
      return null;
    }
  };

  const failAll = (err: Error) => {
    pending.forEach((p) => p.reject(err));
    pending.clear();
  };

  return {
    run(plot, onProgress) {
      worker ??= spawn();
      // No worker support: run on the main thread rather than not at all.
      if (!worker) return runAudit(plot, (d, t) => onProgress?.(t ? d / t : 0));
      const requestId = ++seq;
      return new Promise<AuditResult>((resolve, reject) => {
        pending.set(requestId, { resolve, reject, onProgress });
        worker!.postMessage({ type: 'audit', requestId, plot } satisfies AuditWorkerRequest);
      });
    },
    cancel() {
      worker?.terminate();
      worker = null;
      failAll(new AuditCancelled());
    },
    dispose() {
      worker?.terminate();
      worker = null;
      pending.clear();
    },
  };
}
