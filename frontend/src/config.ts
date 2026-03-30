/**
 * CDK deploy 後の CfnOutput 値を .env に設定して使う。
 *
 * .env example:
 *   VITE_USER_POOL_ID=ap-northeast-1_xxxxxxx
 *   VITE_USER_POOL_CLIENT_ID=xxxxxxxxxxxxxxxxx
 *   VITE_EVENT_API_REALTIME_ENDPOINT=wss://xxxxx.appsync-eventapi.ap-northeast-1.amazonaws.com/event/realtime
 *   VITE_EVENT_API_HTTP_ENDPOINT=https://xxxxx.appsync-eventapi.ap-northeast-1.amazonaws.com/event
 *   VITE_TRIGGER_URL=https://xxxxxxxxxx.lambda-url.ap-northeast-1.on.aws/
 */
export const config = {
  userPoolId: import.meta.env.VITE_USER_POOL_ID ?? "",
  userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID ?? "",
  eventApiRealtimeEndpoint: import.meta.env.VITE_EVENT_API_REALTIME_ENDPOINT ?? "",
  eventApiHttpEndpoint: import.meta.env.VITE_EVENT_API_HTTP_ENDPOINT ?? "",
  triggerUrl: import.meta.env.VITE_TRIGGER_URL ?? "",
};
