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
npx vitest run --exclude '**/liveNetwork.smoke.test.ts'
npx tsc --noEmit
npm run build
```

The included Vitest suite covers numerical helpers, exports, local/fallback behavior and API request tests. The command above excludes the live-network smoke file: the default npm test command also runs that file, which intentionally makes external provider requests. Only run it separately after authorization, verifying the provider configuration and network behavior. Deployed service behavior remains independently unverified.

## Architecture

Next.js / TypeScript app with React components, local tracking and numerical analysis, optional server-only model clients and explicit provenance. See `src/app/` for the workbench and API entry points; `src/components/` for UI; `src/lib/` for implementation; `src/__tests__/` for verification.

The original hackathon material and historical claims are preserved in [CHALLENGE_README.md](CHALLENGE_README.md), [APPLICATION.md](APPLICATION.md), and [the deployment guide](docs/CLOUDFLARE_DEPLOYMENT.md). They are historical documentation, not evidence of current live integrations, hardware deployment or safety certification.

### Public API budget

By default both public routes use local/demo behavior. To opt into provider usage, set `MODEL_LIVE_REQUESTS_ENABLED=true`, a server-only key and explicit integer `MODEL_REQUESTS_PER_MINUTE` (1–30). The in-memory budget is only per worker/isolate, not a distributed quota: put authentication and a shared fixed budget/rate limit in front of the service before exposing live requests publicly. Segment requests accept inline base64 video only (8 MiB total JSON), not arbitrary remote URLs; diagnostic JSON is limited to 32 KiB. Provider requests have an abort deadline, and errors do not return raw upstream messages or stacks.
