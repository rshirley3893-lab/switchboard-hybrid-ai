export interface RegexFinding {
  rule: string;
  matchPreview: string;
  count: number;
}

export interface StageAResult {
  passed: boolean;
  findings: RegexFinding[];
  durationMs: number;
}

export interface StageBResult {
  status: 'passed' | 'blocked' | 'skipped' | 'unavailable';
  reason: string;
  rawVerdict?: string;
  durationMs: number;
}

export interface CostEstimate {
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  tokenSource: 'reported' | 'estimated';
  formulaNote: string;
}

interface PatternRule {
  name: string;
  regex: RegExp;
}

const REGEX_RULES: PatternRule[] = [
  { name: 'Google / Firebase API Key', regex: /\bAIza[0-9A-Za-z\-_]{30,40}\b/g },
  { name: 'OpenAI / Secret Token', regex: /\b(?:sk|rk|pk)_(?:live|test)?[0-9A-Za-z\-_]{16,}\b/g },
  { name: 'JWT Bearer Token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: 'Email Address', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: 'Phone Number', regex: /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g },
  { name: 'Credit Card / PAN', regex: /\b(?:\d[ -]*?){13,16}\b/g },
  { name: 'Private Key Header', regex: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/g },
];

export function runStageARegex(text: string): StageAResult {
  const t0 = performance.now();
  const findings: RegexFinding[] = [];

  for (const rule of REGEX_RULES) {
    const matches = text.match(rule.regex);
    if (matches && matches.length > 0) {
      const sample = matches[0];
      const masked =
        sample.length > 10
          ? `${sample.slice(0, 4)}...${sample.slice(-3)}`
          : '***';
      findings.push({
        rule: rule.name,
        matchPreview: masked,
        count: matches.length,
      });
    }
  }

  return {
    passed: findings.length === 0,
    findings,
    durationMs: Number((performance.now() - t0).toFixed(2)),
  };
}

export function redactSecrets(text: string): string {
  let clean = text;
  for (const rule of REGEX_RULES) {
    clean = clean.replace(rule.regex, `[REDACTED:${rule.name.toUpperCase()}]`);
  }
  return clean;
}

export function buildStageBPrompt(input: string, strictness: 'strict' | 'balanced'): string {
  const scope =
    strictness === 'strict'
      ? 'any personal health/medical info, confidential M&A or financial figures, HR/salary details, private customer records, passwords, or unreleased business secrets'
      : 'clear medical records, credentials, or explicitly marked confidential secrets';

  return [
    'You are a local privacy classifier running on-device.',
    `Decide if the TEXT contains ${scope}.`,
    'Reply ONLY with strict JSON: {"sensitive": true|false, "reason": "short 6-word explanation"}.',
    'TEXT:',
    input,
  ].join('\n');
}

export function parseStageBResponse(raw: string): { sensitive: boolean; reason: string } {
  const trimmed = raw.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        sensitive?: unknown;
        reason?: unknown;
      };
      return {
        sensitive: Boolean(parsed.sensitive),
        reason:
          typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason.trim()
            : parsed.sensitive
              ? 'Flagged by on-device semantic classifier'
              : 'No sensitive context detected locally',
      };
    } catch {
      // fall through to conservative string inspection
    }
  }
  const lower = trimmed.toLowerCase();
  const flagged = lower.includes('"sensitive": true') || lower.includes('sensitive: true') || lower.startsWith('yes');
  return {
    sensitive: flagged,
    reason: flagged
      ? 'Flagged by local Nano semantic scan'
      : 'Cleared by local Nano semantic scan',
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

// Published standard rates for Gemini 3.5 Flash-Lite: $0.30 / 1M input, $2.50 / 1M output
const FLASH_LITE_INPUT_PER_M = 0.3;
const FLASH_LITE_OUTPUT_PER_M = 2.5;

export function estimateCloudCost(
  inputText: string,
  outputText: string,
  reportedInput?: number,
  reportedOutput?: number
): CostEstimate {
  const hasReported =
    typeof reportedInput === 'number' && typeof reportedOutput === 'number';
  const inputTokens = hasReported ? reportedInput : estimateTokens(inputText);
  const outputTokens = hasReported ? reportedOutput : estimateTokens(outputText);

  const estimatedUsd =
    (inputTokens / 1_000_000) * FLASH_LITE_INPUT_PER_M +
    (outputTokens / 1_000_000) * FLASH_LITE_OUTPUT_PER_M;

  return {
    inputTokens,
    outputTokens,
    estimatedUsd,
    tokenSource: hasReported ? 'reported' : 'estimated',
    formulaNote: `Estimate using published gemini-3.5-flash-lite rates ($0.30/1M in, $2.50/1M out) × ${inputTokens} in / ${outputTokens} out tokens (${hasReported ? 'SDK usageMetadata' : '~4 chars/token heuristic'}).`,
  };
}

export function validateJsonOutput(text: string): { valid: boolean; error?: string } {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') {
      return { valid: true };
    }
    return { valid: false, error: 'Parsed JSON is not an object' };
  } catch (e) {
    return {
      valid: false,
      error: e instanceof Error ? e.message : 'Invalid JSON',
    };
  }
}

export function buildDotpromptTemplate(params: {
  cloudModel: string;
  maxOutputTokens: number;
  systemInstruction: string;
  expectJson: boolean;
}): string {
  const outputBlock = params.expectJson
    ? `output:\n  format: json\n  schema:\n    severity(enum, P0, P1, P2): Incident severity\n    component(string): Affected subsystem\n    summary(string): One-line summary\n    needsCloudFallback(boolean): Whether cloud reasoning is required\n`
    : '';

  return `---
model: ${params.cloudModel}
config:
  maxOutputTokens: ${params.maxOutputTokens}
input:
  schema:
    userInput(string): Sanitized developer or end-user payload
${outputBlock}---
{{role "system"}}
${params.systemInstruction || 'Provide a clear, concise response.'}

{{role "user"}}
{{userInput}}`;
}

export function buildSdkSnippet(params: {
  cloudModel: string;
  fallbackPolicy: 'fail_closed' | 'fail_open';
  maxOutputTokens: number;
}): string {
  return `import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';
import { app } from './firebase';

const ai = getAI(app, { backend: new GoogleAIBackend() });

export async function runGuardedPrompt(userInput: string) {
  // 1. Run local ONLY_ON_DEVICE privacy gate BEFORE allowing cloud dispatch
  try {
    const gateModel = getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE });
    const gateRes = await gateModel.generateContent(
      'Return JSON {"sensitive":true|false} for: ' + userInput
    );
    if (gateRes.response.text().includes('true')) {
      // Blocked from cloud — handle strictly on-device instead
      const localModel = getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE });
      const localRes = await localModel.generateContent(userInput);
      return { source: localRes.response.inferenceSource, text: localRes.response.text(), blockedCloud: true };
    }
  } catch (err) {
    // Enforces Remote Config fallback_policy = "${params.fallbackPolicy}"
    if ('${params.fallbackPolicy}' === 'fail_closed') {
      throw new Error('Blocked cloud fallback: on-device privacy gate unavailable (fail_closed).');
    }
  }

  // 2. Explicit cloud dispatch only after local gate passes
  const cloudModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: '${params.cloudModel}',
      generationConfig: { maxOutputTokens: ${params.maxOutputTokens} },
    },
  });
  const res = await cloudModel.generateContent(userInput);
  return { source: res.response.inferenceSource, text: res.response.text(), blockedCloud: false };
}`;
}