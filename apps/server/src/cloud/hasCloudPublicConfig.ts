/** This local fork ships no cloud relay or Clerk configuration. */
export function readBuildTimeValue(_value: string | undefined): string {
  return "";
}

export const buildTimeRelayUrl = "";
export const buildTimeClerkPublishableKey = "";
export const buildTimeClerkCliOAuthClientId = "";
export const hasCloudPublicConfig = false;
