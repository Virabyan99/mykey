// D-86: sign-in with MyAuth, on staging only (the demonstration branch).
export {
  FLOW_COOKIE,
  FLOW_LABEL,
  FLOW_SECONDS,
  flowCookie,
  flowCookieDeleted,
  newFlow,
  openFlow,
  sealFlow,
  type Flow,
} from "./flow.ts";
export {
  CLOCK_TOLERANCE_SECONDS,
  MyAuthUnavailable,
  createMyAuthClient,
  type MyAuthClient,
  type MyAuthClientOptions,
  type RedeemFailure,
  type RedeemResult,
} from "./client.ts";
export {
  CLIENT_SECRET_FILE,
  MYAUTH_CALLBACK_PATH,
  MYAUTH_START_PATH,
  PRODUCTION_HOSTNAME,
  isClientId,
  isIssuer,
  parseLink,
  type MyAuthSettings,
} from "./settings.ts";
