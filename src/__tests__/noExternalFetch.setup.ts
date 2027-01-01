// Ordinary tests must never make real inference traffic, even if credentials
// are present. Explicit per-test fetch mocks are the only provider transport.
globalThis.fetch = async () => { throw new Error('Real network calls are disabled in offline tests.'); };
