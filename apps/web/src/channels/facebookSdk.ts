// Meta's Embedded Signup in the browser (M1-16; requirements §10.2). The Facebook JS SDK loads
// only when Settings › Channels opens for someone who may connect. Allowed by the CSP in the
// deploy notes (docs/runbooks/meta-webhooks.md): scripts from connect.facebook.net, frames from
// *.facebook.com.

export interface FacebookLoginResponse {
  status?: string;
  authResponse?: { code?: string } | null;
}

export interface FacebookSdk {
  init(params: {
    appId: string;
    autoLogAppEvents?: boolean;
    xfbml?: boolean;
    version: string;
  }): void;
  login(
    callback: (response: FacebookLoginResponse) => void,
    options: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

export const FACEBOOK_SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';

/** Session-info messages come only from these origins; anything else is ignored. */
export const FACEBOOK_ORIGINS = ['https://www.facebook.com', 'https://web.facebook.com'];

/**
 * Origins allowed to post the session info: Facebook's for Meta's SDK, otherwise only the SDK's
 * own origin (the local sandbox, `pnpm sandbox`). The API refuses a non-Meta SDK in production.
 */
export function sessionInfoOrigins(sdkUrl: string = FACEBOOK_SDK_URL): string[] {
  return sdkUrl === FACEBOOK_SDK_URL ? FACEBOOK_ORIGINS : [new URL(sdkUrl).origin];
}

/**
 * `extras` for FB.login, from Meta's Embedded Signup docs (v4, session info version 3). Check
 * them against the current docs during platform setup (docs/guides/meta-dev-setup.md).
 */
export const EMBEDDED_SIGNUP_EXTRAS = { setup: {}, featureType: '', sessionInfoVersion: '3' };

let loading: Promise<FacebookSdk> | null = null;
let initialisedFor: string | null = null;

function initOnce(sdk: FacebookSdk, appId: string, version: string): FacebookSdk {
  if (initialisedFor !== appId) {
    sdk.init({ appId, autoLogAppEvents: true, xfbml: false, version });
    initialisedFor = appId;
  }
  return sdk;
}

/** Load and initialise the SDK once per page. Resolves at once when it is already there. */
export function loadFacebookSdk(
  appId: string,
  version: string,
  sdkUrl: string = FACEBOOK_SDK_URL,
): Promise<FacebookSdk> {
  if (window.FB) return Promise.resolve(initOnce(window.FB, appId, version));
  loading ??= new Promise<FacebookSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (window.FB) resolve(initOnce(window.FB, appId, version));
      else reject(new Error('The Facebook SDK did not start'));
    };
    const script = document.createElement('script');
    script.src = sdkUrl;
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('The Facebook SDK could not be loaded'));
    };
    document.body.appendChild(script);
  });
  return loading;
}

export type EmbeddedSignupResult =
  | { kind: 'finished'; code: string; wabaId: string; phoneNumberId: string }
  | { kind: 'cancelled' }
  /** `no_number`: the person created a WhatsApp Business Account but added no number. */
  | { kind: 'error'; reason: 'no_number' | 'facebook' };

/** How long to wait for the session-info message after the popup returned a code. */
const SESSION_INFO_WAIT_MS = 10_000;

/**
 * Open the popup and wait for both halves of the answer: the authorization code (FB.login
 * callback) and the asset ids (the `WA_EMBEDDED_SIGNUP` message). Call it straight from a click,
 * so browsers do not block the popup. A cancelled popup resolves `cancelled` and nothing is sent.
 */
export function launchEmbeddedSignup(
  sdk: FacebookSdk,
  configId: string,
  sdkUrl: string = FACEBOOK_SDK_URL,
): Promise<EmbeddedSignupResult> {
  const origins = sessionInfoOrigins(sdkUrl);
  return new Promise((resolve) => {
    let code: string | null = null;
    let ids: { wabaId: string; phoneNumberId: string } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const settle = (result: EmbeddedSignupResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve(result);
    };
    const finishIfComplete = () => {
      if (code && ids) settle({ kind: 'finished', code, ...ids });
    };

    function onMessage(event: MessageEvent) {
      if (!origins.includes(event.origin)) return;
      let raw: unknown;
      try {
        raw = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return; // the SDK posts other, non-JSON messages too
      }
      const data = raw as { type?: string; event?: string; data?: Record<string, unknown> } | null;
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      const payload = data.data ?? {};
      if (data.event === 'FINISH') {
        const wabaId = payload.waba_id;
        const phoneNumberId = payload.phone_number_id;
        if (typeof wabaId === 'string' && typeof phoneNumberId === 'string') {
          ids = { wabaId, phoneNumberId };
          finishIfComplete();
        }
      } else if (data.event === 'FINISH_ONLY_WABA') {
        settle({ kind: 'error', reason: 'no_number' });
      } else if (data.event === 'CANCEL') {
        settle({ kind: 'cancelled' });
      } else if (data.event === 'ERROR') {
        settle({ kind: 'error', reason: 'facebook' });
      }
    }

    window.addEventListener('message', onMessage);
    sdk.login(
      (response) => {
        const returned = response.authResponse?.code;
        if (!returned) {
          settle({ kind: 'cancelled' });
          return;
        }
        code = returned;
        finishIfComplete();
        if (!settled) {
          timer = setTimeout(
            () => settle({ kind: 'error', reason: 'facebook' }),
            SESSION_INFO_WAIT_MS,
          );
        }
      },
      {
        config_id: configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: EMBEDDED_SIGNUP_EXTRAS,
      },
    );
  });
}

export type FacebookLoginResult = { kind: 'code'; code: string } | { kind: 'cancelled' };

/**
 * Facebook Login for Business for Pages and Instagram (M1-24): only the authorization code comes
 * back; the API exchanges it and lists the Pages. Call from the click itself so the popup opens.
 */
export function launchFacebookLogin(
  sdk: FacebookSdk,
  configId: string,
): Promise<FacebookLoginResult> {
  return new Promise((resolve) => {
    sdk.login(
      (response) => {
        const code = response.authResponse?.code;
        resolve(code ? { kind: 'code', code } : { kind: 'cancelled' });
      },
      { config_id: configId, response_type: 'code', override_default_response_type: true },
    );
  });
}
