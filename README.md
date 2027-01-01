# AetherTwin — motion analysis and simulation workbench

AetherTwin is a web workbench for exploring how recorded or synthetic pendulum motion compares with a fitted physics model. It turns a benchmark or uploaded clip into measurements, fitted parameters, trajectory comparisons and validation metrics.

## Try the workbench

1. Pick a synthetic benchmark and run it; no uploaded clip or model key is required for the local path.
2. Inspect the measured and predicted trajectory, held-out validation metrics and provenance.
3. To examine your own supported clip, upload it, identify reference points and calibrate as prompted.
4. Review limitations and diagnostic provenance before interpreting results.

The application distinguishes local/synthetic behavior from external-model-assisted processing. A holdout score measures agreement for the provided data; it is not proof that every real system is correctly modeled. The optional diagnostic and model-tracking services require valid server configuration and independent live testing. This is an experimental educational/research prototype, not certified hardware or safety-critical control software.

## Local development

Use Node.js/npm compatible with the lockfile (a current LTS release recommended).

```sh
npm ci
npm run dev
```

Open the printed local URL. Start with synthetic data. Do not give a provider uploaded video or sensitive data without permission; keep model keys on the server only.

```sh
npm test
npx tsc --noEmit
npm run build
```

The complete Vitest suite covers numerical helpers, exports, local/fallback behavior and API requests. Provider smoke cases use deterministic mocked responses (the old filename is retained); the test setup disables actual fetch transport. No credentials or provider access are needed. Deployed service behavior remains independently unverified.

## Architecture

Next.js / TypeScript app with React components, local tracking and numerical analysis, optional server-only model clients and explicit provenance. See `src/app/` for the workbench and API entry points; `src/components/` for UI; `src/lib/` for implementation; `src/__tests__/` for verification.

The original hackathon material and historical claims are preserved in [CHALLENGE_README.md](CHALLENGE_README.md), [APPLICATION.md](APPLICATION.md), and [the deployment guide](docs/CLOUDFLARE_DEPLOYMENT.md). They are historical documentation, not evidence of current live integrations, hardware deployment or safety certification.

### API boundaries and private operator mode

Both public routes return local/demo behavior by default. A key alone never
enables provider execution. Production calls require authenticated operator mode
and the shared durable-budget binding below; a missing, failed or exhausted
binding never falls back to isolate-local admission. No hosted limiter is
configured by this change, and the ordinary browser UI remains local/demo.

For separately authorized private development only, a single selected route
may be enabled within one private dev isolate. Run the development server bound
to loopback (`npm run dev -- --hostname 127.0.0.1`), never expose this mode via a
proxy, tunnel or public deployment, and configure every setting explicitly:

- `MODEL_LIVE_REQUESTS_ENABLED=true`, `MODEL_LIVE_SCOPE=private-single-isolate`
- `MODEL_LIVE_ROUTE=segment` **or** `diagnose` (one route only)
- server-only `MODEL_API_KEY` and a separate server-only
  `MODEL_OPERATOR_ACCESS_TOKEN` (minimum 32 characters)
- integer `MODEL_REQUESTS_PER_MINUTE` (1–30) and
  `MODEL_REQUESTS_PER_SESSION` (1–100)

The private request must have a matching Bearer operator token and target a
loopback hostname. The regular browser UI does **not** receive that token; it
stays local/demo. An unconfigured or unauthorized request cannot reach a
provider. The private limiter permits one in-flight call, applies a rolling
60-second rate limit and an additional lifetime cap, and charges attempted calls
including failures and timeouts. Restarts or hot reload reset that isolate's
counter. This is not a billing guarantee, multi-worker quota or durable storage:
do not use it in a replicated environment.

#### Optional hosted operator mode (separate approval/configuration required)

There is now a generic [durable quota worker](workers/model-budget.ts), with
an [example-only Wrangler configuration](workers/model-budget.wrangler.example.toml).
Neither is deployed or connected to Pages by this repository change.
A future operator deployment must explicitly bind **one shared** Durable Object
namespace as `MODEL_REQUEST_BUDGET` in the Pages runtime, set
`MODEL_LIVE_SCOPE=durable-operator`, the same explicit rate and total quota,
`MODEL_LIVE_REQUESTS_ENABLED=true`, and server-only provider/operator
credentials. Both routes use the same fixed object ID, and the worker's public
fetch handler denies all requests. For a shared quota across environments,
they must use the same namespace. The binding adapter reads the installed
next-on-pages 1.13.16 runtime context and fails closed if that context or binding
is unavailable; other hosting platforms remain local/demo unless an equivalent
verified durable adapter is implemented.

Transactions persist a rolling 60-second rate count and a lifetime maximum of
100 attempts across isolates and restarts. A single active lease expires after
25 seconds to cover the bounded provider attempt; release never refunds attempts
and stale release cannot release a newer attempt. There is deliberately no
public reset endpoint; changing or replacing the durable ledger must be an
explicit operator action. Provider billing or upstream work after abort is not
guaranteed. An authenticated operator token is not embedded into the browser,
and no default UI behavior or existing deployment setting changes here.
Actual deployed binding, authentication, provider availability and cost must
be checked independently before enabling live mode.

Segment requests accept inline base64 video only (8 MiB total JSON), not remote
URLs. Authenticated provider transport accepts MP4/MOV; local/demo flows also accept
WebM. Diagnostic JSON is limited to 32 KiB. Requests have a 15-second body
deadline; provider work has a 20-second abort deadline. Upstream JSON/stream
sizes, decoded record quantities and mask dimensions/output sizes are bounded;
malformed upstream responses fall back or return generic errors. No raw upstream
messages, keys or stacks are returned. These tests establish transport
behavior against mocks, not provider availability or model quality.
