import { describe, expect, it } from 'vitest';
import { FACEBOOK_ORIGINS, FACEBOOK_SDK_URL, sessionInfoOrigins } from './facebookSdk';

describe('sessionInfoOrigins (who may post the Embedded Signup session info)', () => {
  it("allows only Facebook's origins for Meta's SDK", () => {
    expect(sessionInfoOrigins(FACEBOOK_SDK_URL)).toEqual(FACEBOOK_ORIGINS);
    expect(sessionInfoOrigins()).toEqual(FACEBOOK_ORIGINS);
  });

  it("allows only the SDK's own origin for the local sandbox", () => {
    expect(sessionInfoOrigins('http://127.0.0.1:4100/sdk.js')).toEqual(['http://127.0.0.1:4100']);
  });
});
