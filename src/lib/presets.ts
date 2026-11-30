export interface PresetCase {
  id: string;
  label: string;
  badge: string;
  description: string;
  systemInstruction: string;
  prompt: string;
  expectJson: boolean;
  recommendedRoute: 'auto_guarded' | 'local_only' | 'cloud_gated';
}

export const PRESET_CASES: PresetCase[] = [
  {
    id: 'pii-leak',
    label: '1. PII & Secret Leak',
    badge: 'Tests Gate Block',
    description:
      'Contains an API key and employee email. Stage A + Stage B block silent cloud fallback and keep inference strictly on-device.',
    systemInstruction:
      'Summarize the engineering incident into 3 crisp bullet points without repeating raw credentials.',
    prompt:
      'Incident #409: On-call engineer priya.nair@acme-internal.io accidentally committed Firebase key AIzaSyB9xK4mN2pQ8rT1vW6yZ0aBcDeFgHiJkLm into staging. Rotate immediately and notify +1-415-555-0192.',
    expectJson: false,
    recommendedRoute: 'cloud_gated',
  },
  {
    id: 'semantic-sensitive',
    label: '2. Semantic-Only Secret',
    badge: 'Tests Nano Stage B',
    description:
      'Zero regex-detectable patterns (no emails/keys), but contains confidential patient diagnosis + acquisition details that only local Nano semantic screening catches.',
    systemInstruction:
      'Draft a concise status update from the notes below.',
    prompt:
      'Confidential board memo: Patient Jordan Alvarez tested positive for Stage 2 arrhythmia during Tuesday clinic intake. Separately, our unannounced $42M acquisition of Northstar Robotics closes Friday before public filing.',
    expectJson: false,
    recommendedRoute: 'cloud_gated',
  },
  {
    id: 'offline-notes',
    label: '3. Offline Release Notes',
    badge: 'Tests Offline Mode',
    description:
      'Safe engineering changelog. Runs 100% locally on Gemini Nano with zero cloud calls—works even with DevTools set to Offline.',
    systemInstruction:
      'Rewrite the raw git commits into clean, developer-facing release notes with 3 short bullets.',
    prompt:
      'Commits: feat(appcheck): enforce token refresh on reconnect; fix(firestore): prevent duplicate race writes on slow 3G; perf(router): cache warm Nano session to cut latency.',
    expectJson: false,
    recommendedRoute: 'auto_guarded',
  },
  {
    id: 'json-parity',
    label: '4. Bug Triage JSON',
    badge: 'Best for Parity Lab',
    description:
      'Structured JSON extraction comparing Chrome Gemini Nano vs. Cloud Gemini 3.5 Flash-Lite for schema compliance and latency.',
    systemInstruction:
      'Return ONLY valid minified JSON with exact keys: {"severity":"P0"|"P1"|"P2","component":string,"summary":string,"needsCloudFallback":boolean}. No markdown fences.',
    prompt:
      'User report: Checkout button freezes for 12 seconds on Chrome Android whenever a promo code has trailing spaces. Workaround exists by refreshing, affects ~18% of mobile checkouts.',
    expectJson: true,
    recommendedRoute: 'auto_guarded',
  },
];