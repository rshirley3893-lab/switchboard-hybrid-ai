import { initializeApp } from 'firebase/app';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  getToken,
} from 'firebase/app-check';
import { getAuth, signInAnonymously, type User } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import {
  getRemoteConfig,
  fetchAndActivate,
  getString,
  getNumber,
} from 'firebase/remote-config';
import { getAI, GoogleAIBackend } from 'firebase/ai';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

if (
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  (
    self as typeof self & { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string }
  ).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
}

export const app = initializeApp(firebaseConfig);

export const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(
    import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY
  ),
  isTokenAutoRefreshEnabled: true,
});

export const auth = getAuth(app);
export const db = getFirestore(app);
export const remoteConfig = getRemoteConfig(app);
export const ai = getAI(app, { backend: new GoogleAIBackend() });

remoteConfig.settings = {
  minimumFetchIntervalMillis: 0,
  fetchTimeoutMillis: 10000,
};

remoteConfig.defaultConfig = {
  fallback_policy: 'fail_closed',
  cloud_model: 'gemini-3.5-flash-lite',
  privacy_strictness: 'strict',
  max_output_tokens: 512,
};

export interface SwitchboardPolicy {
  fallbackPolicy: 'fail_closed' | 'fail_open';
  cloudModel: string;
  privacyStrictness: 'strict' | 'balanced';
  maxOutputTokens: number;
  lastSyncedAt: string;
  source: 'remote' | 'defaults';
}

export async function ensureGuestSession(): Promise<User> {
  if (auth.currentUser) return auth.currentUser;
  const cred = await signInAnonymously(auth);
  return cred.user;
}

export async function syncRemotePolicy(): Promise<SwitchboardPolicy> {
  let source: 'remote' | 'defaults' = 'defaults';
  try {
    await fetchAndActivate(remoteConfig);
    source = 'remote';
  } catch (err) {
    console.warn('Remote Config fetch fell back to defaults:', err);
  }
  const rawFallback = getString(remoteConfig, 'fallback_policy').trim();
  const rawStrictness = getString(remoteConfig, 'privacy_strictness').trim();
  return {
    fallbackPolicy: rawFallback === 'fail_open' ? 'fail_open' : 'fail_closed',
    cloudModel: getString(remoteConfig, 'cloud_model').trim() || 'gemini-3.5-flash-lite',
    privacyStrictness: rawStrictness === 'balanced' ? 'balanced' : 'strict',
    maxOutputTokens: getNumber(remoteConfig, 'max_output_tokens') || 512,
    lastSyncedAt: new Date().toLocaleTimeString(),
    source,
  };
}

export async function verifyAppCheckToken(): Promise<boolean> {
  try {
    const res = await getToken(appCheck, false);
    return Boolean(res?.token);
  } catch {
    return false;
  }
}