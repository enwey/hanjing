# 运营后台移动端适配规范与检查清单

> **适用范围**：`hanjing-clinic-管理后台源码-20260607` 所有页面（重点覆盖二级及以下页面：新建、编辑、详情、排班、工具配置等）与弹窗组件。  
> **基准视口**：移动端 `<= 768px`（核心核验尺寸 `390×844`），同时需兼顾桌面端 `1280×800` 正常显示。

---

## 一、卡片容器与内容内边距规范（严禁内容贴边）

1. **严格区分 `.panel` 的内边距归属**：
   - **内容/表单/详情类白卡**：若 `.panel` 本身未设置 `padding`（桌面端依靠 `.panel-header` 和 `.panel-body` 提供留白），移动端**严禁**将 `.panel-body` 覆盖为 `padding: 12px 0 0 !important;`（该写法会清零左右及底部内边距，导致输入框、摘要行直接紧贴白卡边缘）。
   - **标准写法**：
     ```css
     @media (max-width: 768px) {
       .panel-header {
         padding: 12px 14px;
       }
       .panel-body {
         padding: 14px !important;
         overflow: hidden;
       }
     }
     ```
   - **特例**：仅当外层 `.panel` 自身已显式设置 `padding: 14px` 时（如部分仪表盘卡片或树形面板），内部的 `.panel-body` 才可设为 `padding: 12px 0 0 !important;` 以避免双倍留白。
2. **列表降级卡片外层去白底**：
   - 仅包裹降级表格（`table.data-table`）或移动端卡片列表（`.mobile-card-list` / `.doctor-card-grid` / `.store-card-grid`）的 `.panel` 去除白底；其余所有表单、图表、信息、摘要类 `.panel` 必须保留 `#FFFFFF` 背景、圆角与阴影。

---

## 二、标签防换行与同行紧凑排版规范

1. **短标签严禁折行**：
   - 表单标签（`.form-label`）、摘要字段名（`<dl>` 中的 `<dt>`）、图例项（`.legend-item`）、时间段文字（`.slot-item`）等短文本应统一设置：
     ```css
     white-space: nowrap;
     ```
2. **同行头部/工具栏防挤压与防裁切**（例如月份切换器 + 图例、标题 + 操作按钮）：
   - 移动端必须收紧水平 `gap`（建议 `6px ~ 8px`），取消桌面端过大的固定 `min-width`（如将 `.month-label` 的 `min-width: 100px` 重置为 `min-width: auto`），缩小箭头或图标按钮尺寸并设置 `flex-shrink: 0`。
   - 确认在 `390px` 视口（扣除页面边距 `24px` 与卡片内边距 `28px`，实际可用宽度约 `336px`）下，整行内容不折行、右侧不被裁切。

---

## 三、表单网格双列适配与控件高度统一

1. **合理支持双列排版**：
   - 短字段（如「预约类型」+「挂号费」、「就诊门店」+「就诊医生」、两项短数字/状态配置等）在移动端采用双列网格，避免单列拉得过长：
     ```css
     @media (max-width: 768px) {
       .form-grid {
         grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
         gap: 10px 12px;
       }
       .form-group {
         min-width: 0;
       }
       .form-group.full {
         grid-column: 1 / -1;
       }
     }
     ```
   - 长输入框、文本域（`t-textarea`）、多选标签组、图片上传区等使用 `.form-group.full` 独占整行。
   - 网格项必须设置 `min-width: 0`，防止长下拉选项撑破网格列宽。
2. **同排控件视觉尺寸完全一致**：
   - 自定义输入容器（如带前缀的 `.input-group`、自定义选择器等）在移动端必须与同排 TDesign 控件（`.t-select .t-input`、`.t-input`）保持相同的高度、圆角、边框色和底色：
     ```css
     @media (max-width: 768px) {
       .input-group {
         height: 40px;
         border-radius: 10px;
         border-color: #E2E8F0;
         background: #F8FAFC;
       }
     }
     ```

---

## 四、防横向溢出与局部横向滚动规范

1. **全链路 `min-width: 0` 约束**：
   - 在 `@media (max-width: 768px)` 中，必须对页面主容器、工作区网格、`.panel`、`.panel-body` 及网格直接子元素设置：
     ```css
     min-width: 0;
     max-width: 100%;
     box-sizing: border-box;
     ```
2. **局部横滑不撑破页面**：
   - 需要横向滑动的区块（如日期横滑条 `.dates-scroller`、宽数据表格容器）必须限制 `max-width: 100%; overflow-x: auto;`，隐藏多余滚动条（`scrollbar-width: none;`），严禁将桌面端 `min-width` 直接暴露到页面主文档流造成整页左右晃动或右侧裁切。

---

## 五、底部悬浮按钮与 CSS 选择器禁忌

1. **二级页面操作按钮底部悬浮**：
   - 新建、编辑、详情等二级页面的主操作按钮组（如「取消」「保存」「确认创建」「改约」）在移动端统一通过 `.mobile-detail-actions` 固定在页面底部悬浮展示，并为页面内容底部预留安全间距，防止遮挡末张卡片内容。
2. **禁止使用嵌套 `:has()` 选择器**：
   - Chromium 不支持嵌套 `:has()`（如 `.a:has(.b:has(.c))`），整条 CSS 规则会被浏览器直接丢弃导致样式完全失效。如需组合条件，应拆分为独立类名或扁平兄弟选择器。

---

## 六、页面改造交付前自检清单（Checklist）

每次适配或修改页面样式后，交付前必须逐项核对：

- [ ] **无内容贴边**：所有白色 `.panel` 内的表单、文本、摘要、图表与卡片左右/底部边缘保持 `14px` 内边距，标题与正文左边缘对齐。
- [ ] **无标签换行/裁切**：`390×844` 视口下，表单标签、摘要 `<dt>`、图例、时段标签、卡片头部徽标均单行完整显示，无折行、无右侧截断。
- [ ] **控件等高对齐**：同排的 `<t-select>`、`<t-input>`、自定义 `.input-group` 高度（`40px`）、圆角（`10px`）与底色一致，底部悬浮按钮组高度一致且无贴边。
- [ ] **双列布局合理**：短字段双列排布时无溢出、长字段（如备注）正确跨列占满。
- [ ] **无横向溢出**：`document.documentElement.scrollWidth <= window.innerWidth`，页面整体无横向滚动条。
- [ ] **双端与构建通过**：在移动端（`390×844`）与桌面端（`1280×800`）均完成视觉确认，且 `npm --prefix hanjing-clinic-管理后台源码-20260607 run build`（`vue-tsc --noEmit && vite build`）通过。
