# Contributing to sorolearn-backend

This is the API that signs certificate mints with the platform's admin key. See the [README](README.md) for what it does and the [main guide](https://github.com/sorolearn/sorolearn-frontend/blob/main/CONTRIBUTING.md) for how the three SoroLearn repos fit together.

## Setup

Requires Node 22.12 or newer (`.nvmrc` pins 22).

```bash
npm ci
cp .env.example .env   # optional: only minting needs CERTIFICATE_ADMIN_SECRET
npm run dev            # http://localhost:4000
```

Status checks are read-only and work without any secret. To try minting, use a **testnet** account you control; never commit a key.

## Before opening a PR

CI runs these on every pull request, and all must pass:

```bash
npm run typecheck
npm run test:coverage
npm run build
```

- Every behavior change needs a test. The contract client is mocked in unit tests (see `src/certificate-contract.test.ts`), so tests never touch the network.
- Keep coverage where it is or better; `npm run test:coverage` shows what's untested.
- Anything that spends the admin account's funds (minting) must stay behind the rate limits in `src/rate-limit.ts`.

## Common changes

- **New course:** add its slug to `src/courses.ts`. It must match the frontend's course registry, or mints for it are rejected.
- **Contract interface changed:** regenerate `src/certificate-client.ts` (see the README) and update `CERTIFICATE_CONTRACT_ID` if the contract was redeployed.
- **Dependencies:** `package-lock.json` is committed and CI uses `npm ci`, so commit the lockfile with any `package.json` change.

## Commits and PRs

Use short conventional prefixes (`feat:`, `fix:`, `test:`, `docs:`, `chore:`, `ci:`). Describe *why* in the body, and link any related frontend or contract PR. Merge bottom-up: contract, then backend, then frontend.
