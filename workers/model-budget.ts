// Generic admission worker. Bind exactly one namespace to the app; its public
// fetch handler deliberately exposes no administration or budget endpoints.
interface Transaction {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}
interface Storage {
  transaction<T>(fn: (txn: Transaction) => Promise<T>): Promise<T>;
}
interface Ledger {
  admitted: number;
  recent: number[];
  lastTime: number;
  lease?: {id: string; expires: number};
}

const ID = /^[a-f0-9-]{36}$/;
const validInt = (n: unknown, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;

export class ModelBudget {
  constructor(private readonly state: {storage: Storage}) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response(null, {status:405});
    try {
      // This endpoint is internal to a trusted binding, not publicly routed.
      const text = await request.text();
      if (text.length > 1024) return new Response(null, {status:413});
      const body = JSON.parse(text);
      const now = Date.now();
      const path = new URL(request.url).pathname;
      if (path === '/admit') {
        if (!validInt(body.rate,30) || !validInt(body.quota,100)) return new Response(null, {status:400});
        const result = await this.state.storage.transaction(async txn => {
          const ledger = await txn.get<Ledger>('model-budget-v1') ?? {admitted:0,recent:[],lastTime:0};
          if (now < ledger.lastTime) return undefined;
          const recent = ledger.recent.filter(t => now - t < 60_000);
          if (ledger.admitted >= body.quota || recent.length >= body.rate ||
              (ledger.lease && ledger.lease.expires > now)) return undefined;
          const lease = {id:crypto.randomUUID(),expires:now+25_000};
          await txn.put('model-budget-v1', {
            admitted:ledger.admitted+1, recent:[...recent,now], lastTime:now, lease
          });
          return lease.id;
        });
        return result ? Response.json({lease:result}) : new Response(null,{status:429});
      }
      if (path === '/release' && typeof body.lease === 'string' && ID.test(body.lease)) {
        await this.state.storage.transaction(async txn => {
          const ledger = await txn.get<Ledger>('model-budget-v1');
          if (ledger?.lease?.id === body.lease) {
            await txn.put('model-budget-v1', {...ledger, lease:undefined});
          }
        });
        return new Response(null,{status:204});
      }
      return new Response(null,{status:400});
    } catch {
      return new Response(null,{status:503});
    }
  }
}

export default {fetch: () => new Response(null,{status:404})};
