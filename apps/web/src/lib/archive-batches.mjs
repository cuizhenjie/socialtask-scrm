/** Split one collector page in dependency order. Each request is independently replayable. */
export function* archiveBatches(page) {
  if (!page || typeof page !== "object" || Array.isArray(page) || typeof page.platform !== "string" || !page.platform.trim()) {
    throw new Error("采集页需要 platform 渠道代码");
  }
  if (!Object.hasOwn(page, "works") && !Object.hasOwn(page, "comments")) throw new Error("采集页须含 works 或 comments 数组");
  const { works = [], comments = [] } = page;
  if (!Array.isArray(works) || !Array.isArray(comments)) throw new Error("works 和 comments 须为数组");
  const total = works.length + comments.length;
  for (let start = 0; start < total; start += 500) {
    const end = start + 500;
    yield {
      platform: page.platform,
      works: works.slice(start, end),
      comments: comments.slice(Math.max(0, start - works.length), Math.max(0, end - works.length)),
    };
  }
}
