import { providerDeadline } from './requestBoundary';
import { cloudflareBindings } from './cloudflareContext';

interface BudgetStub {
  fetch(url: string, init: RequestInit): Promise<Response>;
}
interface Namespace {
  idFromName(name: string): unknown;
  get(id: unknown): BudgetStub;
}
const LEASE = /^[a-f0-9-]{36}$/;

async function tinyJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  let bytes = 0, text = '';
  const decoder = new TextDecoder('utf-8',{fatal:true});
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 1024) throw new Error('Invalid limiter result.');
      text += decoder.decode(part.value,{stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export async function durableAdmission(rate: number, quota: number): Promise<(() => Promise<void>) | undefined> {
  try {
    // Where the Cloudflare binding is not present (including other hosts), live
    // provider traffic fails closed. Never fall back to an isolate-local quota.
    const binding = cloudflareBindings()?.MODEL_REQUEST_BUDGET as Namespace | undefined;
    if (!binding) return undefined;
    const stub = binding.get(binding.idFromName('aether-model-admission-v1'));
    const call = (path: string, payload: Record<string, unknown>, signal: AbortSignal) =>
      stub.fetch(`https://internal-budget.invalid/${path}`, {
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal
      });

    const lease = await providerDeadline(async signal => {
      const response = await call('admit',{rate,quota},signal);
      if (!response.ok) {
        void response.body?.cancel().catch(()=>{});
        return undefined;
      }
      const result = await tinyJson(response);
      if (!result || typeof result !== 'object' || !('lease' in result) ||
          typeof result.lease !== 'string' || !LEASE.test(result.lease)) return undefined;
      return result.lease;
    },3_000);
    if (!lease) return undefined;
    return async () => {
      try {
        await providerDeadline(async signal => {
          const response = await call('release',{lease},signal);
          void response.body?.cancel().catch(()=>{});
        },3_000);
      } catch {
        // Quota is already spent; a failed release expires without a refund.
      }
    };
  } catch {
    return undefined;
  }
}
