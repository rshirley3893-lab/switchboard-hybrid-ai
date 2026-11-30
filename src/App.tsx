import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  Cpu,
  FileCode2,
  GitCompare,
  Info,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import {
  ensureGuestSession,
  syncRemotePolicy,
  verifyAppCheckToken,
  type SwitchboardPolicy,
} from './lib/firebase';
import { PRESET_CASES } from './lib/presets';
import {
  buildDotpromptTemplate,
  buildSdkSnippet,
  runStageARegex,
} from './lib/privacyGate';
import {
  loadTracesFromFirestore,
  persistTraceToFirestore,
  probeDeviceReadiness,
  runGuardedInference,
  runParityBenchmark,
  type DeviceReadiness,
  type ParityResult,
  type RequestedRoute,
  type RoutingTrace,
} from './lib/hybridEngine';

type TabId = 'router' | 'parity' | 'logs' | 'export';

const DEFAULT_POLICY: SwitchboardPolicy = {
  fallbackPolicy: 'fail_closed',
  cloudModel: 'gemini-3.5-flash-lite',
  privacyStrictness: 'strict',
  maxOutputTokens: 512,
  lastSyncedAt: '—',
  source: 'defaults',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('router');

  // System telemetry state
  const [uid, setUid] = useState<string | null>(null);
  const [appCheckVerified, setAppCheckVerified] = useState<boolean | null>(null);
  const [policy, setPolicy] = useState<SwitchboardPolicy>(DEFAULT_POLICY);
  const [readiness, setReadiness] = useState<DeviceReadiness>({
    status: 'unavailable',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    detail: 'Checking Chrome Built-in AI...',
  });
  const [syncingRc, setSyncingRc] = useState(false);

  // Prompt & routing controls
  const [selectedPresetId, setSelectedPresetId] = useState<string>(PRESET_CASES[0].id);
  const [systemInstruction, setSystemInstruction] = useState<string>(
    PRESET_CASES[0].systemInstruction
  );
  const [prompt, setPrompt] = useState<string>(PRESET_CASES[0].prompt);
  const [expectJson, setExpectJson] = useState<boolean>(PRESET_CASES[0].expectJson);
  const [requestedRoute, setRequestedRoute] = useState<RequestedRoute>(
    PRESET_CASES[0].recommendedRoute
  );
  const [allowLocalFallbackOnBlock, setAllowLocalFallbackOnBlock] = useState<boolean>(false);

  // Execution results
  const [runningRouter, setRunningRouter] = useState(false);
  const [latestTrace, setLatestTrace] = useState<RoutingTrace | null>(null);
  const [traces, setTraces] = useState<RoutingTrace[]>([]);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);

  // Parity Lab state
  const [runningParity, setRunningParity] = useState(false);
  const [parityResult, setParityResult] = useState<ParityResult | null>(null);
  const [allowSecretsInParity, setAllowSecretsInParity] = useState(false);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live regex preview as you type
  const liveStageA = useMemo(() => runStageARegex(prompt), [prompt]);

  const boot = async () => {
    const dev = await probeDeviceReadiness();
    setReadiness(dev);

    try {
      const user = await ensureGuestSession();
      setUid(user.uid);
      const [acOk, cfg, saved] = await Promise.all([
        verifyAppCheckToken(),
        syncRemotePolicy(),
        loadTracesFromFirestore(user.uid).catch(() => []),
      ]);
      setAppCheckVerified(acOk);
      setPolicy(cfg);
      if (saved.length > 0) {
        setTraces(saved);
        setSelectedLogId(saved[0].id);
      }
    } catch (err) {
      console.warn('Bootstrap notice:', err);
    }
  };

  useEffect(() => {
    void boot();
    const updateNet = () => {
      void probeDeviceReadiness().then(setReadiness);
    };
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
    return () => {
      window.removeEventListener('online', updateNet);
      window.removeEventListener('offline', updateNet);
    };
  }, []);

  const handleSyncRemoteConfig = async () => {
    setSyncingRc(true);
    try {
      const [cfg, dev] = await Promise.all([
        syncRemotePolicy(),
        probeDeviceReadiness(),
      ]);
      setPolicy(cfg);
      setReadiness(dev);
    } finally {
      setSyncingRc(false);
    }
  };

  const applyPreset = (presetId: string) => {
    const found = PRESET_CASES.find((p) => p.id === presetId);
    if (!found) return;
    setSelectedPresetId(found.id);
    setSystemInstruction(found.systemInstruction);
    setPrompt(found.prompt);
    setExpectJson(found.expectJson);
    setRequestedRoute(found.recommendedRoute);
  };

  const handleRunRouter = async () => {
    if (!prompt.trim()) return;
    setRunningRouter(true);
    try {
      const trace = await runGuardedInference({
        presetId: selectedPresetId,
        systemInstruction,
        prompt,
        requestedRoute,
        expectJson,
        allowLocalFallbackOnBlock,
        policy,
      });
      setLatestTrace(trace);
      setTraces((prev) => [trace, ...prev]);
      setSelectedLogId(trace.id);
      if (uid && navigator.onLine) {
        void persistTraceToFirestore(uid, trace).catch((e) =>
          console.warn('Firestore trace save skipped:', e)
        );
      }
    } finally {
      setRunningRouter(false);
    }
  };

  const handleRunParity = async () => {
    if (!prompt.trim()) return;
    setRunningParity(true);
    try {
      const result = await runParityBenchmark({
        systemInstruction,
        prompt,
        expectJson,
        allowSecretsToCloud: allowSecretsInParity,
        policy,
      });
      setParityResult(result);
    } finally {
      setRunningParity(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const sessionStats = useMemo(() => {
    const localCount = traces.filter((t) => t.actualSource === 'on_device').length;
    const cloudCount = traces.filter((t) => t.actualSource === 'in_cloud').length;
    const blockedCount = traces.filter((t) => t.actualSource === 'blocked').length;
    const estAvoidedUsd = traces.reduce((acc, t) => acc + (t.cloudCostAvoidedUsd || 0), 0);
    return { localCount, cloudCount, blockedCount, estAvoidedUsd };
  }, [traces]);

  const selectedLog = useMemo(
    () => traces.find((t) => t.id === selectedLogId) ?? traces[0] ?? null,
    [traces, selectedLogId]
  );

  const dotpromptText = useMemo(
    () =>
      buildDotpromptTemplate({
        cloudModel: policy.cloudModel,
        maxOutputTokens: policy.maxOutputTokens,
        systemInstruction,
        expectJson,
      }),
    [policy.cloudModel, policy.maxOutputTokens, systemInstruction, expectJson]
  );

  const sdkSnippetText = useMemo(
    () =>
      buildSdkSnippet({
        cloudModel: policy.cloudModel,
        fallbackPolicy: policy.fallbackPolicy,
        maxOutputTokens: policy.maxOutputTokens,
      }),
    [policy.cloudModel, policy.fallbackPolicy, policy.maxOutputTokens]
  );

  return (
    <div className="app-shell">
      {/* Top DevTools Telemetry Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Zap size={18} strokeWidth={2.5} />
          </div>
          <div>
            <div className="brand-title">Switchboard</div>
            <div className="brand-sub">
              Hybrid AI Logic DevTools · Pre-Dispatch Privacy Gate &amp; Parity Workbench
            </div>
          </div>
        </div>

        <div className="status-strip">
          <span
            className={`pill ${
              readiness.status === 'available' ? 'pill-local' : 'pill-warn'
            }`}
            title={readiness.detail}
          >
            <Cpu size={13} />
            Chrome Nano: <strong className="mono">{readiness.status}</strong>
          </span>

          <span className={`pill ${readiness.online ? 'pill-ok' : 'pill-warn'}`}>
            {readiness.online ? <Wifi size={13} /> : <WifiOff size={13} />}
            {readiness.online ? 'Online' : 'Offline Mode'}
          </span>

          <span
            className={`pill ${
              appCheckVerified === true
                ? 'pill-ok'
                : appCheckVerified === false
                  ? 'pill-danger'
                  : ''
            }`}
          >
            <Lock size={13} />
            App Check:{' '}
            <strong className="mono">
              {appCheckVerified === true
                ? 'VERIFIED'
                : appCheckVerified === false
                  ? 'FAILED'
                  : 'CHECKING'}
            </strong>
          </span>

          <span
            className={`pill ${
              policy.fallbackPolicy === 'fail_closed' ? 'pill-cloud' : 'pill-warn'
            }`}
            title={`Remote Config (${policy.source}) synced at ${policy.lastSyncedAt}`}
          >
            Policy: <strong className="mono">{policy.fallbackPolicy}</strong>
          </span>

          <button
            className="btn btn-sm"
            onClick={handleSyncRemoteConfig}
            disabled={syncingRc}
            title="Fetch live Firebase Remote Config without redeploying"
          >
            <RefreshCw size={13} className={syncingRc ? 'spin' : ''} />
            Sync RC
          </button>
        </div>
      </header>

      {/* Navigation + Live Remote Config Strip */}
      <nav className="nav-bar">
        <div className="tabs">
          <button
            className={`tab-btn ${activeTab === 'router' ? 'active' : ''}`}
            onClick={() => setActiveTab('router')}
          >
            <ShieldCheck size={15} />
            Guarded Router
          </button>
          <button
            className={`tab-btn ${activeTab === 'parity' ? 'active' : ''}`}
            onClick={() => setActiveTab('parity')}
          >
            <GitCompare size={15} />
            Parity Lab
          </button>
          <button
            className={`tab-btn ${activeTab === 'logs' ? 'active' : ''}`}
            onClick={() => setActiveTab('logs')}
          >
            <Activity size={15} />
            Decision Log
            <span className="tab-count mono">{traces.length}</span>
          </button>
          <button
            className={`tab-btn ${activeTab === 'export' ? 'active' : ''}`}
            onClick={() => setActiveTab('export')}
          >
            <FileCode2 size={15} />
            Dotprompt Export
          </button>
        </div>

        <div className="rc-summary mono">
          <span>model={policy.cloudModel}</span>
          <span>·</span>
          <span>strictness={policy.privacyStrictness}</span>
          <span>·</span>
          <span>maxTokens={policy.maxOutputTokens}</span>
          <span>·</span>
          <span>synced {policy.lastSyncedAt}</span>
        </div>
      </nav>

      <main className="main">
        {/* Graceful degradation banner if judge browser lacks Nano */}
        {readiness.status !== 'available' && (
          <div className="banner banner-warn">
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>On-Device Model Not Active on This Browser ({readiness.status}):</strong>{' '}
              {readiness.detail} Switchboard remains fully inspectable—notice how Remote Config{' '}
              <code className="mono">fallback_policy={policy.fallbackPolicy}</code> controls whether
              cloud escalation is blocked or permitted when local screening cannot run.
            </div>
          </div>
        )}

        {/* TAB 1: GUARDED ROUTER */}
        {activeTab === 'router' && (
          <div className="grid-2">
            {/* Left: Prompt + Routing Controls */}
            <section className="card">
              <div className="card-header">
                <div className="card-title">
                  <Terminal size={15} />
                  Test Payload &amp; Dispatch Policy
                </div>
                <span className="muted">1-click scenarios</span>
              </div>

              <div className="preset-row">
                {PRESET_CASES.map((p) => (
                  <button
                    key={p.id}
                    className={`preset-btn ${selectedPresetId === p.id ? 'selected' : ''}`}
                    onClick={() => applyPreset(p.id)}
                    title={p.description}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="field-label">System Instruction</label>
                <textarea
                  rows={2}
                  value={systemInstruction}
                  onChange={(e) => setSystemInstruction(e.target.value)}
                />
              </div>

              <div>
                <div className="card-header" style={{ marginBottom: 6 }}>
                  <label className="field-label" style={{ margin: 0 }}>
                    User Prompt (Scanned Locally Before Dispatch)
                  </label>
                  <span
                    className={`pill ${liveStageA.passed ? 'pill-ok' : 'pill-danger'}`}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    {liveStageA.passed
                      ? 'Stage A Regex: Clear'
                      : `Stage A Regex: ${liveStageA.findings.length} match(es)`}
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </div>

              <div className="controls-row">
                <div style={{ flex: 1, minWidth: 210 }}>
                  <label className="field-label">Requested Inference Route</label>
                  <select
                    value={requestedRoute}
                    onChange={(e) => setRequestedRoute(e.target.value as RequestedRoute)}
                  >
                    <option value="cloud_gated">
                      Cloud Escalation (Enforce 2-Stage Local Gate)
                    </option>
                    <option value="auto_guarded">
                      Auto-Guarded Hybrid (Prefer On-Device → Gated Cloud)
                    </option>
                    <option value="local_only">
                      Strict Local Only (ONLY_ON_DEVICE · Zero Network)
                    </option>
                  </select>
                </div>
              </div>

              <div className="controls-row">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={allowLocalFallbackOnBlock}
                    onChange={(e) => setAllowLocalFallbackOnBlock(e.target.checked)}
                  />
                  If cloud blocked, complete locally on Nano
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={expectJson}
                    onChange={(e) => setExpectJson(e.target.checked)}
                  />
                  Validate JSON output
                </label>
              </div>

              <div className="controls-row">
                <button
                  className="btn btn-primary"
                  onClick={handleRunRouter}
                  disabled={runningRouter || !prompt.trim()}
                >
                  <Play size={14} />
                  {runningRouter ? 'Running Gate & Inference...' : 'Run Guarded Dispatch'}
                </button>
                <span className="muted mono">
                  Session: {uid ? `${uid.slice(0, 8)}...` : 'connecting'}
                </span>
              </div>
            </section>

            {/* Right: Live Pipeline + Output */}
            <section className="card">
              <div className="card-header">
                <div className="card-title">
                  {latestTrace?.actualSource === 'blocked' ? (
                    <ShieldAlert size={16} color="#ef4444" />
                  ) : latestTrace?.actualSource === 'on_device' ? (
                    <Cpu size={16} color="#ff9100" />
                  ) : (
                    <Cloud size={16} color="#4285f4" />
                  )}
                  Execution Trace &amp; Output
                </div>
                {latestTrace && (
                  <span
                    className={`pill mono ${
                      latestTrace.actualSource === 'on_device'
                        ? 'pill-local'
                        : latestTrace.actualSource === 'in_cloud'
                          ? 'pill-cloud'
                          : 'pill-danger'
                    }`}
                  >
                    {latestTrace.actualSource.toUpperCase()} · {latestTrace.totalMs}ms
                  </span>
                )}
              </div>

              {/* 3-Stage Pipeline Visualization */}
              <div className="pipeline">
                <div
                  className={`step-box ${
                    !latestTrace
                      ? ''
                      : latestTrace.stageA.passed
                        ? 'pass'
                        : 'block'
                  }`}
                >
                  <div className="step-title">Stage A · Regex Gate</div>
                  <div className="step-value">
                    {!latestTrace
                      ? 'Waiting'
                      : latestTrace.stageA.passed
                        ? `PASS (${latestTrace.stageA.durationMs}ms)`
                        : `BLOCKED (${latestTrace.stageA.findings.length} hits)`}
                  </div>
                  <div className="muted">
                    {latestTrace && !latestTrace.stageA.passed
                      ? latestTrace.stageA.findings.map((f) => f.rule).join(', ')
                      : 'API keys, JWTs, emails, phones'}
                  </div>
                </div>

                <div
                  className={`step-box ${
                    !latestTrace
                      ? ''
                      : latestTrace.stageB.status === 'passed'
                        ? 'pass'
                        : latestTrace.stageB.status === 'blocked'
                          ? 'block'
                          : latestTrace.stageB.status === 'unavailable'
                            ? 'block'
                            : ''
                  }`}
                >
                  <div className="step-title">Stage B · Nano Semantic</div>
                  <div className="step-value">
                    {!latestTrace
                      ? 'Waiting'
                      : `${latestTrace.stageB.status.toUpperCase()} (${latestTrace.stageB.durationMs}ms)`}
                  </div>
                  <div className="muted">
                    {latestTrace ? latestTrace.stageB.reason : 'ONLY_ON_DEVICE context check'}
                  </div>
                </div>

                <div
                  className={`step-box ${
                    !latestTrace
                      ? ''
                      : latestTrace.actualSource === 'on_device'
                        ? 'local'
                        : latestTrace.actualSource === 'in_cloud'
                          ? 'cloud'
                          : 'block'
                  }`}
                >
                  <div className="step-title">Stage C · Final Dispatch</div>
                  <div className="step-value">
                    {!latestTrace
                      ? 'Waiting'
                      : latestTrace.actualSource === 'on_device'
                        ? `ON_DEVICE (${latestTrace.inferenceMs}ms)`
                        : latestTrace.actualSource === 'in_cloud'
                          ? `IN_CLOUD (${latestTrace.inferenceMs}ms)`
                          : latestTrace.actualSource.toUpperCase()}
                  </div>
                  <div className="muted">
                    {latestTrace
                      ? latestTrace.actualSource === 'in_cloud'
                        ? latestTrace.policySnapshot.cloudModel
                        : 'Zero cloud prompt bytes'
                      : 'Firebase AI Logic SDK'}
                  </div>
                </div>
              </div>

              {latestTrace && (
                <div className="banner banner-warn" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text)' }}>
                  <Info size={15} style={{ flexShrink: 0, marginTop: 2, color: '#ffc400' }} />
                  <div>
                    <strong>Routing Decision:</strong> {latestTrace.decisionReason}
                    {typeof latestTrace.jsonValid === 'boolean' && (
                      <>
                        {' '}
                        ·{' '}
                        <strong style={{ color: latestTrace.jsonValid ? '#86efac' : '#fca5a5' }}>
                          JSON {latestTrace.jsonValid ? 'VALID' : 'INVALID'}
                        </strong>
                      </>
                    )}
                  </div>
                </div>
              )}

              <div className="output-box mono">
                {latestTrace
                  ? latestTrace.outputText
                  : 'Select one of the 4 test presets on the left and click "Run Guarded Dispatch" to inspect live Firebase AI Logic routing.'}
              </div>

              {latestTrace && (
                <div className="controls-row muted mono" title={latestTrace.costEstimate.formulaNote}>
                  <span>
                    Tokens ({latestTrace.costEstimate.tokenSource}): {latestTrace.costEstimate.inputTokens} in /{' '}
                    {latestTrace.costEstimate.outputTokens} out
                  </span>
                  <span>
                    Est. Cloud Cost Avoided: ${latestTrace.cloudCostAvoidedUsd.toFixed(6)}
                  </span>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: PARITY LAB */}
        {activeTab === 'parity' && (
          <>
            <section className="card">
              <div className="card-header">
                <div className="card-title">
                  <GitCompare size={15} />
                  Side-by-Side Parity Lab — ONLY_ON_DEVICE vs. ONLY_IN_CLOUD
                </div>
                <div className="preset-row">
                  {PRESET_CASES.map((p) => (
                    <button
                      key={p.id}
                      className={`preset-btn ${selectedPresetId === p.id ? 'selected' : ''}`}
                      onClick={() => applyPreset(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="controls-row">
                <div className="muted">
                  Races the exact same prompt against Chrome Gemini Nano and Cloud{' '}
                  <code className="mono">{policy.cloudModel}</code> simultaneously to measure
                  latency, JSON schema validity, and output drift.
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  {!liveStageA.passed && (
                    <label className="checkbox-row" style={{ color: '#fca5a5' }}>
                      <input
                        type="checkbox"
                        checked={allowSecretsInParity}
                        onChange={(e) => setAllowSecretsInParity(e.target.checked)}
                      />
                      Override Stage A gate (synthetic test only)
                    </label>
                  )}
                  <button
                    className="btn btn-cloud"
                    onClick={handleRunParity}
                    disabled={runningParity || !prompt.trim()}
                  >
                    <Play size={14} />
                    {runningParity ? 'Racing Local vs. Cloud...' : 'Run Parity Race'}
                  </button>
                </div>
              </div>

              {parityResult && (
                <div className="metric-grid">
                  <div className="metric-card">
                    <div className="metric-label">Local Latency (Nano)</div>
                    <div className="metric-value mono" style={{ color: '#ffc400' }}>
                      {parityResult.local.status === 'ok'
                        ? `${parityResult.local.latencyMs}ms`
                        : parityResult.local.status.toUpperCase()}
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Cloud Latency ({policy.cloudModel})</div>
                    <div className="metric-value mono" style={{ color: '#93c5fd' }}>
                      {parityResult.cloud.status === 'ok'
                        ? `${parityResult.cloud.latencyMs}ms`
                        : parityResult.cloud.status.toUpperCase()}
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Lexical Overlap</div>
                    <div className="metric-value mono">{parityResult.wordOverlapPct}%</div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">JSON Compliance</div>
                    <div className="metric-value mono">
                      {expectJson
                        ? `L:${parityResult.local.jsonValid ? 'OK' : 'NO'} · C:${parityResult.cloud.jsonValid ? 'OK' : 'NO'}`
                        : 'Text Mode'}
                    </div>
                  </div>
                </div>
              )}
            </section>

            <div className="grid-parity">
              <section className="card card-local">
                <div className="card-header">
                  <div className="card-title">
                    <Cpu size={15} color="#ff9100" />
                    On-Device (Chrome Gemini Nano)
                  </div>
                  <span className="pill pill-local mono">
                    {parityResult
                      ? `${parityResult.local.source} · ${parityResult.local.latencyMs}ms`
                      : 'ONLY_ON_DEVICE'}
                  </span>
                </div>
                <div className="output-box mono">
                  {!parityResult
                    ? 'Click "Run Parity Race" to execute locally.'
                    : parityResult.local.status === 'ok'
                      ? parityResult.local.outputText
                      : `Unavailable: ${parityResult.local.errorMessage}`}
                </div>
              </section>

              <section className="card card-cloud">
                <div className="card-header">
                  <div className="card-title">
                    <Cloud size={15} color="#4285f4" />
                    Cloud Fallback ({policy.cloudModel})
                  </div>
                  <span className="pill pill-cloud mono">
                    {parityResult
                      ? `${parityResult.cloud.source} · ${parityResult.cloud.latencyMs}ms`
                      : 'ONLY_IN_CLOUD'}
                  </span>
                </div>
                <div className="output-box mono">
                  {!parityResult
                    ? 'Click "Run Parity Race" to execute in cloud.'
                    : parityResult.cloud.status === 'ok'
                      ? parityResult.cloud.outputText
                      : `${parityResult.cloud.status.toUpperCase()}: ${parityResult.cloud.errorMessage}`}
                </div>
              </section>
            </div>
          </>
        )}

        {/* TAB 3: ROUTING DECISION LOG (FIRESTORE) */}
        {activeTab === 'logs' && (
          <>
            <div className="metric-grid">
              <div className="metric-card">
                <div className="metric-label">On-Device Runs</div>
                <div className="metric-value mono" style={{ color: '#ffc400' }}>
                  {sessionStats.localCount}
                </div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Cloud Escalations</div>
                <div className="metric-value mono" style={{ color: '#93c5fd' }}>
                  {sessionStats.cloudCount}
                </div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Blocked Cloud Leaks</div>
                <div className="metric-value mono" style={{ color: '#fca5a5' }}>
                  {sessionStats.blockedCount}
                </div>
              </div>
              <div
                className="metric-card"
                title="Estimated from published gemini-3.5-flash-lite API rates ($0.30/1M input, $2.50/1M output). Not a billed figure."
              >
                <div className="metric-label">Est. Cloud Cost Avoided *</div>
                <div className="metric-value mono" style={{ color: '#86efac' }}>
                  ${sessionStats.estAvoidedUsd.toFixed(6)}
                </div>
              </div>
            </div>

            <div className="grid-2">
              <section className="card" style={{ overflowX: 'auto' }}>
                <div className="card-header">
                  <div className="card-title">
                    <Activity size={15} />
                    Auditable Routing Decision Log (Persisted to Firestore)
                  </div>
                  <span className="muted">Secrets redacted before save</span>
                </div>
                <table className="log-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Route</th>
                      <th>Actual</th>
                      <th>Latency</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {traces.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted">
                          No runs yet. Execute a prompt in Guarded Router to populate the audit log.
                        </td>
                      </tr>
                    ) : (
                      traces.map((t) => (
                        <tr
                          key={t.id}
                          className={`clickable ${selectedLog?.id === t.id ? 'selected-row' : ''}`}
                          onClick={() => setSelectedLogId(t.id)}
                        >
                          <td className="mono">{t.timestamp}</td>
                          <td className="mono">{t.requestedRoute}</td>
                          <td>
                            <span
                              className={`pill mono ${
                                t.actualSource === 'on_device'
                                  ? 'pill-local'
                                  : t.actualSource === 'in_cloud'
                                    ? 'pill-cloud'
                                    : 'pill-danger'
                              }`}
                              style={{ padding: '2px 7px', fontSize: 11 }}
                            >
                              {t.actualSource}
                            </span>
                          </td>
                          <td className="mono">{t.totalMs}ms</td>
                          <td className="muted">{t.decisionReason.slice(0, 68)}...</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </section>

              <section className="card">
                <div className="card-header">
                  <div className="card-title">Trace Inspector</div>
                  <span className="muted mono">
                    {selectedLog ? selectedLog.id.slice(0, 8) : '—'}
                  </span>
                </div>
                <pre className="code-box" style={{ maxHeight: 420, overflowY: 'auto' }}>
                  {selectedLog
                    ? JSON.stringify(
                        {
                          actualSource: selectedLog.actualSource,
                          requestedRoute: selectedLog.requestedRoute,
                          decisionReason: selectedLog.decisionReason,
                          stageA: selectedLog.stageA,
                          stageB: selectedLog.stageB,
                          policySnapshot: selectedLog.policySnapshot,
                          costEstimate: selectedLog.costEstimate,
                          redactedPromptPreview: selectedLog.promptPreview,
                        },
                        null,
                        2
                      )
                    : 'Click any trace row to inspect its routing decision JSON.'}
                </pre>
              </section>
            </div>
          </>
        )}

        {/* TAB 4: DOTPROMPT & SDK EXPORT */}
        {activeTab === 'export' && (
          <div className="grid-2">
            <section className="card">
              <div className="card-header">
                <div className="card-title">
                  <FileCode2 size={15} />
                  Firebase Server Prompt Template (Dotprompt)
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() => copyText('dotprompt', dotpromptText)}
                >
                  {copiedKey === 'dotprompt' ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === 'dotprompt' ? 'Copied' : 'Copy .prompt'}
                </button>
              </div>
              <div className="muted">
                Ready to paste into Firebase Console → AI Logic → Prompt Templates using your
                current Remote Config model (<code className="mono">{policy.cloudModel}</code>) and
                schema settings.
              </div>
              <pre className="code-box">{dotpromptText}</pre>
            </section>

            <section className="card">
              <div className="card-header">
                <div className="card-title">
                  <Terminal size={15} />
                  Guarded Firebase AI Logic Wrapper (TypeScript)
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() => copyText('sdk', sdkSnippetText)}
                >
                  {copiedKey === 'sdk' ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === 'sdk' ? 'Copied' : 'Copy TS'}
                </button>
              </div>
              <div className="muted">
                Wraps <code className="mono">firebase/ai</code> so local privacy screening runs
                before cloud dispatch, honoring Remote Config{' '}
                <code className="mono">fallback_policy=&quot;{policy.fallbackPolicy}&quot;</code>.
              </div>
              <pre className="code-box">{sdkSnippetText}</pre>
            </section>
          </div>
        )}
      </main>

      <footer className="footer">
        <span>
          <strong>Switchboard</strong> — Independent open-source developer tool powered by Firebase
          AI Logic. Not affiliated with or endorsed by Google or Firebase.
        </span>
        <span>
          * Privacy gate is best-effort defense-in-depth (deterministic regex + local Nano). Cost
          savings are estimates from published gemini-3.5-flash-lite list rates ($0.30/1M in,
          $2.50/1M out).
        </span>
      </footer>
    </div>
  );
}