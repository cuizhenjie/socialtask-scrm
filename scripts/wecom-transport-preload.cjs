// Process-local boundary for the integration fixture. Not imported by the app.
const fetchReal = globalThis.fetch.bind(globalThis);
const loopback = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/;
const destination = process.env.QA_WECOM_ORIGIN;
if (!loopback.test(destination ?? "")) throw Error("Missing loopback WeCom fixture");
const allowed = new Set([destination, process.env.SUPABASE_URL]);
if (![...allowed].every(origin => loopback.test(origin ?? ""))) throw Error("Fixture must only use dedicated loopback services");
const paths = new Set([
  "/cgi-bin/gettoken", "/cgi-bin/agent/get", "/cgi-bin/message/send", "/cgi-bin/media/upload", "/cgi-bin/media/get", "/cgi-bin/kf/sync_msg", "/cgi-bin/kf/send_msg",
  "/cgi-bin/department/list", "/cgi-bin/user/list", "/cgi-bin/externalcontact/get_follow_user_list",
  "/cgi-bin/externalcontact/batch/get_by_user", "/cgi-bin/externalcontact/add_msg_template",
  "/cgi-bin/externalcontact/get_groupmsg_send_result", "/cgi-bin/externalcontact/cancel_groupmsg_send",
]);
globalThis.fetch = async (input, opts) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "https://qyapi.weixin.qq.com" && paths.has(url.pathname)) {
    if (input instanceof Request) throw Error("Unexpected Request in fixture transport");
    return fetchReal(destination + url.pathname + url.search, { ...opts, redirect:"error" });
  }
  if (allowed.has(url.origin)) return fetchReal(input, { ...opts, redirect:"error" });
  throw Error("Outbound fetch blocked by isolated WeCom integration fixture");
};
