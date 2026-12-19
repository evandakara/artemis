/// <reference lib="webworker" />
// Module worker for the EUDR burn screen (area 6). One message per plot in, progress
// updates, one result or error out. The archive cache in historyApi lives in this worker,
// so the plots of a batch share every file already downloaded.

import { runAudit, type AuditPlot, type AuditResult } from './audit';

export type AuditWorkerRequest = { type: 'audit'; requestId: number; plot: AuditPlot };

export type AuditWorkerResponse =
  | { type: 'progress'; requestId: number; done: number; total: number }
  | { type: 'done'; requestId: number; result: AuditResult }
  | { type: 'error'; requestId: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<AuditWorkerRequest>) => {
  const msg = event.data;
  if (msg?.type !== 'audit') return;
  const { requestId, plot } = msg;
  try {
    const result = await runAudit(plot, (done, total) => {
      ctx.postMessage({ type: 'progress', requestId, done, total } satisfies AuditWorkerResponse);
    });
    ctx.postMessage({ type: 'done', requestId, result } satisfies AuditWorkerResponse);
  } catch (error) {
    ctx.postMessage({
      type: 'error',
      requestId,
      message: error instanceof Error ? error.message : 'The audit failed.',
    } satisfies AuditWorkerResponse);
  }
};
