# 公共主页个人批量授权写契约与待处理邀请 SSR 字段（脱敏）

- 抓包时间：2026-12-02 18:10–18:30（Asia/Shanghai）
- 抓包环境：`127.0.0.1:9222`（账号 A 主页侧实测触发 `code: 2136001` 2FA 挑战）+ `127.0.0.1:9223`（账号 B 主页侧完整跑通 5 项写操作 + Step 5 非空 SSR 提取 + Step 6 撤销与清零回查）
- 脱敏：`{uid}`、`{target_uid}`、`{page_profile_id}`、`{page_internal_id}`、`{page_name}`、`{invite_id}`、`{person_name}`、`{search_query}`、`{email}`、`@password_envelope@`、`@cursor@`、`@redacted_challenge@` 为占位；`friendlyName`、`doc_id`、`task_id`、权限枚举、固定常量原样保留
- 上游依据：[contracts.md](contracts.md) · [ADR-0007](../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [ADR-0008](../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md)

---

## 0. 总览表（5 项写契约 + 待处理邀请主键）

| 操作 / 字段 | `friendlyName` | `doc_id` | 端点与方法 | `av` / `__user` 归属 | 关键成功判据 |
|---|---|---|---|---|---|
| `switchPageProfile` | `CometProfileSwitchMutation` | `29569331136046912` | `POST https://www.facebook.com/api/graphql/` | `{uid}`（切换前个人主账号） | `data.profile_switcher_comet_login.id === "{page_profile_id}"` |
| `resolvePageTargetUser` | `useProfilePlusAddPermissionsSearchDataSourceQuery` | `9673725249401044` | `POST https://www.facebook.com/api/graphql/` | `{page_profile_id}`（已切换为主页身份） | `data.profile_plus_user_search[]` 命中目标 `{user_id, name}` |
| `reauthPagePassword` | `ProfilePlusMarkReauthedMutation` | `24066063156313418` | `POST https://www.facebook.com/api/graphql/` | `{page_profile_id}` | `data.admin_management_mark_reauthed.reauth_is_successful === true`（密码失败时返回 `false`） |
| `invitePagePersonalAdmin` | `ProfilePlusCoreAppAdminInviteMutation` | `28337766255905652` | `POST https://www.facebook.com/api/graphql/` | `{page_profile_id}` | `data.profile_plus_core_admin_invite.is_invite_sent === true`；遇 2FA 返回 `errors[0].code === 2136001`（`data.profile_plus_core_admin_invite = null`） |
| 待处理邀请主键（SSR + 回执） | 文档 SSR `CometProfilePlusAdminPermissionsRootQuery`（SPA 切换亦可见 `doc_id: 29023778843926191`） | SSR preload / `29023778843926191` | 文档 HTML `viewer.actor.outgoing_core_app_admin_invites[]` | `{page_profile_id}` | 元素内 `profile_admin_invite_id`（与 `id` 同值，`{invite_id}`） |
| `cancelPageAdminInvite` | `ProfilePlusCancelAdminInviteMutation` | `29139951252361418` | `POST https://www.facebook.com/api/graphql/` | `{page_profile_id}` | `data.cancel_profile_plus_admin_invite.outgoing_core_app_admin_invites` 为 `[]` 且包含 `id: "{page_profile_id}"` |

> 伴随辅助查询（实测观测）：
> - 打开密码重验弹窗：`ProfilePlusReauthPasswordStepQuery`（`doc_id: 23900760922861576`，`variables: {}`）
> - 触发 `2136001` 2FA 挑战：`TwoStepVerificationRootQuery`（`doc_id: 26677319665197312`）

---

## 1. `switchPageProfile`（切换为主页身份）

- **端点**：`POST https://www.facebook.com/api/graphql/`
- **鉴权**：Cookie 会话 + 表单 `fb_dtsg` / `lsd` / `jazoest`（无 Bearer）
- **`av` / `__user`**：切换前发起方身份（从个人主账号切向主页时为 `{uid}`；从主页切回个人或切另一主页时为当前主页 `{page_profile_id}`）
- **`friendlyName`**：`CometProfileSwitchMutation`
- **`doc_id`**：`29569331136046912`

### 1.1 `variables`（递归）

```json
{
  "profile_id": "{page_profile_id}"
}
```

### 1.2 响应骨架

```json
{
  "data": {
    "profile_switcher_comet_login": {
      "name": "{person_name}",
      "id": "{page_profile_id}"
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

- **成功判据**：`data.profile_switcher_comet_login.id === "{page_profile_id}"`。

---

## 2. `resolvePageTargetUser`（搜索并解析受权目标人）

- **页面**：`https://www.facebook.com/settings/?tab=profile_access`
- **端点**：`POST https://www.facebook.com/api/graphql/`
- **`av` / `__user`**：`{page_profile_id}`（15 位主页公开编号）
- **`friendlyName`**：`useProfilePlusAddPermissionsSearchDataSourceQuery`
- **`doc_id`**：`9673725249401044`

### 2.1 `variables`（递归）

```json
{
  "search_term": "{search_query}"
}
```

### 2.2 响应骨架

```json
{
  "data": {
    "profile_plus_user_search": [
      {
        "user_id": "{target_uid}",
        "name": "{person_name}",
        "profile_pic_url": "https://scontent.fbcdn.net/@redacted@",
        "description": null
      }
    ]
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

- **目标解析路径**：`data.profile_plus_user_search[].user_id` 与 `data.profile_plus_user_search[].name`。

---

## 3. `reauthPagePassword`（密码重验）

- **触发前置查询**：打开密码弹窗时先发 `ProfilePlusReauthPasswordStepQuery`（`doc_id: 23900760922861576`，`variables: {}`，`av = __user = "{page_profile_id}"`）。
- **端点**：`POST https://www.facebook.com/api/graphql/`
- **`av` / `__user`**：`{page_profile_id}`
- **`friendlyName`**：`ProfilePlusMarkReauthedMutation`
- **`doc_id`**：`24066063156313418`

### 3.1 `variables`（递归，密码密文已剥离）

```json
{
  "input": {
    "password": {
      "sensitive_string_value": "@password_envelope@"
    },
    "actor_id": "{page_profile_id}",
    "client_mutation_id": "1"
  }
}
```

### 3.2 响应骨架（成功与失败均已实测）

```json
{
  "data": {
    "admin_management_mark_reauthed": {
      "reauth_is_successful": true
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

- **成功判据**：`data.admin_management_mark_reauthed.reauth_is_successful === true`（密码错误时实测返回 `false`，不抛 GraphQL error）。
- **与 `invitePagePersonalAdmin` 时序关系**：前端**并非**合并为单条请求，而是**严格串行连发**：
  1. `ProfilePlusMarkReauthedMutation`（`client_mutation_id: "1"`）返回 `reauth_is_successful: true`；
  2. 约 `0.87s` 后自动发出 `ProfilePlusCoreAppAdminInviteMutation`（`client_mutation_id: "2"`）。

---

## 4. `invitePagePersonalAdmin`（发出个人管理员授权邀请）

- **端点**：`POST https://business.facebook.com` 不参与，固定为 `POST https://www.facebook.com/api/graphql/`
- **`av` / `__user`**：`{page_profile_id}`
- **`friendlyName`**：`ProfilePlusCoreAppAdminInviteMutation`
- **`doc_id`**：`28337766255905652`

### 4.1 `variables`（递归，全部管理权限 / 完全控制模式）

```json
{
  "input": {
    "additional_profile_id": "{page_profile_id}",
    "admin_id": "{target_uid}",
    "grant_full_control": true,
    "actor_id": "{page_profile_id}",
    "client_mutation_id": "2"
  },
  "scale": 2
}
```

> 说明：在「全部管理权限 / 完全控制」模式下，入参通过 `grant_full_control: true` 表达，**未携带**显式 `task_ids` 数组（部分权限模式的独立 task 数组参数在本轮完全控制抓包中为 `CONFIRMED_ABSENT_IN_CAPTURE`）。

### 4.2 成功响应骨架

```json
{
  "data": {
    "profile_plus_core_admin_invite": {
      "is_invite_sent": true,
      "profile_with_biz_tools": {
        "core_app_admins_for_additional_profile": {
          "edges": [
            {
              "node": {
                "__isProfilePlusAdminInfo": "AdditionalProfileCoreAppAdminInfo",
                "admin_profile": {
                  "id": "{uid}",
                  "name": "{person_name}",
                  "profile_picture": {
                    "uri": "https://scontent.fbcdn.net/@redacted@"
                  },
                  "mma_enterprise_name": null
                },
                "admin_type": "FULL_ACCESS",
                "is_visible_admin": false,
                "permissions": [
                  "Page Deletion",
                  "Permissions",
                  "Content",
                  "Messages",
                  "Community Activity",
                  "Ads",
                  "Insights"
                ],
                "target_profile": {
                  "profile_admin_access_list_render_format": "DISPLAY_WITH_PERMISSIONS_INLINE",
                  "if_viewer_can_see_admin_list_permissions_for_profile": {
                    "id": "{page_profile_id}"
                  },
                  "id": "{page_profile_id}",
                  "if_viewer_can_see_community_permissions": null
                },
                "is_current_viewer": true,
                "is_pending_removal": false,
                "admin_row_meta_text": null,
                "can_modify_access_level": true,
                "can_viewer_remove_admin": true,
                "is_mma_admin_user": false,
                "user": {
                  "id": "{uid}"
                }
              }
            }
          ]
        },
        "outgoing_core_app_admin_invites": [
          {
            "__typename": "ProfileCoreAppAdminInvite",
            "__isProfilePlusAdminInfo": "ProfileCoreAppAdminInvite",
            "admin_profile": {
              "id": "{target_uid}",
              "name": "{person_name}",
              "profile_picture": {
                "uri": "https://scontent.fbcdn.net/@redacted@"
              },
              "mma_enterprise_name": null
            },
            "admin_type": "FULL_ACCESS",
            "is_visible_admin": false,
            "permissions": [
              "Page Deletion",
              "Permissions",
              "Content",
              "Messages",
              "Community Activity",
              "Ads",
              "Insights"
            ],
            "target_profile": {
              "profile_admin_access_list_render_format": "DISPLAY_WITH_PERMISSIONS_INLINE",
              "if_viewer_can_see_admin_list_permissions_for_profile": {
                "id": "{page_profile_id}"
              },
              "id": "{page_profile_id}",
              "if_viewer_can_see_community_permissions": null
            },
            "__isProfileAdminInvite": "ProfileCoreAppAdminInvite",
            "days_until_expiration": 30,
            "invite_row_meta_text": {
              "delight_ranges": [],
              "image_ranges": [],
              "inline_style_ranges": [],
              "aggregated_ranges": [],
              "ranges": [],
              "color_ranges": [],
              "text": "{search_query}"
            },
            "profile_admin_invite_id": "{invite_id}",
            "can_modify_access_level": false,
            "is_mma_admin_user": false,
            "id": "{invite_id}"
          }
        ],
        "id": "{page_profile_id}"
      }
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

### 4.3 2FA / `code: 2136001` 挑战响应骨架（两账号均实测捕获）

当服务端要求 2FA 复验时，`ProfilePlusCoreAppAdminInviteMutation` 返回：

```json
{
  "data": {
    "profile_plus_core_admin_invite": null
  },
  "errors": [
    {
      "message": "A server error field_exception occured. Check server logs for details.",
      "severity": "CRITICAL",
      "code": 2136001,
      "api_error_code": 200,
      "summary": "安全操作",
      "description": "{\"challenge_type\":\"reauth\",\"account_id\":{uid},\"encrypted_context\":\"@redacted_challenge@\",\"sensitive_action\":\"page_admin_create_invite\",\"use_xfac\":false,\"retry_before_passkey_upsell\":true,\"account_type\":0}",
      "description_html": null,
      "description_raw": "{\"challenge_type\":\"reauth\",\"account_id\":{uid},\"encrypted_context\":\"@redacted_challenge@\",\"sensitive_action\":\"page_admin_create_invite\",\"use_xfac\":false,\"retry_before_passkey_upsell\":true,\"account_type\":0}",
      "is_silent": false,
      "is_transient": false,
      "is_not_critical": true,
      "requires_reauth": false,
      "allow_user_retry": false,
      "path": ["profile_plus_core_admin_invite"]
    }
  ]
}
```

随后前端拉起 `TwoStepVerificationRootQuery`（`doc_id: 26677319665197312`，入参 `doesRequireTwoFacData: true`、`encryptedContext: "@redacted_challenge@"`、`isLoginChallenges: false`、`isPreAuthentication: false`）；人工通过 2FA 后，前端用同一 `client_mutation_id` 重发 `ProfilePlusCoreAppAdminInviteMutation` 并返回 `is_invite_sent: true`。

---

## 5. 待处理邀请 SSR 字段补齐（补全 `contracts.md` 缺口）

只读刷新 1 次 `https://www.facebook.com/settings/?tab=profile_access` 后，从文档 BigPipe `result.data.viewer.actor` 提取非空结构：

- **`viewer.actor.outgoing_limited_access_role_admin_invites`**：`[]`（完全控制邀请不落入此数组）
- **`viewer.actor.pending_admin_change`**：`null`
- **`viewer.actor.outgoing_core_app_admin_invites[0]`**（非空完整结构）：

```json
{
  "__typename": "ProfileCoreAppAdminInvite",
  "__isProfilePlusAdminInfo": "ProfileCoreAppAdminInvite",
  "admin_profile": {
    "id": "{target_uid}",
    "name": "{person_name}",
    "profile_picture": {
      "uri": "https://scontent.fbcdn.net/@redacted@"
    },
    "mma_enterprise_name": null
  },
  "admin_type": "FULL_ACCESS",
  "is_visible_admin": false,
  "permissions": [
    "Page Deletion",
    "Permissions",
    "Content",
    "Messages",
    "Community Activity",
    "Ads",
    "Insights"
  ],
  "target_profile": {
    "profile_admin_access_list_render_format": "DISPLAY_WITH_PERMISSIONS_INLINE",
    "if_viewer_can_see_admin_list_permissions_for_profile": {
      "id": "{page_profile_id}"
    },
    "id": "{page_profile_id}",
    "if_viewer_can_see_community_permissions": null
  },
  "__isProfileAdminInvite": "ProfileCoreAppAdminInvite",
  "days_until_expiration": 30,
  "invite_row_meta_text": {
    "delight_ranges": [],
    "image_ranges": [],
    "inline_style_ranges": [],
    "aggregated_ranges": [],
    "ranges": [],
    "color_ranges": [],
    "text": "邀请将在 30 天后过期"
  },
  "profile_admin_invite_id": "{invite_id}",
  "can_modify_access_level": false,
  "is_mma_admin_user": false,
  "id": "{invite_id}"
}
```

- **撤销主键实证结论**：
  - `viewer.actor` 顶层不存在 `profile_admin_invite_id`（与 `contracts.md` 一致），但 **`outgoing_core_app_admin_invites[]` 元素内部明确存在 `profile_admin_invite_id` 与 `id`（二者同值 `{invite_id}`）**，这正是 `cancelPageAdminInvite` 所需的撤销主键！
  - `core_app_direct_admins_and_invites.edges[].node` 里的 `ProfileCoreAppAdminInvite` 节点带的是 `admin_or_invitee_id: "{target_uid}"`（受邀人 UID），**不是** `{invite_id}`，不可用于撤销入参。

### 5.1 权限任务目录常量（`delegate_page.available_permission_tasks_ui_configs[]`，完整 8 项无截断）

```json
[
  {
    "task_id": "290727579301631",
    "task_label": "所有事项",
    "task_permission_type": "FULL_CONTROL_TASK",
    "hard_implied_task_ids": [
      "461340961883703", "2565488997052663", "556750461849806", "275298030109664",
      "696659004201852", "270956550540539", "794616964377599", "997951390947110",
      "967977242754531", "1370797498202499", "1646638482463332"
    ],
    "implied_task_ids": [
      "461340961883703", "2565488997052663", "556750461849806", "275298030109664",
      "696659004201852", "270956550540539", "794616964377599", "997951390947110",
      "967977242754531", "1370797498202499", "1646638482463332"
    ]
  },
  {
    "task_id": "2565488997052663",
    "task_label": "全部（敏感操作除外）",
    "task_permission_type": "FULL_CONTROL_TASK",
    "hard_implied_task_ids": [
      "461340961883703", "556750461849806", "696659004201852", "275298030109664",
      "270956550540539", "794616964377599", "997951390947110", "967977242754531",
      "1370797498202499", "1646638482463332"
    ],
    "implied_task_ids": [
      "461340961883703", "556750461849806", "696659004201852", "275298030109664",
      "270956550540539", "794616964377599", "997951390947110", "967977242754531",
      "1370797498202499", "1646638482463332"
    ]
  },
  {
    "task_id": "461340961883703",
    "task_label": "内容、消息、社群动态、广告、成效分析、潜在客户信息、创作者内容、创作者管理",
    "task_permission_type": "PARTIAL_ACCESS_TASK",
    "hard_implied_task_ids": [
      "556750461849806", "275298030109664", "696659004201852", "270956550540539",
      "794616964377599", "997951390947110", "967977242754531", "1370797498202499",
      "1646638482463332"
    ],
    "implied_task_ids": [
      "556750461849806", "275298030109664", "696659004201852", "270956550540539",
      "794616964377599", "997951390947110", "967977242754531", "1370797498202499",
      "1646638482463332"
    ]
  },
  { "task_id": "556750461849806", "task_label": "内容", "task_permission_type": "PARTIAL_ACCESS_TASK", "hard_implied_task_ids": [], "implied_task_ids": [] },
  { "task_id": "275298030109664", "task_label": "社群动态", "task_permission_type": "PARTIAL_ACCESS_TASK", "hard_implied_task_ids": [], "implied_task_ids": [] },
  { "task_id": "696659004201852", "task_label": "消息和通话", "task_permission_type": "PARTIAL_ACCESS_TASK", "hard_implied_task_ids": [], "implied_task_ids": [] },
  { "task_id": "270956550540539", "task_label": "广告", "task_permission_type": "PARTIAL_ACCESS_TASK", "hard_implied_task_ids": [], "implied_task_ids": [] },
  { "task_id": "794616964377599", "task_label": "成效分析", "task_permission_type": "PARTIAL_ACCESS_TASK", "hard_implied_task_ids": [], "implied_task_ids": [] }
]
```

---

## 6. `cancelPageAdminInvite`（撤销待处理个人管理员邀请）

- **端点**：`POST https://www.facebook.com/api/graphql/`
- **`av` / `__user`**：`{page_profile_id}`
- **`friendlyName`**：`ProfilePlusCancelAdminInviteMutation`
- **`doc_id`**：`29139951252361418`

### 6.1 `variables`（递归）

```json
{
  "input": {
    "profile_admin_invite_id": "{invite_id}",
    "profile_with_biz_tools_id": "{page_profile_id}",
    "actor_id": "{page_profile_id}",
    "client_mutation_id": "1"
  },
  "scale": 2
}
```

### 6.2 响应骨架与回查

```json
{
  "data": {
    "cancel_profile_plus_admin_invite": {
      "outgoing_limited_access_role_admin_invites": [],
      "perms_for_limited_access_roles": [],
      "core_app_admins_for_additional_profile": {
        "edges": [
          { "node": { "...": "当前剩余正式管理员列表" } }
        ]
      },
      "outgoing_core_app_admin_invites": [],
      "id": "{page_profile_id}"
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

- **成功判据**：`data.cancel_profile_plus_admin_invite.outgoing_core_app_admin_invites` 为 `[]` 且 `data.cancel_profile_plus_admin_invite.id === "{page_profile_id}"`。
- **只读刷新回查**：再次只读加载 `settings/?tab=profile_access`，确认 `outgoing_core_app_admin_invites.length === 0`、`outgoing_limited_access_role_admin_invites.length === 0`、`pending_admin_change === null`。

---

## 7. 纪律核对

- [x] 仅写 `.scratch/page-management/page-writes-contract.md`，未修改 `extension/`、`tests/`、`scripts/`、`docs/`、`qa/`
- [x] 密码信封密文在内存中即时脱敏为 `@password_envelope@`，零落盘
- [x] 无 Cookie、`fb_dtsg`、`lsd`、`jazoest`、EAA 令牌、真实数字 ID、真实姓名或真实邮箱
- [x] 临时目录 `%TEMP%\ag-page-cap\` 已永久删除
- [x] `scripts/check.mjs --static-only` 5 项全绿（`findings: 0`）
