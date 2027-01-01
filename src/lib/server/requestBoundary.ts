// Shared public model-request transport boundaries. No provider calls here.
import { hostedSetting } from './cloudflareContext';
export class RequestBoundaryError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function readBoundedJson(request: Request, limit: number, timeoutMs = 15_000): Promise<unknown> {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
    throw new RequestBoundaryError(413, 'Request is too large.');
  }
  if (!request.body) throw new RequestBoundaryError(400, 'JSON body required.');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0;
  let text = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (reason: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => reject(new RequestBoundaryError(408, 'Request body timed out.')), timeoutMs);
  });
  const abort = () => rejectAbort(new RequestBoundaryError(408, 'Request cancelled.'));
  request.signal.addEventListener('abort', abort, {once: true});
  try {
    if (request.signal.aborted) abort();
    while (true) {
      const {value, done} = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new RequestBoundaryError(413, 'Request is too large.');
      text += decoder.decode(value, {stream:true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof RequestBoundaryError) throw error;
    throw new RequestBoundaryError(400, 'Malformed JSON body.');
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export const object = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export const boundedNumber = (x: unknown, minimum: number, maximum: number): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= minimum && x <= maximum;

type LiveRoute = 'segment' | 'diagnose';

// An isolate-local quota can be used only in explicit private development.
// A production request instead requires the separately bound durable adapter.
export function privateLiveKey(request: Request, route: LiveRoute): string | undefined {
  if (process.env.NODE_ENV !== 'development' ||
      process.env.MODEL_LIVE_REQUESTS_ENABLED !== 'true' ||
      process.env.MODEL_LIVE_SCOPE !== 'private-single-isolate' ||
      process.env.MODEL_LIVE_ROUTE !== route) return undefined;
  const host = new URL(request.url).hostname;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return undefined;
  return operatorKey(request, name=>process.env[name]);
}

export function hostedLiveKey(request: Request): string | undefined {
  if (process.env.NODE_ENV !== 'production' ||
      hostedSetting('MODEL_LIVE_REQUESTS_ENABLED') !== 'true' ||
      hostedSetting('MODEL_LIVE_SCOPE') !== 'durable-operator') return undefined;
  return operatorKey(request,hostedSetting);
}

function operatorKey(request: Request, setting: (name:string)=>string|undefined): string | undefined {
  const token = setting('MODEL_OPERATOR_ACCESS_TOKEN');
  const key = setting('MODEL_API_KEY');
  // Keep this token server-only. Only a private operator can opt into live calls.
  if (!key?.trim() || !token || token.length < 32 ||
      request.headers.get('authorization') !== `Bearer ${token}`) return undefined;
  return key;
}

export function positiveInteger(raw: string | undefined, max: number): number | undefined {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n <= max ? n : undefined;
}

// One selected private route in one dev isolate. Quotas count attempted calls,
// including failures and timeouts; no refund. Never claim a distributed quota.
export function createLiveBudget() {
  let recent: number[] = [];
  let total = 0;
  let busy = false;
  let lastTime = 0;
  return {
    admit(now: number, perMinute: number, perSession: number): (() => void) | undefined {
      if (!Number.isFinite(now) || now < lastTime ||
          !Number.isInteger(perMinute) || perMinute < 1 || perMinute > 30 ||
          !Number.isInteger(perSession) || perSession < 1 || perSession > 100) return undefined;
      lastTime = now;
      recent = recent.filter(t => now - t < 60_000);
      if (busy || total >= perSession || recent.length >= perMinute) return undefined;
      recent.push(now);
      total += 1;
      busy = true;
      let released = false;
      return () => {
        if (!released) { released = true; busy = false; }
      };
    }
  };
}

const budget = createLiveBudget();
export function admitLiveRequest(): (() => void) | undefined {
  const rate = positiveInteger(process.env.MODEL_REQUESTS_PER_MINUTE, 30);
  const quota = positiveInteger(process.env.MODEL_REQUESTS_PER_SESSION, 100);
  if (!rate || !quota) return undefined;
  return budget.admit(Date.now(), rate, quota);
}

export async function providerDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs = 20_000, incoming?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (reason: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => { controller.abort(); reject(new Error('Provider timeout')); }, timeoutMs);
  });
  const abort = () => { controller.abort(); rejectAbort(new Error('Request cancelled')); };
  incoming?.addEventListener('abort', abort, {once: true});
  try {
    if (incoming?.aborted) abort();
    return await Promise.race([deadline, controller.signal.aborted ? deadline : work(controller.signal)]);
  } finally {
    clearTimeout(timer);
    incoming?.removeEventListener('abort', abort);
  }
}
