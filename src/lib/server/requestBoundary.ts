// Shared transport boundaries for public model endpoints. No provider calls here.
export class RequestBoundaryError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function readBoundedJson(request: Request, limit: number): Promise<unknown> {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
    throw new RequestBoundaryError(413, 'Request is too large.');
  }
  if (!request.body) throw new RequestBoundaryError(400, 'JSON body required.');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new RequestBoundaryError(413, 'Request is too large.');
      }
      text += decoder.decode(value, {stream:true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof RequestBoundaryError) throw error;
    throw new RequestBoundaryError(400, 'Malformed JSON body.');
  } finally { reader.releaseLock(); }
}
export const object = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export const boundedNumber = (x: unknown, minimum: number, maximum: number): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= minimum && x <= maximum;

let minute = 0;
let admitted = 0;
export function admitLiveRequest(now = Date.now()): boolean {
  const budget = Number(process.env.MODEL_REQUESTS_PER_MINUTE);
  if (process.env.MODEL_LIVE_REQUESTS_ENABLED !== 'true' || !Number.isInteger(budget) || budget < 1 || budget > 30) return false;
  const bucket = Math.floor(now / 60_000);
  if (minute !== bucket) { minute = bucket; admitted = 0; }
  if (admitted >= budget) return false;
  admitted += 1;
  return true;
}
export async function providerDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs = 20_000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Provider timeout')); }, timeoutMs);
    })]);
  } finally {
    clearTimeout(timer!);
  }
}
