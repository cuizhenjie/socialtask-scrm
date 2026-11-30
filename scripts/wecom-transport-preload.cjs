// Process-local boundary for the integration fixture. Not imported by the app.
const fetchReal = globalThis.fetch.bind(globalThis);
const loopback = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/;
const destination = process.env.QA_WECOM_ORIGIN;
if (!loopback.test(destination ?? "")) throw Error("Missing loopback WeCom fixture");
const allowed = new Set([destination, process.env.SUPABASE_URL]);
if (![...allowed].every(origin => loopback.test(origin ?? ""))) throw Error("Fixture must only use dedicated loopback services");
globalThis.fetch = async (input, opts) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "https://qyapi.weixin.qq.com" && ["/cgi-bin/gettoken", "/cgi-bin/message/send"].includes(url.pathname)) {
    if (input instanceof Request) throw Error("Unexpected Request in fixture transport");
    return fetchReal(destination + url.pathname + url.search, { ...opts, redirect:"error" });
  }
  if (allowed.has(url.origin)) return fetchReal(input, { ...opts, redirect:"error" });
  throw Error("Outbound fetch blocked by isolated WeCom integration fixture");
};
