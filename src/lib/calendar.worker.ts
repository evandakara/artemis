/// <reference lib="webworker" />
// Module worker for the AOI calendar aggregation. One message in, progress updates, one
// result or error out. Stale requests are dropped client-side via requestId, so the worker
// never needs to abort mid-year — it just finishes and its reply is ignored.

import { computeAoiCalendar } from './calendarCore';
import type { CalendarData } from './calendarData';
import type { Aoi } from '@/lib/aoi';

export type CalendarWorkerRequest = { type: 'start'; requestId: number; aoi: Aoi };

export type CalendarWorkerResponse =
  | { type: 'progress'; requestId: number; done: number; total: number }
  | { type: 'done'; requestId: number; data: CalendarData }
  | { type: 'error'; requestId: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<CalendarWorkerRequest>) => {
  const msg = event.data;
  if (msg?.type !== 'start') return;
  const { requestId, aoi } = msg;
  try {
    const data = await computeAoiCalendar(aoi, (done, total) => {
      ctx.postMessage({ type: 'progress', requestId, done, total } satisfies CalendarWorkerResponse);
    });
    // structuredClone carries Map<string, CalendarCell> natively (Chrome 82+, FF 94+, Safari 15.4+).
    ctx.postMessage({ type: 'done', requestId, data } satisfies CalendarWorkerResponse);
  } catch (error) {
    ctx.postMessage({
      type: 'error',
      requestId,
      message: error instanceof Error ? error.message : 'The archive could not be loaded.',
    } satisfies CalendarWorkerResponse);
  }
};