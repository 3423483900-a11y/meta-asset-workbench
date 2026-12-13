# Mobbin 调研归档（已正式弃用）

Status: deprecated

## 决议记录

- **已正式放弃使用 Mobbin**：按用户确认决议，本项目及后续开发全流程**不再使用 Mobbin，且停用一切除 Google 官方以外的第三方插件 / 商业 MCP**。
- **替代与现行唯一标准闭环（0 手搓零件）**：
  1. **现成开源成品组件**：通过本机 Node/npm 直接运行 `npx shadcn@latest init`（内置 `Zinc` Dark 主题变量）与 `npx shadcn@latest add` 拉取官方现成组件成品组装（`Sidebar`、`Resizable`、`Table` + `@tanstack/react-table`、`Button`、`Popover`、`RadioGroup`、`Checkbox`、`Select`、`Tabs`、`Collapsible`、`Dialog`、`AlertDialog`、`Alert`、`Tooltip`、`Sonner` + `lucide-react`）；
  2. **空间布局与交互裁决标准**：本项目本地 `.agents/skills/apple-design/`（Apple HIG Desktop 123 篇离线规范）；
  3. **官方插件核验**：仅使用 Google 官方插件（`modern-web-guidance`、`chrome-devtools`、`gemini-api`）。
