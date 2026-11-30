import { getGenerativeModel, InferenceMode } from 'firebase/ai';
import {
  addDoc,
  collection,
  getDocs,
  limit,
  orderBy,
  query,
} from 'firebase/firestore';
import { ai, db, type SwitchboardPolicy } from './firebase';
import {
  buildStageBPrompt,
  estimateCloudCost,
  parseStageBResponse,
  redactSecrets,
  runStageARegex,
  validateJsonOutput,
  type CostEstimate,
  type StageAResult,
  type StageBResult,
} from './privacyGate';

export type DeviceReadinessStatus =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

export interface DeviceReadiness {
  status: DeviceReadinessStatus;
  online: boolean;
  detail: string;
}

export type RequestedRoute = 'auto_guarded' | 'local_only' | 'cloud_gated';

export interface RoutingTrace {
  id: string;
  createdAtMs: number;
  timestamp: string;
  presetId: string;
  requestedRoute: RequestedRoute;
  actualSource: 'on_device' | 'in_cloud' | 'blocked' | 'error';
  decisionReason: string;
  stageA: StageAResult;
  stageB: StageBResult;
  inferenceMs: number;
  totalMs: number;
  policySnapshot: {
    fallbackPolicy: 'fail_closed' | 'fail_open';
    cloudModel: string;
    privacyStrictness: 'strict' | 'balanced';
  };
  costEstimate: CostEstimate;
  cloudCostAvoidedUsd: number;
  jsonValid?: boolean;
  promptPreview: string;
  outputText: string;
}

export interface ParitySide {
  status: 'ok' | 'error' | 'blocked' | 'unavailable';
  source: string;
  latencyMs: number;
  outputText: string;
  errorMessage?: string;
  jsonValid?: boolean;
  costEstimate?: CostEstimate;
}

export interface ParityResult {
  ranAt: string;
  stageA: StageAResult;
  local: ParitySide;
  cloud: ParitySide;
  wordOverlapPct: number;
}

export async function probeDeviceReadiness(): Promise<DeviceReadiness> {
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const lm = (
    globalThis as unknown as {
      LanguageModel?: { availability?: () => Promise<string> };
    }
  ).LanguageModel;

  if (!lm || typeof lm.availability !== 'function') {
    return {
      status: 'unsupported',
      online,
      detail:
        'Chrome Built-in AI API not detected in this browser. Cloud path, regex gate, Remote Config, and fail_closed enforcement remain testable.',
    };
  }

  try {
    const raw = (await lm.availability()).toLowerCase();
    if (raw === 'available' || raw === 'readily') {
      return {
        status: 'available',
        online,
        detail: 'Chrome on-device Gemini Nano is ready for zero-network inference.',
      };
    }
    if (raw === 'downloadable' || raw === 'after-download') {
      return {
        status: 'downloadable',
        online,
        detail: 'Gemini Nano is downloadable on this Chrome device (first call triggers download).',
      };
    }
    if (raw === 'downloading') {
      return {
        status: 'downloading',
        online,
        detail: 'Gemini Nano model weights are currently downloading in Chrome.',
      };
    }
    return {
      status: 'unavailable',
      online,
      detail: `Chrome reported on-device status "${raw}". Hardware or flag requirements may not be met.`,
    };
  } catch (err) {
    return {
      status: 'unavailable',
      online,
      detail: err instanceof Error ? err.message : 'Unable to probe Chrome LanguageModel API.',
    };
  }
}

function normalizeSource(raw: unknown): 'on_device' | 'in_cloud' | 'unknown' {
  const v = String(raw ?? '').toLowerCase();
  if (v.includes('on_device') || v.includes('on-device')) return 'on_device';
  if (v.includes('in_cloud') || v.includes('cloud')) return 'in_cloud';
  return 'unknown';
}

function composePrompt(systemInstruction: string, prompt: string): string {
  return systemInstruction.trim()
    ? `System instructions:\n${systemInstruction.trim()}\n\nUser input:\n${prompt.trim()}`
    : prompt.trim();
}

export async function runGuardedInference(params: {
  presetId: string;
  systemInstruction: string;
  prompt: string;
  requestedRoute: RequestedRoute;
  expectJson: boolean;
  allowLocalFallbackOnBlock: boolean;
  policy: SwitchboardPolicy;
}): Promise<RoutingTrace> {
  const totalStart = performance.now();
  const fullPrompt = composePrompt(params.systemInstruction, params.prompt);

  // Stage A: Deterministic Regex (always runs locally at 0ms)
  const stageA = runStageARegex(params.prompt);

  let stageB: StageBResult = {
    status: 'skipped',
    reason: 'Not needed for local-only route',
    durationMs: 0,
  };

  // Helper to execute strictly on-device via Firebase AI Logic
  const executeLocal = async (decisionReason: string): Promise<RoutingTrace> => {
    const infStart = performance.now();
    try {
      const localModel = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
      });
      const res = await localModel.generateContent(fullPrompt);
      const outputText = res.response.text().trim();
      const inferenceMs = Math.round(performance.now() - infStart);
      const costEstimate = estimateCloudCost(fullPrompt, outputText);
      const jsonCheck = params.expectJson ? validateJsonOutput(outputText) : undefined;

      return {
        id: crypto.randomUUID(),
        createdAtMs: Date.now(),
        timestamp: new Date().toLocaleTimeString(),
        presetId: params.presetId,
        requestedRoute: params.requestedRoute,
        actualSource: normalizeSource(res.response.inferenceSource) === 'in_cloud' ? 'in_cloud' : 'on_device',
        decisionReason,
        stageA,
        stageB,
        inferenceMs,
        totalMs: Math.round(performance.now() - totalStart),
        policySnapshot: {
          fallbackPolicy: params.policy.fallbackPolicy,
          cloudModel: params.policy.cloudModel,
          privacyStrictness: params.policy.privacyStrictness,
        },
        costEstimate,
        cloudCostAvoidedUsd: costEstimate.estimatedUsd,
        jsonValid: jsonCheck?.valid,
        promptPreview: redactSecrets(params.prompt).slice(0, 140),
        outputText,
      };
    } catch (err) {
      return {
        id: crypto.randomUUID(),
        createdAtMs: Date.now(),
        timestamp: new Date().toLocaleTimeString(),
        presetId: params.presetId,
        requestedRoute: params.requestedRoute,
        actualSource: 'error',
        decisionReason: `Local ONLY_ON_DEVICE failed: ${err instanceof Error ? err.message : String(err)}`,
        stageA,
        stageB,
        inferenceMs: Math.round(performance.now() - infStart),
        totalMs: Math.round(performance.now() - totalStart),
        policySnapshot: {
          fallbackPolicy: params.policy.fallbackPolicy,
          cloudModel: params.policy.cloudModel,
          privacyStrictness: params.policy.privacyStrictness,
        },
        costEstimate: estimateCloudCost(fullPrompt, ''),
        cloudCostAvoidedUsd: 0,
        promptPreview: redactSecrets(params.prompt).slice(0, 140),
        outputText: `On-device execution failed (${err instanceof Error ? err.message : String(err)}). No silent cloud fallback was attempted.`,
      };
    }
  };

  // Route 1: Strict Local Only
  if (params.requestedRoute === 'local_only') {
    return executeLocal('User enforced ONLY_ON_DEVICE — zero cloud dispatch permitted.');
  }

  // Route 2: Auto Guarded Hybrid — try local first if available & online/offline
  if (params.requestedRoute === 'auto_guarded') {
    const readiness = await probeDeviceReadiness();
    if (readiness.status === 'available') {
      stageB = {
        status: 'skipped',
        reason: 'Prompt kept on-device directly; no cloud escalation requested.',
        durationMs: 0,
      };
      return executeLocal(
        readiness.online
          ? 'Auto-Guarded Hybrid kept request local on Chrome Gemini Nano (0 cloud tokens billed).'
          : 'Device is offline — fulfilled 100% locally via Firebase AI Logic ONLY_ON_DEVICE.'
      );
    }
  }

  // Route 3 (or Auto Hybrid fallback when Nano unavailable): Cloud escalation MUST pass Two-Stage Gate
  if (!stageA.passed) {
    stageB = {
      status: 'skipped',
      reason: 'Short-circuited after Stage A deterministic regex match.',
      durationMs: 0,
    };
    const rules = stageA.findings.map((f) => f.rule).join(', ');
    if (params.allowLocalFallbackOnBlock) {
      return executeLocal(
        `Stage A blocked cloud dispatch (${rules}). Rerouted strictly to ONLY_ON_DEVICE.`
      );
    }
    return {
      id: crypto.randomUUID(),
      createdAtMs: Date.now(),
      timestamp: new Date().toLocaleTimeString(),
      presetId: params.presetId,
      requestedRoute: params.requestedRoute,
      actualSource: 'blocked',
      decisionReason: `Blocked BEFORE cloud dispatch by Stage A deterministic regex (${rules}).`,
      stageA,
      stageB,
      inferenceMs: 0,
      totalMs: Math.round(performance.now() - totalStart),
      policySnapshot: {
        fallbackPolicy: params.policy.fallbackPolicy,
        cloudModel: params.policy.cloudModel,
        privacyStrictness: params.policy.privacyStrictness,
      },
      costEstimate: estimateCloudCost(fullPrompt, ''),
      cloudCostAvoidedUsd: estimateCloudCost(fullPrompt, '').estimatedUsd,
      promptPreview: redactSecrets(params.prompt).slice(0, 140),
      outputText: `CLOUD DISPATCH BLOCKED.\n\nDetected locally in ${stageA.durationMs}ms: ${rules}.\nZero bytes were sent to Cloud Gemini.`,
    };
  }

  // Stage B: On-Device Semantic Scan via ONLY_ON_DEVICE before allowing Cloud
  const stageBStart = performance.now();
  try {
    const gateModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
    });
    const gateRes = await gateModel.generateContent(
      buildStageBPrompt(params.prompt, params.policy.privacyStrictness)
    );
    const rawVerdict = gateRes.response.text().trim();
    const parsed = parseStageBResponse(rawVerdict);
    stageB = {
      status: parsed.sensitive ? 'blocked' : 'passed',
      reason: parsed.reason,
      rawVerdict,
      durationMs: Math.round(performance.now() - stageBStart),
    };
  } catch (err) {
    stageB = {
      status: 'unavailable',
      reason: `On-device Nano gate unavailable (${err instanceof Error ? err.message : 'unsupported browser'})`,
      durationMs: Math.round(performance.now() - stageBStart),
    };

    if (params.policy.fallbackPolicy === 'fail_closed') {
      return {
        id: crypto.randomUUID(),
        createdAtMs: Date.now(),
        timestamp: new Date().toLocaleTimeString(),
        presetId: params.presetId,
        requestedRoute: params.requestedRoute,
        actualSource: 'blocked',
        decisionReason:
          'Blocked by Remote Config fallback_policy="fail_closed": on-device semantic gate unavailable, so silent cloud fallback was denied.',
        stageA,
        stageB,
        inferenceMs: 0,
        totalMs: Math.round(performance.now() - totalStart),
        policySnapshot: {
          fallbackPolicy: params.policy.fallbackPolicy,
          cloudModel: params.policy.cloudModel,
          privacyStrictness: params.policy.privacyStrictness,
        },
        costEstimate: estimateCloudCost(fullPrompt, ''),
        cloudCostAvoidedUsd: 0,
        promptPreview: redactSecrets(params.prompt).slice(0, 140),
        outputText:
          'CLOUD DISPATCH BLOCKED BY REMOTE CONFIG (fallback_policy = "fail_closed").\n\nOn-device semantic screening could not run on this browser. Flip fallback_policy to "fail_open" in Firebase Remote Config and click Sync RC to permit regex-only cloud fallback without redeploying.',
      };
    }
  }

  if (stageB.status === 'blocked') {
    if (params.allowLocalFallbackOnBlock) {
      return executeLocal(
        `Stage B (Nano semantic gate) blocked cloud dispatch: "${stageB.reason}". Completed strictly on-device instead.`
      );
    }
    return {
      id: crypto.randomUUID(),
      createdAtMs: Date.now(),
      timestamp: new Date().toLocaleTimeString(),
      presetId: params.presetId,
      requestedRoute: params.requestedRoute,
      actualSource: 'blocked',
      decisionReason: `Blocked BEFORE cloud dispatch by Stage B local Nano scan: ${stageB.reason}`,
      stageA,
      stageB,
      inferenceMs: 0,
      totalMs: Math.round(performance.now() - totalStart),
      policySnapshot: {
        fallbackPolicy: params.policy.fallbackPolicy,
        cloudModel: params.policy.cloudModel,
        privacyStrictness: params.policy.privacyStrictness,
      },
      costEstimate: estimateCloudCost(fullPrompt, ''),
      cloudCostAvoidedUsd: estimateCloudCost(fullPrompt, '').estimatedUsd,
      promptPreview: redactSecrets(params.prompt).slice(0, 140),
      outputText: `CLOUD DISPATCH BLOCKED BY ON-DEVICE NANO GATE.\n\nReason: ${stageB.reason}\nZero bytes were sent to Cloud Gemini.`,
    };
  }

  // Stage A + Stage B Cleared (or fail_open allowed) -> Explicit Cloud Dispatch
  const infStart = performance.now();
  try {
    const cloudModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: params.policy.cloudModel,
        generationConfig: { maxOutputTokens: params.policy.maxOutputTokens },
      },
    });
    const res = await cloudModel.generateContent(fullPrompt);
    const outputText = res.response.text().trim();
    const inferenceMs = Math.round(performance.now() - infStart);
    const usage = res.response.usageMetadata;
    const costEstimate = estimateCloudCost(
      fullPrompt,
      outputText,
      usage?.promptTokenCount,
      usage?.candidatesTokenCount
    );
    const jsonCheck = params.expectJson ? validateJsonOutput(outputText) : undefined;

    const reasonPrefix =
      stageB.status === 'unavailable'
        ? 'Stage A regex passed; Remote Config fallback_policy="fail_open" allowed cloud escalation.'
        : 'Stage A regex + Stage B local Nano gate cleared; explicitly dispatched to Cloud Gemini.';

    return {
      id: crypto.randomUUID(),
      createdAtMs: Date.now(),
      timestamp: new Date().toLocaleTimeString(),
      presetId: params.presetId,
      requestedRoute: params.requestedRoute,
      actualSource: normalizeSource(res.response.inferenceSource) === 'on_device' ? 'on_device' : 'in_cloud',
      decisionReason: `${reasonPrefix} Model: ${params.policy.cloudModel}.`,
      stageA,
      stageB,
      inferenceMs,
      totalMs: Math.round(performance.now() - totalStart),
      policySnapshot: {
        fallbackPolicy: params.policy.fallbackPolicy,
        cloudModel: params.policy.cloudModel,
        privacyStrictness: params.policy.privacyStrictness,
      },
      costEstimate,
      cloudCostAvoidedUsd: 0,
      jsonValid: jsonCheck?.valid,
      promptPreview: redactSecrets(params.prompt).slice(0, 140),
      outputText,
    };
  } catch (err) {
    return {
      id: crypto.randomUUID(),
      createdAtMs: Date.now(),
      timestamp: new Date().toLocaleTimeString(),
      presetId: params.presetId,
      requestedRoute: params.requestedRoute,
      actualSource: 'error',
      decisionReason: `Cloud ONLY_IN_CLOUD failed: ${err instanceof Error ? err.message : String(err)}`,
      stageA,
      stageB,
      inferenceMs: Math.round(performance.now() - infStart),
      totalMs: Math.round(performance.now() - totalStart),
      policySnapshot: {
        fallbackPolicy: params.policy.fallbackPolicy,
        cloudModel: params.policy.cloudModel,
        privacyStrictness: params.policy.privacyStrictness,
      },
      costEstimate: estimateCloudCost(fullPrompt, ''),
      cloudCostAvoidedUsd: 0,
      promptPreview: redactSecrets(params.prompt).slice(0, 140),
      outputText: `Cloud execution failed (${err instanceof Error ? err.message : String(err)}). Check network connectivity or App Check token.`,
    };
  }
}

function computeWordOverlap(a: string, b: string): number {
  const wordsA = new Set(a.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  const wordsB = new Set(b.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let shared = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) shared++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  return Math.round((shared / union) * 100);
}

export async function runParityBenchmark(params: {
  systemInstruction: string;
  prompt: string;
  expectJson: boolean;
  allowSecretsToCloud: boolean;
  policy: SwitchboardPolicy;
}): Promise<ParityResult> {
  const fullPrompt = composePrompt(params.systemInstruction, params.prompt);
  const stageA = runStageARegex(params.prompt);

  const runLocal = async (): Promise<ParitySide> => {
    const t0 = performance.now();
    try {
      const model = getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE });
      const res = await model.generateContent(fullPrompt);
      const text = res.response.text().trim();
      const jsonCheck = params.expectJson ? validateJsonOutput(text) : undefined;
      return {
        status: 'ok',
        source: String(res.response.inferenceSource ?? 'on_device'),
        latencyMs: Math.round(performance.now() - t0),
        outputText: text,
        jsonValid: jsonCheck?.valid,
        costEstimate: estimateCloudCost(fullPrompt, text),
      };
    } catch (err) {
      return {
        status: 'unavailable',
        source: 'unavailable',
        latencyMs: Math.round(performance.now() - t0),
        outputText: '',
        errorMessage: err instanceof Error ? err.message : 'On-device model unavailable.',
      };
    }
  };

  const runCloud = async (): Promise<ParitySide> => {
    if (!stageA.passed && !params.allowSecretsToCloud) {
      const rules = stageA.findings.map((f) => f.rule).join(', ');
      return {
        status: 'blocked',
        source: 'blocked',
        latencyMs: 0,
        outputText: '',
        errorMessage: `Stage A gate blocked cloud benchmark (${rules}). Check "Override gate for synthetic test" only if using dummy test data.`,
      };
    }
    const t0 = performance.now();
    try {
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: params.policy.cloudModel,
          generationConfig: { maxOutputTokens: params.policy.maxOutputTokens },
        },
      });
      const res = await model.generateContent(fullPrompt);
      const text = res.response.text().trim();
      const usage = res.response.usageMetadata;
      const jsonCheck = params.expectJson ? validateJsonOutput(text) : undefined;
      return {
        status: 'ok',
        source: String(res.response.inferenceSource ?? 'in_cloud'),
        latencyMs: Math.round(performance.now() - t0),
        outputText: text,
        jsonValid: jsonCheck?.valid,
        costEstimate: estimateCloudCost(
          fullPrompt,
          text,
          usage?.promptTokenCount,
          usage?.candidatesTokenCount
        ),
      };
    } catch (err) {
      return {
        status: 'error',
        source: 'error',
        latencyMs: Math.round(performance.now() - t0),
        outputText: '',
        errorMessage: err instanceof Error ? err.message : 'Cloud request failed.',
      };
    }
  };

  const [local, cloud] = await Promise.all([runLocal(), runCloud()]);
  const wordOverlapPct =
    local.status === 'ok' && cloud.status === 'ok'
      ? computeWordOverlap(local.outputText, cloud.outputText)
      : 0;

  return {
    ranAt: new Date().toLocaleTimeString(),
    stageA,
    local,
    cloud,
    wordOverlapPct,
  };
}

export async function persistTraceToFirestore(
  uid: string,
  trace: RoutingTrace
): Promise<void> {
  // Store strictly redacted previews & metadata — never raw secrets
  await addDoc(collection(db, 'users', uid, 'traces'), {
    ...trace,
    outputText: trace.outputText.slice(0, 600),
  });
}

export async function loadTracesFromFirestore(uid: string): Promise<RoutingTrace[]> {
  const q = query(
    collection(db, 'users', uid, 'traces'),
    orderBy('createdAtMs', 'desc'),
    limit(25)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as RoutingTrace);
}