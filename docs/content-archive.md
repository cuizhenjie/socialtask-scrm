# 作品与评论数据接入

后台「作品管理」和「评论与互动记录」支持导入采集服务的 JSON 文件。长期数据源也可以让采集程序逐页提交，或使用仓库的分页拉取工具。每项使用来源平台的稳定编号。一次导入成功后，再次提交相同编号会更新同一条记录。

## 采集服务返回格式

每页属于一个渠道。首次读取直接请求源地址，后续请求在同一地址增加 URL 编码的 `cursor` 参数。源服务应在同一轮采集期间提供顺序稳定、可重放的页面，末页的 `nextCursor` 为 `null`。

```json
{
  "platform": "douyin",
  "works": [
    {
      "externalWorkId": "work-1",
      "url": "https://example.org/works/1",
      "title": "服务答疑",
      "authorName": "服务团队",
      "authorUid": "channel-team-1",
      "publishedAt": "2026-12-03T09:00:00+08:00"
    }
  ],
  "comments": [
    {
      "externalWorkId": "work-1",
      "externalCommentId": "comment-7",
      "nickname": "访客",
      "authorUid": "channel-user-9",
      "content": "如何登记回访？",
      "url": "https://example.org/works/1?comment=7",
      "publishedAt": "2026-12-03T09:12:00+08:00"
    }
  ],
  "nextCursor": "page-2"
}
```

作品必填 `externalWorkId`、`url`。评论必填 `externalWorkId`、`externalCommentId`、`nickname`、`content`，可以额外提供 `category`。来源 ID 使用字符串，以保留前导零和长编号。每条评论引用本页或此前已导入的作品。

作品和评论可各自提供 `authorUid`。系统在同一渠道分别匹配作品作者和评论作者，候选客户标明匹配依据。如果需要作品所属客户回复留言，运营人员可选「作品作者 UID」对应的客户。需要联系留言者时，可选「评论作者 UID」对应的客户。两个身份指向不同客户时，运营人员须明确选择收件人，也可按客户编号或昵称检索并核对档案。

## 拉取完整快照

在操作机的环境变量中设置 `SOCIALTASK_ACCESS_TOKEN`，值为具有管理员或经理权限的 SocialTask 会话令牌。源服务使用 Bearer 鉴权时设置 `SOCIALTASK_SOURCE_TOKEN`。分别配置源端和目标端地址。

```bash
node scripts/pull-content-archive.mjs \
  --source https://collector.example.org/exports/customer-comments \
  --api https://scrm.example.org/api/v1 \
  --checkpoint ./archive-snapshot-20261204
```

工具遍历全部游标，在本页所有记录都收到后台回执后保存断点。输出的 `pages`、`works` 和 `comments` 是此次快照处理的页数和记录数，`resumedPages` 表示从已保存断点跳过的页数。遇到中断或令牌过期，更新凭证后用相同命令续跑。采集下一轮快照时选用新的断点目录。缺少后续游标标记、游标循环和 HTTP 重定向均会返回错误。

## 直接推送与检索

采集服务也可以向 `POST /api/v1/governance/import` 发送相同的 `platform`、`works`、`comments` 对象，使用后台会话 Bearer 鉴权。每次请求最多处理 500 条作品和评论合计数。作品与评论在一次请求中共同提交，归属冲突或缺少来源作品会整批回滚。返回 `work_count` 和 `comment_count`。拉取工具和后台文件导入都会自动将超过 500 条的数据拆批。

通过 `GET /api/v1/works` 和 `GET /api/v1/comments` 使用 `q` 搜全库，按 `id` 降序返回。可用 `limit` 控制数量，下一页使用上一页最后一条的 `id` 作为 `beforeId`。两者支持 `platform`、`workId`，评论还支持 `customerId`、`commentId` 和 `category`。从后台评论行选择「定位客户 / 回复工单」，确认客户后可填写企微工单，在工单中心查看发送与处理进度。

已采集的作品也可用于员工的发布回传。来源作者 UID 与当前执行人的有效绑定相符时，系统沿用原作品编号和评论。缺少可靠匹配时，员工提交会生成归属申请。管理员在作品库的对应行点击「核对发布归属」，核对来源链接、工单、执行人及其发布凭证，记录依据后确认或驳回。确认后由原执行人重新提交。历史发布工单删除后，其作品链接继续保留。

抖音视频、图文、分享页和带 `modal_id` 的页面按原生作品 ID 核对。导入抖音短链时，`externalWorkId` 应提供平台的数字作品 ID。新分享短链缺少可核验的归档记录时，执行人可以打开分享页并复制带作品 ID 的原地址回传。
