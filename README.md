# Switchboard — Hybrid AI Logic DevTools

**Chrome DevTools for Firebase Hybrid AI.** Switchboard makes Firebase AI Logic's on-device ↔ cloud routing observable, auditable, and policy-controlled before prompts ever leave the browser.

- **Live Demo:** https://switchboard-hybrid-ai.web.app
- **Platform:** Web (Google Chrome with Gemini Nano via Firebase AI Logic)
- **License:** Apache-2.0

---

## Why Switchboard?

When apps use hybrid inference (`PREFER_ON_DEVICE`), falling back to the cloud happens silently when an on-device model isn't available—creating three production risks:

1. **Silent Privacy Leaks:** Sensitive PII, API keys, or confidential text can unexpectedly fall back to cloud endpoints.
2. **Local vs. Cloud Output Drift:** Smaller on-device models can fail strict JSON schemas that pass in the cloud.
3. **Hardcoded Fallback Policies:** Changing strictness, cloud models, or fail-closed rules normally requires a full redeploy.

Switchboard wraps `firebase/ai` with a developer console to test, benchmark, and govern hybrid prompts before shipping.

---

## Core Features

- **Two-Stage Pre-Dispatch Privacy Gate (Defense-in-Depth):**
  - **Stage A (Deterministic Regex, <1ms):** Catches API keys (`AIza...`, `sk-...`), JWTs, emails, phone numbers, credit cards, and private keys locally.
  - **Stage B (On-Device Semantic Scan via `InferenceMode.ONLY_ON_DEVICE`):** Runs Chrome's built-in Gemini Nano strictly locally to detect contextual secrets (medical notes, confidential M&A/financial data) *before* allowing explicit `ONLY_IN_CLOUD` dispatch.
- **Side-by-Side Parity Lab:** Races identical prompts across `ONLY_ON_DEVICE` (Chrome Gemini Nano) and `ONLY_IN_CLOUD` (Cloud Gemini) to measure latency, lexical overlap, JSON compliance, and estimated cloud cost avoided.
- **Zero-Redeploy Policy Control (Firebase Remote Config):** Hot-swap `fallback_policy` (`fail_closed` vs. `fail_open`), `cloud_model`, `privacy_strictness`, and `max_output_tokens` live via **Sync RC**.
- **Auditable Routing Decision Log (Firestore + Anonymous Auth):** Persists redacted traces and routing reasons per guest session (`users/{uid}/traces`).
- **Production Dotprompt & SDK Export:** Generates copy-ready Firebase Server Prompt Templates (`.prompt`) and guarded TypeScript `firebase/ai` wrappers.

---

## Firebase Products & Runtime Code Map

| Firebase Service | Implementation File | Role |
|---|---|---|
| **Firebase AI Logic (`firebase/ai`)** | `src/lib/firebase.ts`, `src/lib/hybridEngine.ts` | `getAI(app, { backend: new GoogleAIBackend() })`, `getGenerativeModel()` with `InferenceMode.ONLY_ON_DEVICE` and `InferenceMode.ONLY_IN_CLOUD`, live `response.inferenceSource` inspection |
| **Firebase App Check** | `src/lib/firebase.ts` | Enforced via `ReCaptchaEnterpriseProvider` (Google Cloud Fraud Defense) on production; debug token on localhost |
| **Firebase Remote Config** | `src/lib/firebase.ts`, `src/App.tsx` | Live policy updates (`fallback_policy`, `cloud_model`, `privacy_strictness`, `max_output_tokens`) without redeploying |
| **Cloud Firestore** | `src/lib/hybridEngine.ts`, `firestore.rules` | Scoped per-session audit trail of redacted routing decisions |
| **Firebase Authentication** | `src/lib/firebase.ts` | Zero-friction Anonymous Auth (`signInAnonymously`) |
| **Firebase Hosting** | `firebase.json` | Production HTTPS deployment |

---

## Quick Testing Guide (Judges)

1. Open **https://switchboard-hybrid-ai.web.app** in **Google Chrome (Desktop)** with Chrome Built-in AI enabled (`chrome://flags/#prompt-api` or `#prompt-api-for-gemini-nano-multimodal-input`).
2. **Test Stage A Block:** Select **1. PII & Secret Leak** → click **Run Guarded Dispatch** (blocked locally in <1ms; zero cloud bytes sent).
3. **Test Stage B Semantic Block:** Select **2. Semantic-Only Secret** → click **Run Guarded Dispatch** (Stage A passes; local Nano blocks cloud escalation).
4. **Test Offline Execution:** Open Chrome DevTools → **Network** → **Offline** → select **3. Offline Release Notes** → click **Run Guarded Dispatch** (completes 100% locally via `ON_DEVICE`).
5. **Test Parity Lab & Export:** Switch to **Parity Lab** with **4. Bug Triage JSON**, run the side-by-side race, then export `.prompt` and TypeScript code from **Dotprompt Export**.
6. *(On browsers without Chrome Nano enabled, Switchboard detects unavailability gracefully and enforces Remote Config `fallback_policy="fail_closed"`.)*

---

## Local Setup

```bash
git clone [https://github.com/rshirley3893-lab/switchboard-hybrid-ai.git](https://github.com/rshirley3893-lab/switchboard-hybrid-ai.git)
cd switchboard-hybrid-ai
npm install
cp .env.example .env.local
# Fill in your Firebase Web config and Fraud Defense (reCAPTCHA Enterprise) Site Key
npm run dev