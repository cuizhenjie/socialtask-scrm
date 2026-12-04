/** Common identity for an imported work and a subsequent employee submission. */
export function workUrlKey(platform: string, url: URL) {
  if (platform !== "douyin" || url.protocol !== "https:" || !/(^|\.)(douyin|iesdouyin)\.com$/i.test(url.hostname)) return url.href;
  const stablePath = /^\/(?:share\/)?(?:video|note)\/[^/]+\/?$/.test(url.pathname)
    || (url.hostname === "v.douyin.com" && /^\/[^/]+\/?$/.test(url.pathname));
  if (stablePath) return url.origin + url.pathname.replace(/\/+$/, "");
  const key = ["modal_id", "aweme_id", "item_id"].find(name => url.searchParams.get(name));
  if (key) return url.origin + url.pathname + "?" + new URLSearchParams({ [key]:url.searchParams.get(key)! });
  return url.href;
}
