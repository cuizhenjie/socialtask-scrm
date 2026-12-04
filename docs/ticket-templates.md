# 服务工单模板与素材下发

在「工单模板」填写模板名称，点击或拖动组件到画布。选中字段即可修改中文名称、类型、使用阶段和必填设置，可拖动或用「上移」「下移」排序。「预览表单」可分别试填下发和回传字段。发布后，在「工单中心 → 新建服务工单」选择模板，执行人到 H5 查看内容并回传结果。

- 每个模板支持 1–30 个字段。下发和回传均支持文字、HTTPS 链接、是/否、图片、视频及音频。下发还可以选择已审核素材包。执行人回传时也需填写工单的处理结果说明。
- 设计器自动生成模板和字段的内部标识。修订时从「已发布模板」打开对应版本，字段改名和排序会沿用原标识。已发布版本的机器人派单参数可在「机器人建单引用」中查看和复制。
- 工单保存创建时的模板、字段值与已审核素材包信息快照。已发布版本不会被原地修改；历史工单不受新版本影响。
- 素材下载仍走系统鉴权，只有管理员及当前被分派且未取消或停止的工单执行人可访问其素材；已有发布批次权限不变。
- 企微消息工作台可直接选择模板及已审核素材包，通过当前会话的入站消息建单，并查看关联工单；统一任务中心原有入口继续可用。

## API（均经既有鉴权）

管理员通过 `GET /api/v1/ticket-templates` 获取各模板当前版本，通过 `POST /api/v1/ticket-templates` 追加版本。直接调用 API 时，使用稳定的 `key` 引用模板和字段，并传入所编辑的上一版本号。以下为新建请求示例。

```json
{
  "key":"material_dispatch",
  "expectedVersion":0,
  "title":"内容素材发放",
  "fields":[
    {"key":"assets","label":"已审核素材包","phase":"DISPATCH","kind":"MATERIAL_PACKAGE","required":true},
    {"key":"work_url","label":"作品链接","phase":"RESPONSE","kind":"HTTPS_URL","required":true}
  ]
}
```

向 `POST /api/v1/tickets` 提交原建单字段，并增加 `templateKey`、`templateVersion` 和 `fieldValues:{"assets":12}`。这里 12 为已审核素材包 ID，而非任意附件 ID。工单详情的既有 `payload_json` 持有 `template_snapshot`。提交结果时用 `payload: {"notes":"已完成","fieldValues":{"work_url":"https://example.org/work"}}`。

本地安装好 Python Playwright 和 Chromium 后，在仓库根目录运行 `npm --prefix apps/web run build`，再运行 `SOCIALTASK_TICKET_TEMPLATES_QA=1 node scripts/test-next-runtime.mjs`。该用例使用独立的 PGlite 数据库验证模板设计、版本发布、派单和历史工单回传。
