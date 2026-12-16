# 首页推荐医生配置（方案 A）严格测试报告

- **测试日期**：2026-12-17
- **测试范围**：
  1. 数据库表结构与迁移（[db.js](../../hanjing-clinic-backend/db.js) `doctors.is_recommended`）
  2. 管理端医生接口（[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js) `GET/POST/PUT /api/admin/doctors`、`/api/admin/schedules/options/doctors`）
  3. 小程序端医生列表与首页统计接口（[routes/client.js](../../hanjing-clinic-backend/routes/client.js) `GET /api/v1/doctors`、`GET /api/v1/home/stats`）
  4. 管理后台医生管理页面（[doctor/index.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/doctor/index.vue)）
  5. 小程序首页与全部医生页（[pages/index/index.js](../../mp-weixin-rewrite/pages/index/index.js)、[pages/appointment/doctor-list.js](../../mp-weixin-rewrite/pages/appointment/doctor-list.js)）
- **总体结论**：**待回归**（2 个 Bug 已修复并完成开发自测；本地 `dev:all` 服务已重启并在浏览器实测验证关闭/保存/刷新持久化正常）。

---

## 执行结果汇总

| 检查项 | 执行方式 | 结果 | 说明 |
| --- | --- | --- | --- |
| 隔离真实 MySQL 全链路接口测试 | `node doctor_recommended_audit.mjs`（14 项） | 13 通过 / **1 失败** | `GET /api/admin/schedules/options/doctors` 漏返回 `is_recommended`（见 Bug 2） |
| 小程序首页满意率计算专项复现 | `node` VM 加载真实 [pages/index/index.js](../../mp-weixin-rewrite/pages/index/index.js) `loadPage` | **复现失败** | 仅推荐医生评价数不足时，首页满意率被误回退为 `98%`（见 Bug 1） |
| 后端既有集成测试 | `node --test hanjing-clinic-backend/tests/mini-program.integration.test.js` | 13/13 通过 | 交易与基础完整性无回归 |
| 数据库 Schema 同步测试 | `node --test hanjing-clinic-backend/tests/schema-sync.test.js hanjing-clinic-backend/tests/schema-sync.integration.test.js` | 15/15 通过 | `is_recommended` 同步幂等通过 |
| 管理后台构建与类型检查 | `npm --prefix hanjing-clinic-管理后台源码-20260607 run build` | 通过 | `vue-tsc --noEmit && vite build` 退出码 0 |
| 小程序数据完整性既有脚本 | `node --test mp-weixin-rewrite/test-data-integrity.js` | 19/25 通过（首页 4/4 通过） | 6 项失败为历史既有用例，非本次引入 |

---

## 发现的 Bug 详情

### Bug 1（高）：小程序首页「满意率」统计被推荐开关误降级为 `98%`
- **位置**：[mp-weixin-rewrite/pages/index/index.js](../../mp-weixin-rewrite/pages/index/index.js#L159-L177)
- **原因**：
  首页 `loadPage` 通过累加 `api.getDoctors(...)` 返回医生列表的 `reviewCount` 来判断是否达到 `MIN_SATISFACTION_REVIEWS`（10 条评价），未达到则强制展示默认 `DEFAULT_SATISFACTION_RATE_LABEL`（`98%`）。
  改为 `api.getDoctors({ recommended: 1 })` 后，`doctorList` 仅包含勾选了「首页推荐展示」的医生。若诊所全院总评价数 ≥ 10，但被勾选推荐的医生评价数合计 < 10（或全部关闭推荐），首页顶部的「满意率」会被错误降级为 `98%`，而忽略了 `/api/v1/home/stats` 返回的真实 `satisfactionRate`。
- **实测复现**：
  模拟 `getHomeStats()` 返回 `satisfactionRate: 90`、`getDoctors({ recommended: 1 })` 返回 `[{ id: 1, name: "A", reviewCount: 2 }]`，调用 `loadPage()` 后，`inst.data.satisfactionRateLabel` 为 `98%`（预期为 `90%`）。
- **影响**：开启或关闭医生首页推荐会意外篡改首页顶部的诊所满意率展示。

### Bug 2（中）：`/api/admin/schedules/options/doctors` 漏返回 `is_recommended`，导致无 `doctor:view` 权限时回显与保存错乱
- **位置**：
  - 后端：[hanjing-clinic-backend/routes/admin.js](../../hanjing-clinic-backend/routes/admin.js#L1232-L1244)
  - 前端：[hanjing-clinic-管理后台源码-20260607/src/views/doctor/index.vue](../../hanjing-clinic-管理后台源码-20260607/src/views/doctor/index.vue#L62-L95)
- **原因**：
  `doctor/index.vue` 在没有 `doctor:view` 权限时，会降级请求 `/api/admin/schedules/options/doctors` 获取医生列表；而后端该接口的 SQL 仅 `SELECT d.id, d.name, d.title, d.specialty, d.avatar_url, d.status, d.consult_fee`，未包含 `d.is_recommended`。
  前端映射 `isRecommended: d.is_recommended === undefined || d.is_recommended === null ? true : Number(d.is_recommended) === 1`，导致 `d.is_recommended` 为 `undefined` 时页面统一显示为「首页推荐」，打开编辑弹窗开关也默认开启；一旦管理员保存，会把数据库里原本关闭的 `is_recommended = 0` 覆盖为 `1`。
- **实测复现**：
  隔离 MySQL 测试中新建 `is_recommended = 0` 的医生后，调用 `GET /api/admin/schedules/options/doctors`，返回对象的 `is_recommended` 为 `undefined`（`FAIL`）。

---

## 说明与未覆盖项
- **2026-12-17 修复记录（状态：待回归）**：
  1. Bug 1 修复：[routes/client.js](../../hanjing-clinic-backend/routes/client.js#L8374-L8392) `GET /api/v1/home/stats` 新增返回全院 `reviewCount`；[pages/index/index.js](../../mp-weixin-rewrite/pages/index/index.js#L159-L167) 优先使用 `statsSource.reviewCount` 判断是否达到 `MIN_SATISFACTION_REVIEWS`（同时兼容旧后端）。开发自测 `loadPage` 恢复显示 `90%`。
  2. Bug 2 修复：[routes/admin.js](../../hanjing-clinic-backend/routes/admin.js#L1240) `/api/admin/${context}/options/doctors` 补齐返回 `d.is_recommended`。开发自测隔离 MySQL 14/14 全部通过。
  3. 后台保存状态未更新原因排查与实测：原运行中的 `dev:all` 后端进程未重启，仍在运行旧代码；重启本地 `dev:all` 服务后，通过浏览器访问 `http://localhost:3000/doctor` 实测关闭「首页推荐展示」并保存（HTTP 200），卡片立即变为「未首页推荐」且刷新页面后保持，再开启恢复为「首页推荐」正常。
- 真机微信开发者工具预览与审核体验版待独立回归。
