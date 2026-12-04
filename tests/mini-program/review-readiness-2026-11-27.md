# 微信提审整改

- 2026-11-27 修复中：按评论内容安全、公开个人资料、分销、隐私与内容治理顺序处理。
- 2026-11-27 待回归：后端、小程序及管理后台代码已更新。待审版本仍需连接同一版本的 API。

## 变更与业务影响

- 延续评论、回复、发帖和编辑重提的微信发布前检测。个人资料保存时校验新公开昵称，历史未经核验的昵称在社区显示「社区用户」。用户自定义头像仍可在个人资料使用，社区暂用默认头像，诊所官方署名维持原展示。
- 新处理订单不再产生二级佣金，包括有旧二级费率快照的订单。历史账目按现行余额、结算和退款规则保留。停止发放小程序分享邀请码及海报，隐藏二级成员与新二级费率入口。既有有效直接绑定和独立后台推荐未改结算规则。
- 封闭页面找不到隐私授权按钮时的模拟同意路径，使用真实按钮回调。录音、身份证号、就诊人及收款账户在对应操作前提示并取得确认。政策与当前客户端录音分析流程对齐。
- 可举报具体评论或回复，管理后台可查看目标、可选择下架并保留处理记录。正式库历史内容需要运营复查，未执行自动删除。
- 隐私政策及设置页提供人工受理注销/删除申请入口，客服消息为可编辑草稿，需用户主动发送。账号注销由诊所核验及处理。
- 客服选图前提示用途和遮盖无关信息。服务端校验文件归属，保存私有文件路径，读取时签发限时地址，客服人员还需有该会话的权限。

## 开发自测

- 2026-11-27 新增专项 5/5、既有内容安全 5/5、评论编辑器 9/9。覆盖授权回调及取消、二级费率快照禁用、附件归属、评论举报目标、检测失败拦截。
- 微信 wcc 编译 10 个修改过的模板通过，隐私页 wcsc 与管理后台生产构建通过，JavaScript 语法和 Git 差异检查通过。管理后台构建有 Tailwind content 和包体积警告。
- 验证受阻：两份 MySQL 集成套件因 127.0.0.1:3306 未监听在初始化停止。微信开发者工具 CLI 服务端口关闭，未完成模拟器布局和真机验证。未部署、未提交审核。

## 提审前待办

1. 在送审 AppID 核对并更新服务类目、资质及用户隐私保护指引，按实际资料处理清单确认保存期限、联系信息和敏感资料权利流程。
2. 部署后端和管理后台，确认数据库初始化新增社区公开昵称与举报目标字段。确认历史二级账目、现有直接业务及诊所注销人工受理流程。
3. 上同 AppID 体验版真机，复测正常与违规评论、改昵称、举报下架、拒绝授权、账号注销客服入口、客服图片收发与直接佣金。巡查正式历史公开内容。
4. 将实际审核入口和验证结果加入提审备注后提交。

## 2026-11-27 独立回归

状态：回归不通过。仅验证和记录，未修改功能代码。

| 编号 | 优先级 | 复现与结果 |
| --- | --- | --- |
| REV-01 | P0 | 在个人资料或新增就诊人页填写 A 账号资料，打开新增同意弹窗，模拟登录凭据切换到 B 且页面实例仍在，再同意。两个实际提交方法均继续调用 API，发送 A 页面资料时已使用 B 会话。使用延迟同意的 VM 测试复现。 |
| REV-02 | P1 | 从客服历史返回新格式 `[image]/uploads/medical-attachments/…?asset_token=…`。实际页面组装出 `/api/v1/uploads/…`，服务端文件路径为 `/uploads/…`。实际页面方法以历史消息替身复现。 |
| REV-03 | P1 | 客服消息经 WebSocket 提交，服务端返回 `type:error`（例如图片不再属于当前用户）。实际小程序回调会提示错误，但该消息仍为发送中，失败重试状态不会出现。 |
| REV-04 | P2 | 已收到评论或回复通知后，经管理端下架对应评论。实际通知目标解析在隐藏评论 fixture 下仍返回 `commentId`，而详情只显示通过评论，点击后无法定位。 |
| REV-05 | P1 | 旧账号尚无经审查的公开昵称。保持原昵称，只改生日；个人资料页仍提交昵称。实际后端路由在微信检测异常时返回 503，没有保存生日。以正常旧昵称及检测服务故障替身复现。 |

### 其他验证

- 原样执行 41 项自动化，35 通过、6 失败，六项均为旧提现套件。仅在内存补充同意确认替身与必要异步等待后，提现套件 16/17 通过。剩余用例确认旧合同“点击立即触发订阅与提现”已改成“等待资料同意后触发”。实际微信订阅弹窗是否仍接受该触发位置需真机验证，未计为确定的提现故障。
- 内容安全模拟通过、拒绝、异常、令牌刷新，评论与回复发布，隐私授权回调、录音拒绝不请求麦克风、同意后继续，直接佣金和旧二级快照不发放，举报对象校验，注销入口只填充草稿，以及附件归属检查通过。审核下架后的通知跳转见 REV-04。
- 两份 MySQL 集成测试均因为 127.0.0.1:3306 拒绝连接停在初始化。微信开发者工具 CLI 服务端口仍关闭，模拟器、同 AppID 真机及微信后台配置未验证。

- 本轮重新执行管理后台生产构建、微信 wcc（10 个模板）和隐私页 wcsc，均通过。

## 2026-11-27 缺陷修复

状态：修复中。

本机回归通过。REV-01、REV-02、REV-03、REV-04、REV-05 的修复已完成。环境验收仍待执行。

| 编号 | 修复后回归 |
| --- | --- |
| REV-01 | 同意弹窗期间切换账号时，个人资料与新增就诊人均不提交。旧页面再次点击也不提交。头像上传期间切换账号后不会写入个人资料。同一账号的两个提交入口均能正常保存。 |
| REV-02 | 带签名的历史图片从站点根路径读取，保留签名查询参数。 |
| REV-03 | WebSocket 已连接时，私有图片仍走能关联到单条消息的 HTTP 响应。模拟一次拒绝后只有目标图片进入失败状态，重试成功。 |
| REV-05 | 微信检测服务异常时，旧账号原昵称未变的生日更新成功，未经核验的昵称不公开。真正改名仍执行内容安全检查。 |
| REV-04 | 已下架评论通知落到文章；已发布评论仍精确定位。 |

专项 9/9，连同内容安全、编辑器、专家与我的社区记录相关测试合计 33/33。JavaScript 语法、后端路由加载和差异检查通过。MySQL 集成仍在启动时因 127.0.0.1:3306 拒绝连接受阻，真机未执行。未推送或部署。

## 2026-11-27 再次回归

REV-01 至 REV-05 本地回归通过。重新执行专项 9/9，连同送审整改和社区相关用例共 33/33。确认同一账号正常提交、私有图片失败后可以重试，以及公开评论仍可精确定位。MySQL 仍拒绝连接，微信开发者工具 CLI 服务端口仍关闭，未执行真机验收。本轮仅更新测试记录。

## 2026-11-27 送审关联业务流程扩展回归

状态：回归不通过。只验证与记录，未修改功能代码。

| 编号 | 优先级 | 复现与结果 |
| --- | --- | --- |
| SCOPE-01 | P0 | 客服页打开图片用途确认弹窗，模拟账号 A 切到 B 且旧页面仍存在，再确认并选图。实际页面继续调用上传 API，上传调用发生在 B 会话；与之前只覆盖个人资料、就诊人提交的 REV-01 不同。 |
| SCOPE-02 | P1 | 客服图片发送 HTTP 在途时执行历史刷新，服务端尚未返回该消息，随后图片 HTTP 返回拒绝。实际历史刷新移除了本地消息，失败后无消息可重试。 |
| SCOPE-03 | P1 | 在商城结账选择微信地址，模拟微信要求首次隐私授权。商品详情未挂载 privacyPopup，全局处理回传 disagree，实际地址流程进入失败分支，未给出同意机会。真机是否触发该回调待验证。 |

- 既有 33/33 通过，包含前一轮五项缺陷。另执行发帖及编辑重提的通过、拒绝、异常共 6 种后端替身场景。管理端模拟下架两次只扣一次评论数并通知一次。隐私权利入口只预填草稿，取消客服选图不打开选择器。
- 分销/提现既有套件适配收款资料同意替身及异步时点后 17/17。旧同步触发断言仍不成立，真机订阅弹窗及真实到账待验。直接佣金与旧二级费率不再派发在替身测试中通过。
- 鼾声流程 11/12。录音到落库、详情及预约的旧套件断言在送审整改前的 HEAD 源码同样失败，无法认定为这次新增缺陷。拒绝权限、离线上传、重试、账号隔离等其余用例通过。
- 127.0.0.1:3306 未监听，数据库集成未执行。微信开发者工具 CLI 服务端口关闭，原生授权、图片访问、真实提现、审核后台配置与人工注销处理未完成端到端验收。

## 2026-11-27 关联业务流程缺陷修复

状态：修复中。

本机回归通过，真机及数据库验收仍待执行。

- SCOPE-01 客服页绑定打开时的登录代次。弹窗同意、选图、读档或上传结果返回时切换账号，均不会再用新账号继续上传或发送。同一账号完整选图、上传及发送通过。
- SCOPE-02 聊天刷新合并本地在途、失败及尚未出现在历史中的已发送消息。模拟刷新抢先、图片拒绝、重试成功、服务端历史后到，图片保留且最终只有一条并使用服务端签名地址。
- SCOPE-03 商品详情挂载微信隐私授权组件。模拟首次拒绝、重新同意、读取并填入微信地址、下单、预支付、支付回调确认及跳转订单详情，实际页面代码流程通过。
- 专项 12/12，连同社区与送审相关套件 36/36。家庭客服既有套件 6/6，商城订单 27/27，商城第十三轮补测 3/3。商城旧广检 23/28，五项结算替身场景在 HEAD 基线也是同样失败，单独用符合当前结算状态的地址到支付场景验证通过。
- 微信 WXML 编译、语法及差异检查通过。本机 MySQL 3306 拒绝连接，微信开发者工具 CLI 服务端口关闭。微信真机授权、真实附件及支付未执行。未推送或部署。

## 2026-11-27 关联业务流程再次回归

SCOPE-01 至 SCOPE-03 本机回归通过。专项 12/12，送审和社区相关套件 36/36（含专项），商城订单 27/27。重新确认了客服同账号上传、切换账号时停止发送、刷新后失败图片可重试并去重，以及从首次拒绝地址授权到重新同意、回填、下单和模拟支付确认。MySQL 3306 仍无监听，微信开发者工具 CLI 服务端口仍关闭。仅更新测试记录。

## 2026-11-29 提审驳回（医生详情强制登录与登录返回循环）及全量游客链路排查修复

状态：待回归。开发自测通过，待真机及微信开发者工具模拟器验证；审核第 3 条（录音分析类目/非 AI 标识说明）按要求暂未修改。

- 解除 [doctor-detail.js](../../mp-weixin-rewrite/pages/appointment/doctor-detail.js) `onLoad`/`onShow` 未登录跳过加载及自动跳转登录逻辑，允许游客完整浏览医生资料与排班；`openBooking` 改为经 [navigation.js](../../mp-weixin-rewrite/common/utils/navigation.js) `openPage` 仅在进入需登录时段选择页前触发登录。
- 同步将 `/pages/appointment/store-select` 纳入 [navigation.js](../../mp-weixin-rewrite/common/utils/navigation.js) `PUBLIC_PAGES` 并移除 [store-select.js](../../mp-weixin-rewrite/pages/appointment/store-select.js) `onLoad`/`onShow` 自动登录拦截，防止进入门店选择或回退时出现提前鉴权或空白页。
- 优化 [login.js](../../mp-weixin-rewrite/pages/auth/login.js) `handleBack`，支持跳过栈内重复登录页帧并统一回退兜底。
- 补齐社区与首页/个人中心一致性：在 [navigation.js](../../mp-weixin-rewrite/common/utils/navigation.js) 新增 `ensureLoggedIn`，为 [appointment/index.js](../../mp-weixin-rewrite/pages/appointment/index.js)、[community/index.js](../../mp-weixin-rewrite/pages/community/index.js) 点赞/发帖以及 [community/detail/index.js](../../mp-weixin-rewrite/pages/community/detail/index.js) 点赞/评论/收藏/回复/举报补齐游客跳登录与未登录跳过资料请求；将 [pages/index/index.js](../../mp-weixin-rewrite/pages/index/index.js) `navigateToApptTab` 改为直达预约记录页游客态（与 `PUBLIC_PAGES` 对齐）；清理 [profile/index.js](../../mp-weixin-rewrite/pages/profile/index.js) `openEntry` 冗余在线客服排除条件。
- 补齐患者头像兜底与展示：为 [family-members/index.js](../../mp-weixin-rewrite/pages/profile/family-members/index.js) `mergeSelfProfile` 补充「本人」同步 `profile.avatar` 兜底；在后端 [client.js](../../hanjing-clinic-backend/routes/client.js) 登录载荷、`GET/PUT /api/v1/user/profile` 及同号合并保留逻辑补充 `patient.avatar_url` 互备兜底；在管理后台 [patient/detail.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/patient/detail.vue) 家庭成员表第一列补齐成员小头像及加载失败首字回退。
- 修复静态扫描发现的 2 处低级缺陷：恢复 [snore-result/index.wxml](../../mp-weixin-rewrite/pages/assessment/snore-result/index.wxml) 风险评分条 `style="width: {{riskScore}}%; ..."` 百分比单位（修正 `21e06be` 误替换 `/ 100` 导致的进度条无宽度问题）；在 [account-security/index.js](../../mp-weixin-rewrite/pages/profile/settings/account-security/index.js) 补全 `noop() {}` 空事件函数匹配模板 `catchtap="noop"`。
- 改造同手机号多微信绑定架构为行业“一主多绑”方案：在 [db.js](../../hanjing-clinic-backend/db.js) 新增 `user_oauth_bindings` 绑定表并自动幂等回填历史微信账号，新增 [oauth-bindings.js](../../hanjing-clinic-backend/oauth-bindings.js) 封装多 `openid` 解析与归属校验；升级 [routes/client.js](../../hanjing-clinic-backend/routes/client.js) `wx-login`、`buildMiniProgramLoginPayload` 与 `mergeUserAccountIntoExistingUser`，停止直接覆盖真实微信 `openid`（并补齐社区帖子/评论/点赞/收藏/举报/订阅日志及分销关系的合号迁移，修正 `password-login` 错传 `openid` 参数隐患）；同步适配 [private-uploads.js](../../hanjing-clinic-backend/private-uploads.js)、[wechat-withdrawals.js](../../hanjing-clinic-backend/wechat-withdrawals.js) 与 [wechatSubscribe.js](../../hanjing-clinic-backend/wechatSubscribe.js)，并让敏感词检测使用活跃会话 `req.user.openid`。
- 复测与深挖修复（针对 `user_id` 外键及合并边界）：
  - 在 [routes/client.js](../../hanjing-clinic-backend/routes/client.js) `mergeUserAccountIntoExistingUser` 中补充迁移 `wechat_withdraw_transfers`（`UPDATE IGNORE` 防同 `(user_id, request_id)` 冲突并清理源用户残余行）与 `user_membership_history`，改用 `UPDATE IGNORE` 迁移 `snore_assessments`（防同一设备重复上传相同 `client_record_key` 触发唯一键报错），并主动调用 `ensureUserWechatBindingRow(targetUser)` 确保目标主号 `openid` 写入 `user_oauth_bindings`。
  - 在 [routes/client.js](../../hanjing-clinic-backend/routes/client.js) `POST /api/v1/user/change-phone` 中补全 `WHERE (phone = ? OR phone = ?) AND id != ?`，与 `wx-login`、`password-login` 一致拦截历史明文手机号碰撞。
  - 二次复测新增定位到 P0 漏导入缺陷并修复：在 [routes/client.js](../../hanjing-clinic-backend/routes/client.js#L33-L38) 补充从 [oauth-bindings.js](../../hanjing-clinic-backend/oauth-bindings.js) 导入 `ensureUserWechatBindingRow`（此前老用户 `wx-login` 与同号合号会因未导入触发 `ReferenceError`），并通过全量 73 个后端 ESM 模块跨文件导入导出核验与小程序 59 页/组件 WXML 事件核验。
  - 三次深挖与结构校准：对 `routes/client.js`、`wx-login` 与 `oauth-bindings.js` SQL 与 DDL 81 张表字段一致性校验通过；并在 [oauth-bindings.js](../../hanjing-clinic-backend/oauth-bindings.js) 与 [db.js](../../hanjing-clinic-backend/db.js) 补齐 `local_devtools_dedicated_user_v1` 非真实微信过滤，以及使 `findUserByWechatIdentity` 统一通过 `queryOne` 兼容 `conn.execute` `[rows, fields]` 返回格式。
  - 修复社区「专家」栏现网/分包逻辑不同步缺陷：同步 [pages/appointment/index.js](../../mp-weixin-rewrite/pages/appointment/index.js)（真实 tabBar「社区」主页面）与 [pages/community/index.js](../../mp-weixin-rewrite/pages/community/index.js) 的 `isExpertPost` 筛选与 `hasRelatedDoctor` / `isOfficial` 字段映射，使关联医生（`hasRelatedDoctor === true`）、医生/专家角色及官方「专家」分类均可在专家栏正确展示，同时继续拦截普通用户自填「专家」标签。
- 开发自测（最近一次代码修改后重跑全套并通过，均在内存/Mock 隔离环境运行）：
  - 后端 5 个关键模块 `node --check` 语法通过（[routes/client.js](../../hanjing-clinic-backend/routes/client.js)、[oauth-bindings.js](../../hanjing-clinic-backend/oauth-bindings.js)、[private-uploads.js](../../hanjing-clinic-backend/private-uploads.js)、[wechat-withdrawals.js](../../hanjing-clinic-backend/wechat-withdrawals.js)、[wechatSubscribe.js](../../hanjing-clinic-backend/wechatSubscribe.js)）。
  - 真实处理器抽离行为验证 6/6 组通过（双微信同号注册与续签、携带重复 `client_record_key`/提现流水/会员历史的同号合并、`password-login` 载荷、`change-phone` 明文手机号冲突拦截、风险进度条 `%` 样式与 `account-security` `noop` 事件）。
  - 专项验证脚本通过：游客医生详情与登录回退 6/6、游客社区/首页/个人中心 3/3、头像兜底 2/2、多微信绑定 `OAUTH-01`～`02`（2/2）。
  - 既有回归套件通过：[community-content-security-2026-11-27.test.mjs](community-content-security-2026-11-27.test.mjs) 17/17、[review-defects-2026-11-27.test.mjs](review-defects-2026-11-27.test.mjs) 12/12、[review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 5/5、[wechat-notification-config.test.js](../../hanjing-clinic-backend/tests/wechat-notification-config.test.js) 7/7、[wechat-v2.test.js](../../hanjing-clinic-backend/tests/wechat-v2.test.js) 3/3、[backend-referral-mini.test.js](../../hanjing-clinic-backend/tests/backend-referral-mini.test.js) 1/1、[schema-sync.test.js](../../hanjing-clinic-backend/tests/schema-sync.test.js) 8/8，以及 [login-comprehensive.cjs](login-comprehensive.cjs)、[appointment-flow-round3-2026-11-18.cjs](appointment-flow-round3-2026-11-18.cjs)、[appointment-flow-round4-2026-11-18.cjs](appointment-flow-round4-2026-11-18.cjs)、[community-composer-2026-11-25.test.cjs](community-composer-2026-11-25.test.cjs)、[community-expert-doctor-2026-11-25.test.cjs](community-expert-doctor-2026-11-25.test.cjs) 均以退出码 0 通过；管理后台 `npm --prefix hanjing-clinic-管理后台源码-20260607 run build`（`vue-tsc --noEmit && vite build`）构建通过。
- 受限项：微信开发者工具 CLI 访问应用数据目录 `.cli` 报错 `EPERM`，本机 3306 无 MySQL 实例，真实 MySQL 外键与双微信真机登录续签、支付及提现尚未执行端到端集成回归。

## 2026-12-04 恢复二级推广分佣及全场景验证

状态：待回归。

- 恢复二级分佣计算与配置：
  - [backend-referrals.js](../../hanjing-clinic-backend/backend-referrals.js) `createReferralCommissions` 恢复读取 `level=2` 关系，使用 `commission_rate_level2_snapshot` 发放二级佣金，并校验 `l2Raw.id !== l1?.id` 与 `l2Raw.user_id !== userId` 防重复与防自购。
  - [routes/client.js](../../hanjing-clinic-backend/routes/client.js) `GET /api/v1/distribution/products` 恢复返回 `commissionRateLevel2`。
  - 管理后台 [edit.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/distribution/edit.vue) 恢复 `二级推广佣金比例 (%)`（`commission_rate_level2`）表单项（默认 5%）。
  - [review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 同步恢复一级 + 二级佣金发放断言。
- 本轮验证结果（均在最近一次代码修改后执行）：
  - 二级分佣 9 组核心边界矩阵自测全部通过（9/9）：标准 A->B->C 二级与幂等防重、仅一级/无上级、禁用一级仍发放有效二级、优惠券按实付比例折算与混合购物车、`commission_rate_level2=0` 不写空行、后台推广员老客 `Y%+L1+L2` 与新客 `X%` 去重、`validateProduct` 费率合计 ≤100% 校验、奇数分摊余数逐分归属、自购/同人防重，以及 [refunds.js](../../hanjing-clinic-backend/refunds.js) `settleRefund` 对待结算（`pending`）与已结算（`settled`）二级佣金及等级重算的退款扣减。
  - 既有套件：[review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 5/5 通过；[backend-referral-mini.test.js](../../hanjing-clinic-backend/tests/backend-referral-mini.test.js) 1/1 通过；隔离真实 MySQL 集成测试 [distribution.integration.test.js](../../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；管理后台 `npm --prefix hanjing-clinic-管理后台源码-20260607 run build`（`vue-tsc --noEmit && vite build`）通过。
  - 未通过的旧脚本说明：[two-level-commission.cjs](../backend-api/two-level-commission.cjs) 与 [two-level-commission-regression.cjs](../backend-api/two-level-commission-regression.cjs) 因沿用旧版内联 `createPendingDistributionCommission` 与旧绑定替身抽取方式（现已委托 `createReferralCommissions`），执行报错退出，未计为通过。
  - 待回归项：真机小程序下单、管理后台商品编辑保存及生产环境端到端分佣/退款联调验收。

## 2026-12-04 恢复小程序邀请好友入口及后端邀请接口

状态：待回归。

- 恢复小程序分销中心入口与页面：
  - [center/index.js](../../mp-weixin-rewrite/pages/distribution/center/index.js) `ACTION_ENTRIES` 恢复「邀请好友」（`/pages/distribution/invite/index`）。
  - [invite/index.js](../../mp-weixin-rewrite/pages/distribution/invite/index.js) 与 [invite/index.wxml](../../mp-weixin-rewrite/pages/distribution/invite/index.wxml) 从 `25b9ec1` 恢复（保留 `<hj-privacy-popup id="privacyPopup" />` 隐私确认组件）。
  - [team/index.js](../../mp-weixin-rewrite/pages/distribution/team/index.js) 与 [team/index.wxml](../../mp-weixin-rewrite/pages/distribution/team/index.wxml) 恢复 `level2Count` 及「一级成员 / 二级成员」统计展示。
- 恢复后端分销邀请与二级汇总接口（[routes/client.js](../../hanjing-clinic-backend/routes/client.js)）：
  - 恢复 `toAbsoluteAssetUrl`、`createInviteQrCache` 与 `ensureDistributionInviteQrUrl`。
  - `getDistributionSummary` 恢复 `teamLevel2Count`、`totalInvites`、`inviteCode`、`inviteQrCode`、`inviteQrReason`；恢复 `GET /api/v1/distribution/invite-info`；`GET /api/v1/distribution/team` 恢复返回两级下级关系；`GET /api/v1/distribution/rules` 恢复两级分佣与邀请规则说明。
- 开发自测：`node --check` 4 个改动 JS 文件均通过；[review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 5/5 通过；隔离真实 MySQL [distribution.integration.test.js](../../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过；真机邀请页海报生成/保存及转发绑定待真机端到端回归。

## 2026-12-04 修复双微信不同手机号登录串号及运行数据清理遗漏表

状态：待回归。

- 修复 `wx-login` 多微信绑定下授权不同手机号仍进同一账号的问题：
  - [oauth-bindings.js](../../hanjing-clinic-backend/oauth-bindings.js) `isNonWechatOpenid` 增加 `unbound_` 前缀识别。
  - [routes/client.js](../../hanjing-clinic-backend/routes/client.js) 新增 `detachWechatIdentityFromUser` 并在 `POST /api/v1/auth/wx-login` 中判断：若当前 `openid` 命中的 `user` 已绑定其他已验证手机号，而本次授权了新手机号，则仅把当前 `openid` 从原账号解绑，新建或迁移到新手机号对应账号，不再覆盖原账号手机号或误合并原账号。
- 全库 89 张表对照 [temporary-runtime-cleanup/index.js](../../hanjing-clinic-backend/temporary-runtime-cleanup/index.js) 清理覆盖核查与修复：
  - 补齐 `wechat_withdraw_transfers`（含外键 `withdraw_id -> withdraw_records`，此前若存在转账流水会因受保护表校验报错 409 阻断清理）与 `order_wechat_payment_claims`（随 `orders.wechat_transaction_id` 与 `appointment_charges.provider_transaction_id` 清理防重流水）；并在清理患者时同步清空保留登录账号的 `avatar_url`、`gender`、`birthday`，确保重登后回到默认头像而非沿用旧头像。
  - 其余账号关联表（`users`、`user_oauth_bindings`、`wechat_withdraw_authorizations`、`withdraw_bank_cards`、`wechat_subscribe_logs`、`mini_program_logs`、`private_uploads`、`notification_outbox`、`notification_event_states`、`notification_like_actors`）与清理工具“保留登录账号”定位一致；`appointment_number_sequences` 为按日排号计数表。
- 开发自测：`routes/client.js`、`oauth-bindings.js`、`temporary-runtime-cleanup/index.js` 语法检查通过；隔离真实 MySQL 验证脚本通过（`wx-code-1`+`13800001111` 与 `wx-code-2`+`13800001111` 同号共用 `U1`，随后 `wx-code-2`+`13900002222` 自动拆出独立账号 `U2` 且 `U1` 仍保持 `13800001111`，`wx-code-2`+`13700003333` 仅迁移 `wx-code-2` 到 `U3` 不误合并 `U2`）；[temporary-runtime-cleanup.integration.mjs](../admin/temporary-runtime-cleanup.integration.mjs) 通过；[review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 5/5 通过。真机双微信授权登录及管理后台执行清理待回归。

## 2026-12-04 升级运行数据清理为整条彻底删除

状态：待回归。

- 调整 [temporary-runtime-cleanup/index.js](../../hanjing-clinic-backend/temporary-runtime-cleanup/index.js)：
  - 清理「患者管理」改为 `['patients', 'users']`，连带整条删除 `users`、`user_oauth_bindings`、`wechat_withdraw_authorizations`、`withdraw_bank_cards`、`wechat_withdraw_transfers`、`order_wechat_payment_claims`、`wechat_subscribe_logs`、`mini_program_logs`、`private_uploads`、`notification_outbox`、`notification_event_states`、`notification_like_actors` 及全量订单/预约/诊疗/社区/推广记录。
  - 清理「预约管理」同步纳入 `appointment_number_sequences`。
- 开发自测：更新并执行隔离真实 MySQL 集成测试 [temporary-runtime-cleanup.integration.mjs](../admin/temporary-runtime-cleanup.integration.mjs) 通过，验证清理后 `patients`、`users`、`user_oauth_bindings`、`mini_program_logs`、`orders`、`order_wechat_payment_claims` 均整条归零，同时系统配置/医生/门店/商品/管理员表保持完整。

## 2026-12-04 延迟推广员建档与修复推广明细比例显示

状态：待回归。

- 延迟推广员建档时机：
  - [routes/client.js](../../hanjing-clinic-backend/routes/client.js) `getDistributionSummary` 默认改为 `createIfMissing = false`，使 `GET /api/v1/distribution/info` 与 `/commission-stats`（进入推广中心）仅读取不建档；`GET /api/v1/distribution/invite-info` 与 `POST /api/v1/distribution/open` 传入 `createIfMissing = true`，进入「邀请好友」页面即按需建档并立即生成显示邀请码与小程序码。
  - [invite/index.js](../../mp-weixin-rewrite/pages/distribution/invite/index.js) 与 [invite/index.wxml](../../mp-weixin-rewrite/pages/distribution/invite/index.wxml) 新增 `ensureInviteReady()`：解除未建档时按钮禁用，仅在点击「保存海报」或触发「分享」时调用 `openDistribution()` 建档并生成邀请码/海报。
- 修复管理后台推广明细比例显示 `0%`：
  - [routes/admin.js](../../hanjing-clinic-backend/routes/admin.js) `GET /api/admin/distribution/promoters/:id/commissions` 新增 `resolveDistributionOrderRate`，优先读取 `calculation_snapshot` 费率（或按 `commission_amount / order_amount * 100` 计算）返回 `commission_rate`。
- 开发自测：`admin.js`、`client.js`、`invite/index.js` 语法检查通过；[review-readiness-2026-11-27.test.mjs](review-readiness-2026-11-27.test.mjs) 5/5 通过；隔离真实 MySQL [distribution.integration.test.js](../../hanjing-clinic-backend/tests/distribution.integration.test.js) 18/18 通过。真机保存海报/分享按需建档与后台明细比例待实测。

## 2026-12-04 全端手机号显示与搜索排查修复

状态：待回归。

- 运营后台 + 后端（[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js)）：
  - 新增统一 `buildPatientPhoneSearchClause`，支持 11 位加密精确匹配、3～10 位部分号段与带空格/横杠手机号检索，接入 `/api/admin/patients`、`/api/admin/orders/options/patients`、`/api/admin/appointments`（含今日统计）及 `/api/admin/global-search`。
  - 修复以下接口手机号返回未解密（`det:...`）问题：`/api/admin/distribution/promoters/:id/team`（一/二级下级）、`/api/admin/patients/:id`（上级推荐人 `referrer_name`）、`/api/admin/patients/:id/orders`、`/api/admin/orders`、`/api/admin/orders/refunds`、`/api/admin/orders/:id`、`/api/admin/content/posts`、`/api/admin/global-search`（患者结果）及 `/api/admin/im/users`。
  - [OrderCreateDialog.vue](../../hanjing-clinic-管理后台源码-20260607/src/components/OrderCreateDialog.vue) 补充 `:filter="() => true"`；[patient/index.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/patient/index.vue) 改为向后端传递 `search` 并在纯数字检索时跳过前端脱敏字符串误过滤。
- 推广后台 + 后端（[routes/backend-promoter.js](../../hanjing-clinic-backend/routes/backend-promoter.js)、[promoters/index.vue](../../hanjing-promoter-portal/src/views/promoters/index.vue)）：`GET /api/promoter/team` 支持按完整/部分手机号在后端解密匹配，前端输入手机号不再被脱敏字段拦截。
- PC 患者端与小程序端：核查 [routes/client.js](../../hanjing-clinic-backend/routes/client.js) 及两端页面，个人资料、家庭成员、预约/订单电话及分销团队均已正确解密或脱敏。
- 开发自测：`admin.js`、`backend-promoter.js` `node --check` 通过；隔离真实 MySQL 7 组全链路手机号搜索与脱敏展示验证通过；管理后台 `vue-tsc --noEmit && vite build` 与推广后台 `vite build` 均通过。各端真机与网页端交互待回归。
