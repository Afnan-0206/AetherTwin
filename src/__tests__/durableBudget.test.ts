import {afterEach, describe, expect, it, vi} from 'vitest';
import {NextRequest} from 'next/server';
import {POST as segmentRoute} from '../app/api/segment/route';
import {POST as diagnoseRoute} from '../app/api/diagnose/route';
import {ModelBudget} from '../../workers/model-budget';
import {REQUEST_CONTEXT} from '../lib/server/cloudflareContext';

interface Transaction {
  get<T>(key:string): Promise<T | undefined>;
  put<T>(key:string,value:T): Promise<void>;
}

// Storage double with serialized transactions and persistent data shared by
// multiple object instances. The same worker is separately tested in workerd.
class SharedStorage {
  private data = new Map<string,unknown>();
  private current:Promise<unknown> = Promise.resolve();
  transaction<T>(fn:(txn:Transaction)=>Promise<T>):Promise<T> {
    const run = this.current.then(async () => {
      const copy = structuredClone(this.data);
      const result = await fn({
        get:async <V>(key:string)=>copy.get(key) as V|undefined,
        put:async <V>(key:string,value:V)=>{copy.set(key,value);}
      });
      this.data = copy;
      return result;
    });
    this.current = run.catch(()=>{});
    return run;
  }
}
function request(path:string, body:unknown) {
  return new Request(`https://internal-budget.invalid/${path}`,{method:'POST',body:JSON.stringify(body)});
}
const runtime = globalThis as unknown as Record<symbol,unknown>;

describe('durable shared quota contract',()=>{
  afterEach(()=>{
    delete runtime[REQUEST_CONTEXT];
    vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
  });
  it('serializes competing admissions, persists quota, and prevents stale release across restarts',async()=>{
    const time=vi.spyOn(Date,'now').mockReturnValue(60_000);
    const storage=new SharedStorage(), a=new ModelBudget({storage}), b=new ModelBudget({storage});
    const params={rate:1,quota:2};
    const replies=await Promise.all([a.fetch(request('admit',params)),b.fetch(request('admit',params))]);
    expect(replies.map(r=>r.status).sort()).toEqual([200,429]);
    const first=await replies.find(r=>r.status===200)!.json() as {lease:string};
    await b.fetch(request('release',first));
    time.mockReturnValue(60_001);
    expect((await a.fetch(request('admit',params))).status).toBe(429);
    time.mockReturnValue(120_000);
    const restarted = new ModelBudget({storage});
    const second=await (await restarted.fetch(request('admit',params))).json() as {lease:string};
    expect(second.lease).not.toBe(first.lease);
    await b.fetch(request('release',first));
    expect((await a.fetch(request('admit',{rate:30,quota:3}))).status).toBe(429);
    await restarted.fetch(request('release',second));
    time.mockReturnValue(240_000);
    expect((await a.fetch(request('admit',params))).status).toBe(429);
  });

  it('expires abandoned leases without refund and rejects invalid quota configuration',async()=>{
    const time=vi.spyOn(Date,'now').mockReturnValue(100_000);
    const budget=new ModelBudget({storage:new SharedStorage()});
    expect((await budget.fetch(request('admit',{rate:'30',quota:5}))).status).toBe(400);
    expect((await budget.fetch(request('admit',{rate:30,quota:2}))).status).toBe(200);
    time.mockReturnValue(124_999);
    expect((await budget.fetch(request('admit',{rate:30,quota:2}))).status).toBe(429);
    time.mockReturnValue(125_000);
    expect((await budget.fetch(request('admit',{rate:30,quota:2}))).status).toBe(200);
    time.mockReturnValue(200_000);
    expect((await budget.fetch(request('admit',{rate:30,quota:2}))).status).toBe(429);
  });

  it('production routes require the same durable binding and operator token, never use a local fallback quota',async()=>{
    vi.stubEnv('NODE_ENV','production');
    const token='long-private-operator-test-token-123';
    const env:Record<string,unknown> = {
      MODEL_LIVE_SCOPE:'durable-operator',MODEL_LIVE_REQUESTS_ENABLED:'true',
      MODEL_OPERATOR_ACCESS_TOKEN:token,MODEL_API_KEY:'synthetic-key',
      MODEL_REQUESTS_PER_MINUTE:'30',MODEL_REQUESTS_PER_SESSION:'1'
    };
    runtime[REQUEST_CONTEXT]={env};
    const segment={width:640,height:480,fps:30,pivot:{x:20,y:20},initialBobPoint:{x:30,y:30},videoBase64:'AAAA'};
    const diagnostic={
      parameters:{omega0Sq:19.61,damping:0.15,initialAngle:0.55,initialVelocity:0},
      metrics:{trainRmseDeg:0.4,holdoutRmseDeg:0.52,baselineHoldoutRmseDeg:24.1,errorReductionPercent:97.8},
      trainCount:84,holdoutCount:36,warnings:[],isSyntheticSample:true,calibratedLengthMeters:0.5
    };
    const routeRequest=(path:string,body:unknown,auth=true) => new NextRequest(`https://demo.invalid/api/${path}`,{
      method:'POST',body:JSON.stringify(body),headers:auth?{authorization:`Bearer ${token}`}:{}
    });
    const provider=vi.fn().mockResolvedValue(new Response('PRIVATE DATA',{status:503}));
    vi.stubGlobal('fetch',provider);
    expect((await segmentRoute(routeRequest('segment',segment))).status).toBe(429);
    expect(provider).not.toHaveBeenCalled();
    const worker=new ModelBudget({storage:new SharedStorage()});
    const id=vi.fn((name:string)=>name);
    env.MODEL_REQUEST_BUDGET={idFromName:id,get:()=>({fetch:(url:string,init:RequestInit)=>worker.fetch(new Request(url,init))})};
    expect((await (await segmentRoute(routeRequest('segment',segment,false))).json() as {demoMode:boolean}).demoMode).toBe(true);
    expect(provider).not.toHaveBeenCalled();
    expect((await segmentRoute(routeRequest('segment',segment))).status).toBe(502);
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await diagnoseRoute(routeRequest('diagnose',diagnostic))).status).toBe(429);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(id.mock.calls).toEqual([['aether-model-admission-v1'],['aether-model-admission-v1']]);
  });
});
