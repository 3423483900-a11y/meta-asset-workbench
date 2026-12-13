(function (global) {
  "use strict";

  var StateMod = global.V2ProtoState;
  var store = StateMod.createStore({ stepDelayMs: 2400 });

  var ui = {
    popoverOpen: false,
    popoverMode: "all",
    popoverInput: "",
    drawer: null, // { type: 'ops' | 'bm-connect' | 'bm-invite' | 'bm-add-asset' | 'bm-remove-auth' | 'page-auth' | 'pixel-share' | 'pixel-pending' | 'pixel-assign' | 'pixel-query', ... }
    modal: null
  };

  var ICONS = {
    dashboard:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
    bm:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/><path d="M9 9v.01M9 12v.01M9 15v.01M9 18v.01"/></svg>',
    page:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>',
    pixel:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    search:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    logo:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>'
  };

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message, tone) {
    var stack = document.getElementById("toastStack");
    if (!stack) return;
    var el = document.createElement("div");
    el.className = "toast toast-" + (tone || "blue");
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 3200);
  }

  function statusBadge(text) {
    var greenSet = ["正常", "已认证", "已发布", "可投放", "已具备权限", "已完成", "已关联", "活跃", "身份已核实", "可提交"];
    var amberSet = [
      "待 B 接受",
      "权限待核验",
      "结果待核验",
      "已接受，待验证",
      "A 端暂无法核验",
      "审核中",
      "已邀请，待接受",
      "暂停中",
      "执行中"
    ];
    var redSet = ["受限", "未发布", "失败", "登录失效", "已失效"];
    var cls = "badge-gray";
    if (greenSet.indexOf(text) !== -1) cls = "badge-green";
    else if (amberSet.indexOf(text) !== -1) cls = "badge-amber";
    else if (redSet.indexOf(text) !== -1) cls = "badge-red";
    return '<span class="badge ' + cls + '">' + esc(text) + "</span>";
  }

  function batchStatusBadge(status) {
    if (status === "running" || status === "queued") return '<span class="badge badge-blue">执行中</span>';
    if (status === "paused") return '<span class="badge badge-amber">已暂停</span>';
    if (status === "completed") return '<span class="badge badge-green">已完成</span>';
    if (status === "abandoned") return '<span class="badge badge-gray">已放弃未发项</span>';
    return '<span class="badge badge-gray">' + esc(status) + "</span>";
  }

  function renderSidebar() {
    var st = store.getState();
    var nav = document.getElementById("sidebar");
    var modeLabel = st.mode === "real" ? "真实模式" : "测试模式";
    var modeDotClass = st.account.status === "expired" ? "dot-red" : st.mode === "real" ? "dot-green" : "dot-amber";

    nav.innerHTML =
      '<div class="sidebar-top">' +
      '  <div class="brand-header">' +
      '    <div class="brand-logo">' + ICONS.logo + "</div>" +
      '    <div><div class="brand-title">Meta 资产工作台</div></div>' +
      "  </div>" +
      '  <div class="nav-list">' +
      '    <button type="button" class="nav-item ' + (st.activePage === "dashboard" ? "active" : "") + '" data-nav="dashboard">' +
      ICONS.dashboard +
      "<span>仪表盘</span></button>" +
      "  </div>" +
      '  <div class="nav-section-label">核心资产管理</div>' +
      '  <div class="nav-list">' +
      '    <button type="button" class="nav-item ' + (st.activePage === "bm" ? "active" : "") + '" data-nav="bm">' +
      ICONS.bm +
      "<span>BM 管理</span></button>" +
      '    <button type="button" class="nav-item ' + (st.activePage === "page" ? "active" : "") + '" data-nav="page">' +
      ICONS.page +
      "<span>主页管理</span></button>" +
      '    <button type="button" class="nav-item ' + (st.activePage === "pixel" ? "active" : "") + '" data-nav="pixel">' +
      ICONS.pixel +
      "<span>像素管理</span></button>" +
      "  </div>" +
      "</div>" +
      '<div class="sidebar-footer">' +
      '  <button type="button" class="identity-pill" id="sidebarIdentityBtn" title="点击返回仪表盘">' +
      '    <div class="avatar-circle">' + esc(st.account.name.slice(0, 1)) + "</div>" +
      '    <div class="identity-meta">' +
      '      <div class="identity-name">' + esc(st.account.name) + "</div>" +
      '      <div class="identity-mode"><span class="dot ' + modeDotClass + '"></span><span>' + modeLabel + "</span></div>" +
      "    </div>" +
      "  </button>" +
      "</div>";
  }

  function renderOpsEarTab() {
    var st = store.getState();
    var ear = document.getElementById("opsEarTab");
    var activeOrPaused = st.batches.filter(function (b) {
      return b.status === "running" || b.status === "paused";
    }).length;
    var hasPaused = st.batches.some(function (b) {
      return b.status === "paused";
    });
    var hasRunning = st.batches.some(function (b) {
      return b.status === "running";
    });
    var dotClass = hasPaused ? "dot-amber" : hasRunning ? "dot-blue" : "dot-gray";
    ear.innerHTML =
      '<span class="dot ' + dotClass + '"></span>' +
      '<span class="ops-ear-text">操作记录</span>' +
      '<span class="ops-ear-count mono">' + (activeOrPaused || st.batches.length) + "</span>";
  }

  function renderDashboard() {
    var st = store.getState();
    var pendingBatches = st.batches.filter(function (b) {
      return b.status === "paused" || b.status === "running";
    });
    var isExpired = st.account.status === "expired";

    var pendingBannerHtml = "";
    if (pendingBatches.length > 0) {
      var pausedCount = pendingBatches.filter(function (b) {
        return b.status === "paused";
      }).length;
      pendingBannerHtml =
        '<div class="pending-banner">' +
        "  <div>" +
        '    <div class="pending-banner-title">存在 ' +
        pendingBatches.length +
        " 个未完成批次" +
        (pausedCount > 0 ? "（其中 " + pausedCount + " 个已暂停待处理）" : "") +
        "</div>" +
        '    <div class="pending-banner-desc">点击右侧展开「操作记录」抽屉，可核对作用域（mode + accountId + bmId）后执行「恢复批次」或「放弃未执行项」。</div>' +
        "  </div>" +
        '  <button type="button" class="btn btn-primary" id="dashOpenOpsBtn">查看操作记录</button>' +
        "</div>";
    }

    var simOptions = [
      { id: "normal", label: "全部正常" },
      { id: "mixed_skip_fail", label: "含已存在跳过 + 单项失败" },
      { id: "circuit_breaker", label: "触发 2136001 或登录失效熔断" },
      { id: "interrupt_resume", label: "模拟中断并演示恢复批次" }
    ];

    return (
      '<div class="page-header">' +
      "  <div>" +
      '    <h1 class="page-title">仪表盘</h1>' +
      "  </div>" +
      "</div>" +
      pendingBannerHtml +
      '<div class="dashboard-grid">' +
      '  <section class="card">' +
      '    <div class="card-title-row">' +
      '      <h2 class="card-title">当前操作身份</h2>' +
      (isExpired
        ? '<span class="badge badge-red">登录失效</span>'
        : '<span class="badge badge-green">身份已核实</span>') +
      "    </div>" +
      '    <div class="kv-list">' +
      '      <div class="kv-row"><span class="kv-label">FB 账号</span><span class="kv-value">' + esc(st.account.name) + ' · <span class="mono">' + esc(st.account.id) + "</span></span></div>" +
      '      <div class="kv-row"><span class="kv-label">脱敏邮箱</span><span class="kv-value mono">' + esc(st.account.email) + "</span></div>" +
      '      <div class="kv-row"><span class="kv-label">上次核验时间</span><span class="kv-value mono">' + esc(st.account.lastVerifiedAt) + "</span></div>" +
      "    </div>" +
      '    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">' +
      '      <button type="button" class="btn btn-primary" id="reverifyBtn">' + ICONS.refresh + "<span>重新核验</span></button>" +
      '      <button type="button" class="btn" id="toggleAccountExpireBtn">' + (isExpired ? "恢复为身份已核实" : "模拟切换为登录失效") + "</button>" +
      "    </div>" +
      "  </section>" +
      '  <section class="card">' +
      '    <div class="card-title-row">' +
      '      <h2 class="card-title">运行环境与诊断</h2>' +
      '      <span class="badge ' + (st.mode === "real" ? "badge-blue" : "badge-amber") + '">' + (st.mode === "real" ? "Browser Session" : "Fixture") + "</span>" +
      "    </div>" +
      '    <div class="kv-list">' +
      '      <div class="kv-row">' +
      '        <span class="kv-label">数据来源</span>' +
      '        <div class="segmented">' +
      '          <button type="button" class="segmented-btn ' + (st.mode === "real" ? "active" : "") + '" data-mode="real">真实模式（Browser Session）</button>' +
      '          <button type="button" class="segmented-btn ' + (st.mode === "fixture" ? "active" : "") + '" data-mode="fixture">测试模式（Fixture）</button>' +
      "        </div>" +
      "      </div>" +
      '      <div class="kv-row"><span class="kv-label">当前生效通道</span><span class="kv-value">' + (st.mode === "real" ? "Browser Session（同会话凭证隔离）" : "Fixture（离线脱敏样本）") + "</span></div>" +
      '      <div class="kv-row"><span class="kv-label">脱敏安全边界</span><span class="kv-value">仅统计数值与状态，绝不含 Cookie / Token / 密码</span></div>' +
      "    </div>" +
      '    <div style="display:flex;gap:8px;margin-top:14px">' +
      '      <button type="button" class="btn" id="copyDiagnosticsBtn">复制脱敏诊断摘要</button>' +
      "    </div>" +
      "  </section>" +
      "</div>" +
      '<section class="simulator-card">' +
      '  <div class="card-title-row" style="margin-bottom:4px">' +
      '    <div style="display:flex;align-items:center;gap:8px">' +
      '      <span class="badge badge-gray">验收辅助</span>' +
      '      <span style="font-weight:600;color:var(--text-primary)">原型异常场景模拟器</span>' +
      "    </div>" +
      '    <button type="button" class="btn btn-sm" id="resetProtoBtn">重置原型状态</button>' +
      "  </div>" +
      '  <div style="font-size:12px;color:var(--text-secondary)">切换下列场景后，在任意资产页提交批量操作即可观察串行执行、单项失败、熔断暂停与恢复批次流程。</div>' +
      '  <div class="simulator-options">' +
      simOptions
        .map(function (opt) {
          return (
            '<button type="button" class="sim-pill ' +
            (st.simulator === opt.id ? "active" : "") +
            '" data-sim="' +
            opt.id +
            '">' +
            esc(opt.label) +
            "</button>"
          );
        })
        .join("") +
      "  </div>" +
      "</section>"
    );
  }

  function renderUpdateHeader(viewKey, title, subtitle) {
    var st = store.getState();
    var view = st.views[viewKey];
    var statusText = view.loaded ? "上次更新 " + view.lastUpdated : "尚未拉取资产";
    var dotCls = view.loaded ? "dot-green" : "dot-gray";

    var popoverHtml = "";
    if (ui.popoverOpen) {
      var radios = "";
      if (viewKey === "bm") {
        radios =
          renderPopoverRadio("all", "所有 BM", "拉取当前 FB 账号可见的全部 BM 列表") +
          renderPopoverRadio("by_bm_id", "根据 BM ID 过滤", "多行或英文逗号分隔输入目标 BM ID", true);
      } else if (viewKey === "page") {
        radios =
          renderPopoverRadio("all", "所有主页", "拉取当前 FB 账号有权限的公共主页") +
          renderPopoverRadio("by_page_id", "根据主页 ID 过滤", "按指定主页业务 ID 精确拉取", true) +
          renderPopoverRadio("by_bm_id", "根据 BM ID 过滤", "仅拉取指定归属 BM 下的主页", true);
      } else {
        radios =
          renderPopoverRadio("all", "所有像素", "拉取关联与受分享像素清单") +
          renderPopoverRadio("by_pixel_id", "根据像素 ID 过滤", "按指定像素业务 ID 过滤", true) +
          renderPopoverRadio("by_bm_id", "根据 BM ID 过滤", "按关联 BM 或创建 BM ID 过滤", true);
      }
      popoverHtml =
        '<div class="popover" id="updatePopover">' +
        '  <div class="popover-title">选择拉取范围</div>' +
        '  <div class="radio-stack">' + radios + "</div>" +
        (ui.popoverMode !== "all"
          ? '<div style="margin-top:10px"><textarea class="textarea" id="popoverFilterInput" style="min-height:72px" placeholder="每行一个 ID，或使用英文逗号分隔">' +
            esc(ui.popoverInput) +
            "</textarea></div>"
          : "") +
        '  <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">' +
        '    <button type="button" class="btn btn-sm" id="popoverCancelBtn">取消</button>' +
        '    <button type="button" class="btn btn-sm btn-primary" id="popoverConfirmBtn">确定</button>' +
        "  </div>" +
        "</div>";
    }

    return (
      '<div class="page-header">' +
      "  <div>" +
      '    <h1 class="page-title">' + esc(title) + "</h1>" +
      "  </div>" +
      '  <div class="header-actions">' +
      '    <span class="update-status"><span class="dot ' + dotCls + '"></span><span class="mono">' + esc(statusText) + "</span></span>" +
      '    <button type="button" class="btn btn-primary" id="openUpdatePopoverBtn">' + ICONS.refresh + "<span>更新</span></button>" +
      popoverHtml +
      "  </div>" +
      "</div>"
    );
  }

  function renderPopoverRadio(val, title, desc, showIdHint) {
    var checked = ui.popoverMode === val;
    return (
      '<label class="radio-option ' + (checked ? "selected" : "") + '">' +
      '  <input type="radio" name="popoverFilterMode" value="' + val + '" ' + (checked ? "checked" : "") + ">" +
      "  <div>" +
      '    <div style="font-weight:600;font-size:12.5px">' + esc(title) + "</div>" +
      '    <div style="font-size:11.5px;color:var(--text-secondary)">' + esc(desc) + (showIdHint ? "" : "") + "</div>" +
      "  </div>" +
      "</label>"
    );
  }

  function renderEmptyAssetState(viewKey, heading, hint) {
    return (
      '<div class="workspace-panel">' +
      '<div class="empty-state">' +
      '  <div class="empty-icon">' + (viewKey === "bm" ? ICONS.bm : viewKey === "page" ? ICONS.page : ICONS.pixel) + "</div>" +
      '  <h2 class="empty-title">' + esc(heading) + "</h2>" +
      '  <p class="empty-desc">' + esc(hint) + "</p>" +
      '  <button type="button" class="btn" id="emptyTriggerUpdateBtn" style="margin-top:6px">' + ICONS.refresh + "<span>立即更新拉取</span></button>" +
      "</div>" +
      "</div>"
    );
  }

  function renderPanelFooter(viewKey, rowsCount, selectedCount) {
    var view = store.getState().views[viewKey];
    var scope = "当前范围：全部";
    if (view.filterMode !== "all") scope = "当前范围：已按" + (view.filterMode === "by_bm_id" ? " BM ID " : view.filterMode === "by_page_id" ? "主页 ID " : "像素 ID ") + "过滤";
    if (view.search && view.search.trim()) scope += " · 搜索「" + view.search.trim() + "」";
    return (
      '<div class="panel-footer">' +
      '  <span id="panelFooterSummary">总计: <span class="mono">' + rowsCount + '</span> 项 · 已选 <span class="mono">' + selectedCount + "</span> 项</span>" +
      '  <span id="panelFooterScope">' + esc(scope) + ' · 上次更新 <span class="mono">' + esc(view.lastUpdated || "—") + "</span></span>" +
      "</div>"
    );
  }

  function renderBmPage() {
    var st = store.getState();
    var view = st.views.bm;
    var header = renderUpdateHeader("bm", "BM 管理", "按需拉取当前 FB 账号关联的 BM，并通过抽屉执行接入、授权、资产接入与授权移除。");
    if (!view.loaded) {
      return header + renderEmptyAssetState("bm", "尚未加载 BM 资产", "遵循按需拉取原则，请点击右上角「更新」选择拉取全部 BM 或按 BM ID 过滤。");
    }

    var rows = store.getFilteredBms();
    var selCount = view.selectedIds.length;
    var allVisibleChecked =
      rows.length > 0 &&
      rows.every(function (r) {
        return view.selectedIds.indexOf(r.id) !== -1;
      });

    var toolbar =
      '<div class="panel-toolbar">' +
      '  <div class="toolbar-left">' +
      '<span class="selected-chip mono' + (selCount === 0 ? " is-empty" : "") + '">' + selCount + ' <button type="button" data-clear-sel="bm" title="清空已选" ' + (selCount === 0 ? "disabled" : "") + '>×</button></span>' +
      '    <button type="button" class="btn btn-primary" data-action="bm-connect">接入 BM</button>' +
      '    <button type="button" class="btn" data-action="bm-invite" ' + (selCount < 1 ? "disabled" : "") + ">增加授权</button>" +
      '    <button type="button" class="btn" data-action="bm-add-asset" ' + (selCount < 1 ? "disabled" : "") + ">增加资产</button>" +
      '    <button type="button" class="btn btn-danger" data-action="bm-remove-auth" ' + (selCount !== 1 ? "disabled" : "") + ">删除授权</button>" +
      "  </div>" +
      '  <div class="toolbar-right">' +
      '    <div class="search-box">' + ICONS.search + '<input class="input" id="assetSearchInput" data-search="bm" placeholder="按 BM 名称或 ID 搜索" value="' + esc(view.search) + '"></div>' +
      "  </div>" +
      "</div>";

    var tableRows = renderBmTableRows(rows, view.selectedIds);
    return (
      header +
      '<div class="workspace-panel">' +
      toolbar +
      '<div class="table-scroll">' +
      '  <table class="data-table">' +
      "    <thead><tr>" +
      '      <th class="col-check"><input type="checkbox" class="checkbox" id="selectAllCheckbox" ' + (allVisibleChecked ? "checked" : "") + "></th>" +
      "      <th>BM 名称</th><th>状态</th><th>BM 类型</th><th>权限</th><th>认证状态</th><th>管理员数</th>" +
      "    </tr></thead>" +
      '    <tbody id="assetTableBody">' + tableRows + "</tbody>" +
      "  </table>" +
      "</div>" +
      renderPanelFooter("bm", rows.length, selCount) +
      "</div>"
    );
  }

  function renderBmTableRows(rows, selectedIds) {
    if (rows.length === 0) {
      return '<tr><td colspan="7" style="text-align:center;color:var(--text-secondary);padding:36px">当前筛选条件下无匹配 BM</td></tr>';
    }
    return rows
      .map(function (b) {
        var checked = selectedIds.indexOf(b.id) !== -1;
        var dotCls = b.statusKind === "active" ? "dot-green" : "dot-red";
        return (
          '<tr class="' + (checked ? "row-selected" : "") + '">' +
          '  <td class="col-check"><input type="checkbox" class="checkbox row-checkbox" data-id="' + esc(b.id) + '" ' + (checked ? "checked" : "") + "></td>" +
          '  <td><div class="asset-cell"><div class="avatar-square">' + esc(b.name.slice(0, 1)) + '</div><div><div class="asset-name">' + esc(b.name) + '</div><div class="asset-id mono">' + esc(b.id) + "</div></div></div></td>" +
          '  <td><span style="display:inline-flex;align-items:center;gap:6px"><span class="dot ' + dotCls + '"></span>' + esc(b.status) + "</span></td>" +
          "  <td>" + esc(b.bmType) + "</td>" +
          '  <td><span class="badge badge-gray">' + esc(b.role) + "</span></td>" +
          "  <td>" + statusBadge(b.verificationStatus) + "</td>" +
          '  <td class="mono">' + b.adminCount + "</td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function renderPagePage() {
    var st = store.getState();
    var view = st.views.page;
    var header = renderUpdateHeader("page", "主页管理", "按需拉取公共主页，核对归属 BM 与投放资格，并通过「授权」抽屉执行个人授权与记录审计。");
    if (!view.loaded) {
      return header + renderEmptyAssetState("page", "尚未加载公共主页", "请点击右上角「更新」选择拉取所有主页，或按主页 ID / BM ID 过滤。");
    }

    var rows = store.getFilteredPages();
    var selCount = view.selectedIds.length;
    var allVisibleChecked =
      rows.length > 0 &&
      rows.every(function (r) {
        return view.selectedIds.indexOf(r.id) !== -1;
      });

    var toolbar =
      '<div class="panel-toolbar">' +
      '  <div class="toolbar-left">' +
      '<span class="selected-chip mono' + (selCount === 0 ? " is-empty" : "") + '">' + selCount + ' <button type="button" data-clear-sel="page" title="清空已选" ' + (selCount === 0 ? "disabled" : "") + '>×</button></span>' +
      '    <button type="button" class="btn btn-primary" data-action="page-auth" ' + (selCount < 1 ? "disabled" : "") + ">授权</button>" +
      "  </div>" +
      '  <div class="toolbar-right">' +
      '    <div class="search-box">' + ICONS.search + '<input class="input" id="assetSearchInput" data-search="page" placeholder="按主页名称、ID 或归属 BM 搜索" value="' + esc(view.search) + '"></div>' +
      "  </div>" +
      "</div>";

    return (
      header +
      '<div class="workspace-panel">' +
      toolbar +
      '<div class="table-scroll">' +
      '  <table class="data-table">' +
      "    <thead><tr>" +
      '      <th class="col-check"><input type="checkbox" class="checkbox" id="selectAllCheckbox" ' + (allVisibleChecked ? "checked" : "") + "></th>" +
      "      <th>主页名称</th><th>主页类型</th><th>归属 BM</th><th>发布状态</th><th>投放资格</th>" +
      "    </tr></thead>" +
      '    <tbody id="assetTableBody">' + renderPageTableRows(rows, view.selectedIds) + "</tbody>" +
      "  </table>" +
      "</div>" +
      renderPanelFooter("page", rows.length, selCount) +
      "</div>"
    );
  }

  function renderPageTableRows(rows, selectedIds) {
    if (rows.length === 0) {
      return '<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);padding:36px">当前筛选条件下无匹配主页</td></tr>';
    }
    return rows
      .map(function (p) {
        var checked = selectedIds.indexOf(p.id) !== -1;
        var ownerHtml = p.ownerBmId
          ? '<div><div>' + esc(p.ownerBmName) + '</div><div class="asset-id mono">' + esc(p.ownerBmId) + "</div></div>"
          : '<span class="badge badge-gray">个人自有</span>';
        return (
          '<tr class="' + (checked ? "row-selected" : "") + '">' +
          '  <td class="col-check"><input type="checkbox" class="checkbox row-checkbox" data-id="' + esc(p.id) + '" ' + (checked ? "checked" : "") + "></td>" +
          '  <td><div class="asset-cell"><div class="avatar-square">' + esc(p.name.slice(0, 1)) + '</div><div><div class="asset-name">' + esc(p.name) + '</div><div class="asset-id mono">' + esc(p.id) + "</div></div></div></td>" +
          "  <td>" + esc(p.pageType) + "</td>" +
          "  <td>" + ownerHtml + "</td>" +
          "  <td>" + statusBadge(p.publishStatus) + "</td>" +
          "  <td>" + statusBadge(p.deliveryStatus) + "</td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function renderPixelPage() {
    var st = store.getState();
    var view = st.views.pixel;
    var header = renderUpdateHeader("pixel", "像素管理", "完整保留 V1 像素跨 BM 分享、待接受协议核验、广告账户分配与只读分享查询闭环。");
    if (!view.loaded) {
      return header + renderEmptyAssetState("pixel", "尚未加载像素资产", "请点击右上角「更新」选择拉取所有像素，或按像素 ID / BM ID 过滤。");
    }

    var rows = store.getFilteredPixels();
    var selCount = view.selectedIds.length;
    var allVisibleChecked =
      rows.length > 0 &&
      rows.every(function (r) {
        return view.selectedIds.indexOf(r.id) !== -1;
      });

    var toolbar =
      '<div class="panel-toolbar">' +
      '  <div class="toolbar-left">' +
      '<span class="selected-chip mono' + (selCount === 0 ? " is-empty" : "") + '">' + selCount + ' <button type="button" data-clear-sel="pixel" title="清空已选" ' + (selCount === 0 ? "disabled" : "") + '>×</button></span>' +
      '    <button type="button" class="btn btn-primary" data-action="pixel-share" ' + (selCount < 1 ? "disabled" : "") + ">BM 间分享</button>" +
      '    <button type="button" class="btn" data-action="pixel-pending">待接受核验</button>' +
      '    <button type="button" class="btn" data-action="pixel-assign" ' + (selCount < 1 ? "disabled" : "") + ">分配像素</button>" +
      '    <button type="button" class="btn" data-action="pixel-query" ' + (selCount < 1 ? "disabled" : "") + ">分享查询</button>" +
      "  </div>" +
      '  <div class="toolbar-right">' +
      '    <div class="search-box">' + ICONS.search + '<input class="input" id="assetSearchInput" data-search="pixel" placeholder="按像素名称、ID 或 BM 搜索" value="' + esc(view.search) + '"></div>' +
      "  </div>" +
      "</div>";

    return (
      header +
      '<div class="workspace-panel">' +
      toolbar +
      '<div class="table-scroll">' +
      '  <table class="data-table">' +
      "    <thead><tr>" +
      '      <th class="col-check"><input type="checkbox" class="checkbox" id="selectAllCheckbox" ' + (allVisibleChecked ? "checked" : "") + "></th>" +
      "      <th>像素</th><th>关联 BM</th><th>创建 BM</th><th>角色</th><th>核验状态</th>" +
      "    </tr></thead>" +
      '    <tbody id="assetTableBody">' + renderPixelTableRows(rows, view.selectedIds) + "</tbody>" +
      "  </table>" +
      "</div>" +
      renderPanelFooter("pixel", rows.length, selCount) +
      "</div>"
    );
  }

  function renderPixelTableRows(rows, selectedIds) {
    if (rows.length === 0) {
      return '<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);padding:36px">当前筛选条件下无匹配像素</td></tr>';
    }
    return rows
      .map(function (px) {
        var checked = selectedIds.indexOf(px.id) !== -1;
        return (
          '<tr class="' + (checked ? "row-selected" : "") + '">' +
          '  <td class="col-check"><input type="checkbox" class="checkbox row-checkbox" data-id="' + esc(px.id) + '" ' + (checked ? "checked" : "") + "></td>" +
          '  <td><div><div class="asset-name">' + esc(px.name) + '</div><div class="asset-id mono">' + esc(px.id) + "</div></div></td>" +
          '  <td><div>' + esc(px.linkedBmName) + '</div><div class="asset-id mono">' + esc(px.linkedBmId) + "</div></td>" +
          '  <td><div>' + esc(px.creatorBmName) + '</div><div class="asset-id mono">' + esc(px.creatorBmId) + "</div></td>" +
          '  <td><span class="badge badge-gray">' + esc(px.role) + "</span></td>" +
          "  <td>" + statusBadge(px.verifyStatus) + "</td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function renderMain() {
    var st = store.getState();
    var main = document.getElementById("mainContent");
    main.className = "main-content " + (st.activePage === "dashboard" ? "main-content--dashboard" : "main-content--asset");
    if (st.activePage === "dashboard") main.innerHTML = renderDashboard();
    else if (st.activePage === "bm") main.innerHTML = renderBmPage();
    else if (st.activePage === "page") main.innerHTML = renderPagePage();
    else if (st.activePage === "pixel") main.innerHTML = renderPixelPage();
  }

  // ==================== Drawer Rendering ====================

  function openDrawer(drawerState) {
    ui.drawer = drawerState;
    renderDrawer();
  }

  function closeDrawer() {
    ui.drawer = null;
    renderDrawer();
  }

  function renderDrawer() {
    var backdrop = document.getElementById("drawerBackdrop");
    var panel = document.getElementById("drawerPanel");
    if (!ui.drawer) {
      backdrop.classList.add("hidden");
      panel.innerHTML = "";
      panel.className = "drawer-panel";
      return;
    }
    backdrop.classList.remove("hidden");
    panel.className = ui.drawer.type === "ops" || ui.drawer.type === "page-auth" ? "drawer-panel wide" : "drawer-panel";

    if (ui.drawer.type === "ops") panel.innerHTML = buildOpsDrawerHtml();
    else if (ui.drawer.type === "bm-connect") panel.innerHTML = buildBmConnectDrawerHtml();
    else if (ui.drawer.type === "bm-invite") panel.innerHTML = buildBmInviteDrawerHtml();
    else if (ui.drawer.type === "bm-add-asset") panel.innerHTML = buildBmAddAssetDrawerHtml();
    else if (ui.drawer.type === "bm-remove-auth") panel.innerHTML = buildBmRemoveAuthDrawerHtml();
    else if (ui.drawer.type === "page-auth") panel.innerHTML = buildPageAuthDrawerHtml();
    else if (ui.drawer.type === "pixel-share") panel.innerHTML = buildPixelShareDrawerHtml();
    else if (ui.drawer.type === "pixel-pending") panel.innerHTML = buildPixelPendingDrawerHtml();
    else if (ui.drawer.type === "pixel-assign") panel.innerHTML = buildPixelAssignDrawerHtml();
    else if (ui.drawer.type === "pixel-query") panel.innerHTML = buildPixelQueryDrawerHtml();
  }

  function drawerHeaderHtml(title) {
    return (
      '<div class="drawer-header">' +
      '  <h2 class="drawer-title">' + esc(title) + "</h2>" +
      '  <button type="button" class="btn btn-ghost btn-sm" id="closeDrawerBtn" aria-label="关闭抽屉">' + ICONS.close + "</button>" +
      "</div>"
    );
  }

  function buildOpsDrawerHtml() {
    var st = store.getState();
    var body = "";
    if (st.batches.length === 0) {
      body =
        '<div class="empty-state" style="padding:48px 20px">' +
        '  <h3 class="empty-title">暂无操作记录</h3>' +
        '  <p class="empty-desc">在 BM 管理、主页管理或像素管理发起批量操作后，批次会按 2–5 秒间隔串行执行并记录于此。</p>' +
        "</div>";
    } else {
      body = st.batches
        .map(function (batch) {
          var total = batch.items.length;
          var doneCount = batch.items.filter(function (it) {
            return it.status === "已完成" || it.status === "已跳过" || it.status === "失败";
          }).length;
          var pct = total > 0 ? Math.round((doneCount / total) * 100) : 100;

          var pauseAlert = "";
          if (batch.status === "paused") {
            pauseAlert =
              '<div class="notice-box ' + (batch.pauseType === "interrupted" ? "notice-amber" : "notice-red") + '">' +
              '  <div style="font-weight:600;margin-bottom:4px">' +
              (batch.pauseType === "2136001"
                ? "平台级安全验证熔断（2136001）"
                : batch.pauseType === "auth_expired"
                ? "身份级熔断暂停"
                : "执行中断已暂停") +
              "</div>" +
              "  <div>" + esc(batch.pauseReason) + "</div>" +
              (batch.nativeGuide
                ? '<div style="margin-top:8px"><button type="button" class="btn btn-sm" data-batch-guide="' + esc(batch.id) + '">' + esc(batch.nativeGuide.label) + "</button></div>"
                : "") +
              "</div>";
          }

          var actionsRow = "";
          if (batch.status === "paused") {
            actionsRow =
              '<div style="display:flex;gap:8px;justify-content:flex-end">' +
              '  <button type="button" class="btn btn-sm btn-danger" data-abandon-batch="' + esc(batch.id) + '">放弃未执行项</button>' +
              '  <button type="button" class="btn btn-sm btn-primary" data-resume-batch="' + esc(batch.id) + '">恢复批次</button>' +
              "</div>";
          } else if (batch.status === "running") {
            actionsRow =
              '<div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:var(--text-secondary)">' +
              "  <span>串行调度中（同批同一时刻仅发 1 项，间隔 2–5 秒）</span>" +
              '  <button type="button" class="btn btn-sm btn-danger" data-abandon-batch="' + esc(batch.id) + '">放弃未执行项</button>' +
              "</div>";
          }

          var itemsHtml = batch.items
            .map(function (it) {
              return (
                '<div class="batch-item-row">' +
                '  <div style="min-width:0;flex:1">' +
                '    <div style="font-weight:500;color:var(--text-primary)">' + esc(it.label) + "</div>" +
                '    <div style="font-size:11px;color:var(--text-secondary)">' + esc(it.resultText) + "</div>" +
                "  </div>" +
                "  <div>" + statusBadge(it.status) + "</div>" +
                "</div>"
              );
            })
            .join("");

          return (
            '<div class="batch-card">' +
            '  <div class="batch-head">' +
            "    <div>" +
            '      <div class="batch-title">' + esc(batch.title) + ' <span class="mono" style="color:var(--text-secondary);font-weight:400">' + esc(batch.id) + "</span></div>" +
            '      <div class="scope-tag mono">作用域: ' + esc(batch.scope.mode) + " + " + esc(batch.scope.accountId) + " + " + esc(batch.scope.bmId) + "</div>" +
            "    </div>" +
            "    <div>" + batchStatusBadge(batch.status) + "</div>" +
            "  </div>" +
            '  <div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
            '  <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-secondary)">' +
            '    <span>进度 <span class="mono">' + doneCount + "/" + total + "</span></span>" +
            '    <span class="mono">' + esc(batch.createdAt) + "</span>" +
            "  </div>" +
            pauseAlert +
            '  <div style="display:flex;flex-direction:column;gap:6px">' + itemsHtml + "</div>" +
            actionsRow +
            "</div>"
          );
        })
        .join("");
    }

    return (
      drawerHeaderHtml("操作记录 · 串行批次队列") +
      '<div class="drawer-body">' +
      '  <div class="notice-box notice-blue">批次记录按 <span class="mono">mode + accountId + bmId</span> 隔离作用域；恢复时须先核对原 FB 账号及模式相符，并对「结果待核验」项先行回查。</div>' +
      body +
      "</div>"
    );
  }

  // ---- BM Drawers ----

  function buildBmConnectDrawerHtml() {
    var st = store.getState();
    var parsed = StateMod.parseInvitationLinks(ui.drawer.linksText || "");
    var countText =
      "有效且已去重 " +
      parsed.uniqueCount +
      " 条" +
      (parsed.duplicates ? "（自动合并重复 " + parsed.duplicates + " 条）" : "") +
      (parsed.invalid.length ? " · 格式无效 " + parsed.invalid.length + " 条" : "");

    return (
      drawerHeaderHtml("接入 BM") +
      '<div class="drawer-body">' +
      '  <div class="summary-box">' +
      '    <div class="summary-box-title">当前选中的 Facebook 账号（共 1 个）</div>' +
      '    <div class="target-chip">' + esc(st.account.name) + ' <span class="mono" style="color:var(--text-secondary)">' + esc(st.account.id) + "</span></div>" +
      "  </div>" +
      "  <div>" +
      '    <div class="field-label"><span>BM 授权链接 <span style="color:var(--red)">*</span></span><span style="display:inline-flex;align-items:center;gap:8px"><button type="button" class="btn btn-ghost btn-sm" data-fill-sample="bm-connect">填入示例</button><span class="mono" id="bmConnectCounter" style="font-size:11.5px;color:var(--text-secondary)">' + parsed.uniqueCount + "/100</span></span></div>" +
      '    <textarea class="textarea mono" id="bmConnectLinksInput" placeholder="https://business.facebook.com/invitation/demo_inv_001&#10;https://business.facebook.com/invitation/demo_inv_002">' +
      esc(ui.drawer.linksText || "") +
      "</textarea>" +
      '    <div class="field-hint">输入 business.facebook.com/invitation/ 授权邀请链接，每行一条，每次最多 100 条，重复邀请会自动合并</div>' +
      '    <div class="' + (parsed.tooMany ? "field-error" : "field-hint") + '" id="bmConnectStats">' + esc(countText) + (parsed.tooMany ? "（超出 100 条上限）" : "") + "</div>" +
      "  </div>" +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-primary" id="submitBmConnectBtn" ' + (parsed.uniqueCount === 0 || parsed.tooMany ? "disabled" : "") + ">开始执行</button>" +
      "</div>"
    );
  }

  function buildBmInviteDrawerHtml() {
    var st = store.getState();
    var selectedBms = st.bms.filter(function (b) {
      return st.views.bm.selectedIds.indexOf(b.id) !== -1;
    });
    var perm = ui.drawer.perm || "basic";
    var parsed = StateMod.parseEmails(ui.drawer.emailsText || "");
    var countText =
      "有效邮箱 " +
      parsed.uniqueCount +
      " 个" +
      (parsed.duplicates ? "（去重 " + parsed.duplicates + " 个）" : "") +
      (parsed.invalid.length ? " · 无效 " + parsed.invalid.length + " 行" : "");

    return (
      drawerHeaderHtml("增加授权") +
      '<div class="drawer-body">' +
      '  <div class="summary-box">' +
      '    <div class="summary-box-title">当前选中的 BM（共 ' + selectedBms.length + " 个）</div>" +
      '    <div class="chip-list">' +
      selectedBms
        .map(function (b) {
          return '<span class="target-chip">' + esc(b.name) + ' <span class="mono" style="color:var(--text-secondary)">' + esc(b.id) + "</span></span>";
        })
        .join("") +
      "    </div>" +
      "  </div>" +
      "  <div>" +
      '    <div class="field-label"><span>成员权限</span></div>' +
      '    <div class="radio-cards">' +
      '      <button type="button" class="radio-card ' + (perm === "basic" ? "selected" : "") + '" data-bm-perm="basic">' +
      '        <span class="radio-card-title">基本权限（默认）</span>' +
      "      </button>" +
      '      <button type="button" class="radio-card ' + (perm === "full" ? "selected" : "") + '" data-bm-perm="full">' +
      '        <span class="radio-card-title">完全访问权限</span>' +
      "      </button>" +
      "    </div>" +
      "  </div>" +
      "  <div>" +
      '    <div class="field-label"><span>填写授权邮箱（每行一个邮箱） <span style="color:var(--red)">*</span></span><span style="display:inline-flex;align-items:center;gap:8px"><button type="button" class="btn btn-ghost btn-sm" data-fill-sample="bm-invite">填入示例</button><span class="mono" style="font-size:11.5px;color:var(--text-secondary)" id="bmInviteCountBadge">' + parsed.uniqueCount + " 个</span></span></div>" +
      '    <textarea class="textarea mono" id="bmInviteEmailsInput" placeholder="teammate-a@example.com&#10;teammate-b@example.com">' +
      esc(ui.drawer.emailsText || "") +
      "</textarea>" +
      '    <div class="field-hint" id="bmInviteStats">' + esc(countText) + "</div>" +
      "  </div>" +
      '  <div class="notice-box notice-blue">写前防重说明：提交前将逐 BM 核对成员名册与待处理邀请，已是同权限成员或已有待处理邀请的邮箱将自动跳过。</div>' +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-primary" id="submitBmInviteBtn" ' + (parsed.uniqueCount === 0 ? "disabled" : "") + ">开始执行</button>" +
      "</div>"
    );
  }

  function buildBmAddAssetDrawerHtml() {
    var st = store.getState();
    var selectedBms = st.bms.filter(function (b) {
      return st.views.bm.selectedIds.indexOf(b.id) !== -1;
    });
    var assetMode = ui.drawer.assetMode || "claim";
    var parsed = StateMod.parsePageInputs(ui.drawer.pagesText || "");
    var riskExpanded = Boolean(ui.drawer.riskExpanded);
    var countText =
      "有效主页 " +
      parsed.uniqueCount +
      " 个" +
      (parsed.duplicates ? "（去重 " + parsed.duplicates + " 个）" : "") +
      (parsed.invalid.length ? " · 无法解析 " + parsed.invalid.length + " 行" : "");

    return (
      drawerHeaderHtml("增加资产 · 添加主页") +
      '<div class="drawer-body">' +
      '  <div class="summary-box">' +
      '    <div class="summary-box-title">当前选中的 BM（共 ' + selectedBms.length + " 个）</div>" +
      '    <div class="chip-list">' +
      selectedBms
        .map(function (b) {
          return '<span class="target-chip">' + esc(b.name) + ' <span class="mono" style="color:var(--text-secondary)">' + esc(b.id) + "</span></span>";
        })
        .join("") +
      "    </div>" +
      "  </div>" +
      "  <div>" +
      '    <div class="field-label"><span>主页添加方式（仅支持增加主页）</span></div>' +
      '    <div class="radio-cards">' +
      '      <button type="button" class="radio-card ' + (assetMode === "claim" ? "selected" : "") + '" data-bm-asset-mode="claim">' +
      '        <span class="radio-card-title">获取归属权</span>' +
      "      </button>" +
      '      <button type="button" class="radio-card ' + (assetMode === "request" ? "selected" : "") + '" data-bm-asset-mode="request">' +
      '        <span class="radio-card-title">申请访问权限</span>' +
      "      </button>" +
      "    </div>" +
      "  </div>" +
      "  <div>" +
      '    <div class="field-label"><span>填写主页 ID 或链接 <span style="color:var(--red)">*</span></span><span style="display:inline-flex;align-items:center;gap:8px"><button type="button" class="btn btn-ghost btn-sm" data-fill-sample="bm-add-asset">填入示例</button><span class="mono" style="font-size:11.5px;color:var(--text-secondary)" id="bmAddPageCountBadge">' + parsed.uniqueCount + " 个</span></span></div>" +
      '    <textarea class="textarea mono" id="bmAddPagesInput" placeholder="200010008801&#10;https://www.facebook.com/profile.php?id=200010008802">' +
      esc(ui.drawer.pagesText || "") +
      "</textarea>" +
      '    <div class="field-hint">每行一个主页 ID 或带 id 参数的 Facebook 主页链接</div>' +
      '    <div class="field-hint" id="bmAddPageStats">' + esc(countText) + "</div>" +
      "  </div>" +
      '  <div class="notice-box notice-amber">' +
      '    <button type="button" class="collapsible-header" id="toggleAssetRiskBtn">' +
      "      <span>添加主页风险提示与权限说明</span>" +
      "      <span>" + (riskExpanded ? "收起 ▲" : "展开 ▼") + "</span>" +
      "    </button>" +
      (riskExpanded
        ? '<div class="collapsible-body">1. 「获取归属权」会变更主页在 BM 间的资产归属，若主页已归属其他 BM 将被拒绝或需原 BM 释放。<br>2. 「申请访问权限」仅授予当前 BM 投放与数据权限，不影响原归属权。<br>3. 本操作范围仅包含公共主页，不涉及创建或关联广告账户。</div>'
        : "") +
      "  </div>" +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-primary" id="submitBmAddAssetBtn" ' + (parsed.uniqueCount === 0 ? "disabled" : "") + ">开始执行</button>" +
      "</div>"
    );
  }

  function buildBmRemoveAuthDrawerHtml() {
    var st = store.getState();
    var bmId = st.views.bm.selectedIds[0];
    var bm = st.bms.find(function (b) {
      return b.id === bmId;
    });
    if (!bm) return drawerHeaderHtml("删除授权") + '<div class="drawer-body">未找到选中的 BM</div>';

    var tab = ui.drawer.tab || "members";
    var q = (ui.drawer.search || "").trim().toLowerCase();
    var selectedIds = ui.drawer.selectedItemIds || [];

    var listHtml = "";
    var selectAllChecked = false;
    var selectableCount = 0;

    if (tab === "members") {
      var members = bm.members.filter(function (m) {
        if (!q) return true;
        return m.name.toLowerCase().indexOf(q) !== -1 || m.id.indexOf(q) !== -1 || m.email.toLowerCase().indexOf(q) !== -1;
      });
      var removableMembers = members.filter(function (m) {
        return !m.isCurrentAccount;
      });
      selectableCount = removableMembers.length;
      selectAllChecked =
        removableMembers.length > 0 &&
        removableMembers.every(function (m) {
          return selectedIds.indexOf(m.id) !== -1;
        });

      listHtml =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
        '  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px">' +
        '    <input type="checkbox" class="checkbox" id="removeAuthSelectAll" ' + (selectAllChecked ? "checked" : "") + " " + (selectableCount === 0 ? "disabled" : "") + ">" +
        "    <span>全选 (共 " + members.length + " 人)</span>" +
        "  </label>" +
        '  <span style="font-size:11.5px;color:var(--text-secondary)">带有「当前账号」徽章不可勾选</span>' +
        "</div>" +
        '<div class="list-stack">' +
        members
          .map(function (m) {
            var checked = selectedIds.indexOf(m.id) !== -1;
            var disabled = m.isCurrentAccount;
            return (
              '<label class="list-card ' + (disabled ? "disabled-item" : "") + '">' +
              '  <input type="checkbox" class="checkbox remove-auth-item-cb" data-item-id="' + esc(m.id) + '" ' + (checked ? "checked" : "") + " " + (disabled ? "disabled" : "") + ">" +
              '  <div class="avatar-circle">' + esc(m.name.slice(0, 1)) + "</div>" +
              '  <div class="list-card-main">' +
              '    <div class="list-card-title">' +
              "      <span>" + esc(m.name) + "</span>" +
              '      <span class="badge badge-gray">' + esc(m.role) + "</span>" +
              '      <span class="badge badge-gray">' + esc(m.permissionLevel) + "</span>" +
              statusBadge(m.activeStatus) +
              (m.isCurrentAccount ? '<span class="badge badge-blue">当前账号</span>' : "") +
              "    </div>" +
              '    <div class="list-card-sub mono">UID: ' + esc(m.id) + " · " + esc(m.email) + "</div>" +
              "  </div>" +
              "</label>"
            );
          })
          .join("") +
        "</div>";
    } else {
      var accounts = bm.adAccounts.filter(function (a) {
        if (!q) return true;
        return a.name.toLowerCase().indexOf(q) !== -1 || a.id.indexOf(q) !== -1;
      });
      selectableCount = accounts.length;
      selectAllChecked =
        accounts.length > 0 &&
        accounts.every(function (a) {
          return selectedIds.indexOf(a.id) !== -1;
        });

      listHtml =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
        '  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px">' +
        '    <input type="checkbox" class="checkbox" id="removeAuthSelectAll" ' + (selectAllChecked ? "checked" : "") + " " + (selectableCount === 0 ? "disabled" : "") + ">" +
        "    <span>全选 (共 " + accounts.length + " 个)</span>" +
        "  </label>" +
        "</div>" +
        '<div class="list-stack">' +
        accounts
          .map(function (a) {
            var checked = selectedIds.indexOf(a.id) !== -1;
            return (
              '<label class="list-card">' +
              '  <input type="checkbox" class="checkbox remove-auth-item-cb" data-item-id="' + esc(a.id) + '" ' + (checked ? "checked" : "") + ">" +
              '  <div class="list-card-main">' +
              '    <div class="list-card-title"><span>' + esc(a.name) + "</span>" + statusBadge(a.status) + "</div>" +
              '    <div class="list-card-sub mono">广告账户 ID: ' + esc(a.id) + "</div>" +
              "  </div>" +
              "</label>"
            );
          })
          .join("") +
        "</div>";
    }

    return (
      drawerHeaderHtml("删除授权 · " + bm.name) +
      '<div class="drawer-tabs">' +
      '  <button type="button" class="drawer-tab ' + (tab === "members" ? "active" : "") + '" data-remove-tab="members">删除管理员</button>' +
      '  <button type="button" class="drawer-tab ' + (tab === "ad_accounts" ? "active" : "") + '" data-remove-tab="ad_accounts">删除广告账户</button>' +
      "</div>" +
      '<div class="drawer-body">' +
      '  <div class="summary-box" style="display:flex;justify-content:space-between;align-items:center">' +
      '    <span>目标 BM：<strong style="color:var(--text-primary)">' + esc(bm.name) + '</strong></span>' +
      '    <span class="mono" style="color:var(--text-secondary)">' + esc(bm.id) + "</span>" +
      "  </div>" +
      '  <div class="search-box" style="width:100%">' + ICONS.search + '<input class="input" id="removeAuthSearchInput" placeholder="搜索名称、ID 或邮箱" value="' + esc(ui.drawer.search || "") + '"></div>' +
      listHtml +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-danger" id="submitBmRemoveAuthBtn" ' + (selectedIds.length === 0 ? "disabled" : "") + ">开始执行（已选 " + selectedIds.length + "）</button>" +
      "</div>"
    );
  }

  // ---- Page Authorization Drawer ----

  function buildPageAuthDrawerHtml() {
    var st = store.getState();
    var selectedPages = st.pages.filter(function (p) {
      return st.views.page.selectedIds.indexOf(p.id) !== -1;
    });
    var tab = ui.drawer.tab || "batch";
    var bodyHtml = "";
    var footerHtml = "";

    if (tab === "batch") {
      var parsed = StateMod.parseAdminTargets(ui.drawer.targetsText || "");
      var pwd = ui.drawer.password != null ? ui.drawer.password : st.rememberedPassword;
      var showPwd = Boolean(ui.drawer.showPassword);
      var rememberPwd = ui.drawer.rememberPassword != null ? ui.drawer.rememberPassword : Boolean(st.rememberedPassword);
      var targetHint =
        "已识别 " +
        parsed.uniqueCount +
        "/5 个对象" +
        (parsed.duplicates ? "（去重 " + parsed.duplicates + " 个）" : "") +
        (parsed.invalid.length ? " · 格式无效 " + parsed.invalid.length + " 行" : "");

      bodyHtml =
        '<div class="stepper">' +
        '  <div class="step-block">' +
        '    <div class="step-num">1</div>' +
        '    <div class="field-label"><span>批量授权的主页（共 ' + selectedPages.length + ' 个）</span><span class="badge badge-blue">默认：全部管理权限</span></div>' +
        '    <div class="chip-list">' +
        selectedPages
          .map(function (p) {
            return '<span class="target-chip">' + esc(p.name) + ' <span class="mono" style="color:var(--text-secondary)">' + esc(p.id) + "</span></span>";
          })
          .join("") +
        "    </div>" +
        "  </div>" +
        '  <div class="step-block">' +
        '    <div class="step-num">2</div>' +
        '    <div class="field-label"><span>填写新增管理员的主页网址、Facebook ID（最多 5 个）</span><span style="display:inline-flex;align-items:center;gap:8px"><button type="button" class="btn btn-ghost btn-sm" data-fill-sample="page-auth">填入示例</button><span class="mono" id="pageTargetCounter" style="color:' + (parsed.exceeded ? "var(--red)" : "var(--text-secondary)") + '">' + parsed.uniqueCount + "/5</span></span></div>" +
        '    <textarea class="textarea mono" id="pageTargetsInput" placeholder="61550000990033&#10;https://www.facebook.com/profile.php?id=61550000990044&#10;https://www.facebook.com/demo.operator">' +
        esc(ui.drawer.targetsText || "") +
        "</textarea>" +
        '    <div class="' + (parsed.exceeded ? "field-error" : "field-hint") + '" id="pageTargetsStats">' +
        esc(targetHint) +
        (parsed.exceeded ? " — 每次最多填写 5 个受权对象，请删减后再提交" : "") +
        "</div>" +
        "  </div>" +
        '  <div class="step-block">' +
        '    <div class="step-num">3</div>' +
        '    <div class="field-label"><span>当前 Facebook 账号密码</span></div>' +
        '    <div class="input-group">' +
        '      <input type="' + (showPwd ? "text" : "password") + '" class="input" id="pagePwdInput" placeholder="输入当前 FB 账号密码用于本次重验" value="' + esc(pwd || "") + '">' +
        '      <button type="button" class="input-toggle-btn" id="togglePwdVisBtn">' + (showPwd ? "隐藏" : "显示") + "</button>" +
        "    </div>" +
        '    <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;gap:10px">' +
        '      <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px">' +
        '        <input type="checkbox" class="checkbox" id="rememberPwdCb" ' + (rememberPwd ? "checked" : "") + ">记住密码" +
        "      </label>" +
        '      <button type="button" class="btn btn-sm" id="clearPwdBtn" ' + (!st.rememberedPassword && !pwd ? "disabled" : "") + ">清除已记住密码</button>" +
        "    </div>" +
        '    <div class="field-hint">说明：仅本地用于本次 Meta 密码重验，绝不写入诊断摘要、日志或批次记录。</div>' +
        "  </div>" +
        "</div>";

      var canSubmit = parsed.uniqueCount > 0 && !parsed.exceeded && String(pwd || "").trim().length > 0;
      footerHtml =
        '<div class="drawer-footer">' +
        '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
        '  <button type="button" class="btn btn-primary" id="submitPageAuthBtn" ' + (canSubmit ? "" : "disabled") + ">确定</button>" +
        "</div>";
    } else if (tab === "admins") {
      var focusedId = ui.drawer.focusPageId || (selectedPages[0] && selectedPages[0].id);
      var focusPage = selectedPages.find(function (p) {
        return p.id === focusedId;
      }) || selectedPages[0];

      var pageSelector =
        selectedPages.length > 1
          ? '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            selectedPages
              .map(function (p) {
                return (
                  '<button type="button" class="sim-pill ' + (p.id === focusPage.id ? "active" : "") + '" data-focus-page="' + esc(p.id) + '">' +
                  esc(p.name) +
                  "</button>"
                );
              })
              .join("") +
            "</div>"
          : "";

      var adminsHtml = focusPage.admins
        .map(function (a) {
          return (
            '<div class="list-card">' +
            '  <div class="avatar-circle">' + esc(a.name.slice(0, 1)) + "</div>" +
            '  <div class="list-card-main">' +
            '    <div class="list-card-title"><span>' + esc(a.name) + '</span><span class="badge badge-green">' + esc(a.role) + "</span></div>" +
            '    <div class="list-card-sub mono">UID: ' + esc(a.id) + " · 范围：" + esc(a.scope) + "</div>" +
            "  </div>" +
            "</div>"
          );
        })
        .join("");

      var pendingHtml =
        focusPage.pendingAuths.length === 0
          ? '<div style="font-size:12px;color:var(--text-secondary)">暂无待处理个人授权</div>'
          : focusPage.pendingAuths
              .map(function (r) {
                return (
                  '<div class="list-card">' +
                  '  <div class="list-card-main">' +
                  '    <div class="list-card-title"><span>' + esc(r.targetName) + '</span><span class="badge badge-amber">已邀请，待接受</span></div>' +
                  '    <div class="list-card-sub mono">目标: ' + esc(r.targetId) + " · 发出时间: " + esc(r.sentAt) + "</div>" +
                  "  </div>" +
                  '  <button type="button" class="btn btn-sm btn-danger" data-cancel-page-req="' + esc(r.id) + '" data-req-page-id="' + esc(focusPage.id) + '">取消授权</button>' +
                  "</div>"
                );
              })
              .join("");

      var partnerHtml =
        '<div class="list-card">' +
        '  <div class="list-card-main">' +
        '    <div class="list-card-title"><span>归属 BM</span><span class="badge badge-blue">' + esc(focusPage.ownerBmName) + "</span></div>" +
        '    <div class="list-card-sub mono">' + (focusPage.ownerBmId ? "BM ID: " + esc(focusPage.ownerBmId) : "当前为个人自有主页") + "</div>" +
        "  </div>" +
        "</div>" +
        focusPage.partnerBms
          .map(function (pb) {
            return (
              '<div class="list-card">' +
              '  <div class="list-card-main">' +
              '    <div class="list-card-title"><span>' + esc(pb.bmName) + '</span><span class="badge badge-gray">' + esc(pb.relation) + "</span></div>" +
              '    <div class="list-card-sub mono">合作 BM ID: ' + esc(pb.bmId) + "</div>" +
              "  </div>" +
              "</div>"
            );
          })
          .join("");

      bodyHtml =
        pageSelector +
        '<div class="summary-box-title" style="margin-bottom:0">已有管理员（个人）</div>' +
        '<div class="list-stack">' + adminsHtml + "</div>" +
        '<div class="summary-box-title" style="margin-bottom:0">待处理授权（已发未接受）</div>' +
        '<div class="list-stack">' + pendingHtml + "</div>" +
        '<div class="summary-box-title" style="margin-bottom:0">合作 BM / 归属 BM</div>' +
        '<div class="list-stack">' + partnerHtml + "</div>";
    } else {
      var allEvents = [];
      selectedPages.forEach(function (p) {
        p.history.forEach(function (h) {
          allEvents.push(h);
        });
      });
      bodyHtml =
        allEvents.length === 0
          ? '<div class="empty-state" style="padding:40px 20px"><div class="empty-title">暂无权限变更记录</div></div>'
          : '<div class="list-stack">' +
            allEvents
              .map(function (ev) {
                return (
                  '<div class="list-card">' +
                  '  <div class="list-card-main">' +
                  '    <div class="list-card-title"><span>' + esc(ev.action) + "</span>" + statusBadge(ev.status) + "</div>" +
                  '    <div class="list-card-sub mono">' + esc(ev.time) + " · 主页 " + esc(ev.pageId) + " · 对象 " + esc(ev.target) + "</div>" +
                  "  </div>" +
                  "</div>"
                );
              })
              .join("") +
            "</div>";
    }

    return (
      drawerHeaderHtml("主页授权管理") +
      '<div class="drawer-tabs">' +
      '  <button type="button" class="drawer-tab ' + (tab === "batch" ? "active" : "") + '" data-page-tab="batch">批量授权</button>' +
      '  <button type="button" class="drawer-tab ' + (tab === "admins" ? "active" : "") + '" data-page-tab="admins">管理员列表</button>' +
      '  <button type="button" class="drawer-tab ' + (tab === "history" ? "active" : "") + '" data-page-tab="history">权限变更记录</button>' +
      "</div>" +
      '<div class="drawer-body">' + bodyHtml + "</div>" +
      footerHtml
    );
  }

  // ---- Pixel Drawers ----

  function buildPixelShareDrawerHtml() {
    var st = store.getState();
    var selectedIds = st.views.pixel.selectedIds;
    var selectedPixels = st.pixels.filter(function (px) {
      return selectedIds.indexOf(px.id) !== -1;
    });
    var groupsMap = {};
    selectedPixels.forEach(function (px) {
      groupsMap[px.linkedBmId] = px.linkedBmName;
    });
    var groupCount = Object.keys(groupsMap).length;
    var targetBmId = ui.drawer.targetBmId || "";
    var precheckGroups = ui.drawer.precheckGroups || null;

    var splitNotice =
      groupCount > 1
        ? '<div class="notice-box notice-amber">所选像素跨 <strong>' + groupCount + "</strong> 个关联 BM（分享方 BM），将按来源 BM 自动拆分为 <strong>" + groupCount + "</strong> 个串行批次。</div>"
        : '<div class="notice-box notice-blue">所选像素均来自同一分享方 BM（' + esc(selectedPixels[0] ? selectedPixels[0].linkedBmName : "") + "），将合并为 1 个分享批次。</div>";

    var precheckHtml = "";
    var submittableCount = 0;
    if (precheckGroups) {
      precheckHtml = precheckGroups
        .map(function (g) {
          return (
            '<div class="summary-box">' +
            '  <div class="summary-box-title">分享方 BM：' + esc(g.sourceBmName) + ' <span class="mono">(' + esc(g.sourceBmId) + ")</span></div>" +
            '  <div style="display:flex;flex-direction:column;gap:6px">' +
            g.items
              .map(function (it) {
                if (it.submittable) submittableCount += 1;
                var label =
                  it.precheckStatus === "可提交"
                    ? "可提交"
                    : it.precheckStatus === "权限待核验"
                    ? "权限待核验·暂缓"
                    : it.precheckStatus + "·跳过";
                return (
                  '<div class="batch-item-row">' +
                  '  <div><div style="font-weight:500">' + esc(it.pixelName) + ' <span class="mono" style="color:var(--text-secondary)">' + esc(it.pixelId) + '</span></div><div style="font-size:11px;color:var(--text-secondary)">' + esc(it.reason) + "</div></div>" +
                  "  <div>" + statusBadge(it.precheckStatus).replace(esc(it.precheckStatus), esc(label)) + "</div>" +
                  "</div>"
                );
              })
              .join("") +
            "  </div>" +
            "</div>"
          );
        })
        .join("");
    }

    return (
      drawerHeaderHtml("BM 间分享") +
      '<div class="drawer-body">' +
      splitNotice +
      "  <div>" +
      '    <div class="field-label"><span>接收方 BM ID <span style="color:var(--red)">*</span></span><button type="button" class="btn btn-ghost btn-sm" data-fill-sample="pixel-share">填入示例</button></div>' +
      '    <div style="display:flex;gap:8px">' +
      '      <input type="text" class="input mono" id="pixelTargetBmInput" placeholder="例如：1000100010002" value="' + esc(targetBmId) + '">' +
      '      <button type="button" class="btn" id="runPixelPrecheckBtn" ' + (!/^\d{6,20}$/.test(targetBmId.trim()) ? "disabled" : "") + ">写前预检</button>" +
      "    </div>" +
      '    <div class="field-hint">支持任意数字 BM ID；示例可填 <span class="mono">1000100010002</span> 查看「已具备权限·跳过 / 待 B 接受·跳过 / 权限待核验·暂缓 / 可提交」预检差异。</div>' +
      "  </div>" +
      precheckHtml +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-primary" id="submitPixelShareBtn" ' + (!precheckGroups || submittableCount === 0 ? "disabled" : "") + ">确认入队（" + submittableCount + " 项可提交）</button>" +
      "</div>"
    );
  }

  function buildPixelPendingDrawerHtml() {
    var st = store.getState();
    var pendingList = st.pixels.filter(function (px) {
      return px.verifyStatus === "待 B 接受" || px.verifyStatus === "已接受，待验证" || px.verifyStatus === "权限待核验";
    });

    var listHtml =
      pendingList.length === 0
        ? '<div class="empty-state" style="padding:40px 20px"><div class="empty-title">暂无待接受或待验证像素</div></div>'
        : pendingList
            .map(function (px) {
              return (
                '<div class="batch-card">' +
                '  <div class="batch-head">' +
                '    <div><div class="batch-title">' + esc(px.name) + '</div><div class="asset-id mono">像素 ID: ' + esc(px.id) + " · 接收/关联 BM: " + esc(px.linkedBmName) + "</div></div>" +
                "    <div>" + statusBadge(px.verifyStatus) + "</div>" +
                "  </div>" +
                '  <div style="font-size:11.5px;color:var(--text-secondary)">最近核验：<span class="mono">' + esc(px.lastCheckedAt) + "</span> · 接收方接受整份共享协议后需回查权限明细</div>" +
                '  <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">' +
                '    <button type="button" class="btn btn-sm" data-open-meta-tos="' + esc(px.id) + '">前往 Meta 原生设置页确认条款</button>' +
                '    <button type="button" class="btn btn-sm btn-primary" data-refresh-pending-pixel="' + esc(px.id) + '">' + ICONS.refresh + "<span>刷新核验</span></button>" +
                "  </div>" +
                "</div>"
              );
            })
            .join("");

    return (
      drawerHeaderHtml("待接受核验") +
      '<div class="drawer-body">' +
      '  <div class="notice-box notice-blue">整份共享协议在接收方确认条款后，单个像素可能先处于「已接受，待验证」；再次「刷新核验」确认具备全部所需投放权限后转为「已具备权限」。</div>' +
      listHtml +
      "</div>"
    );
  }

  function buildPixelAssignDrawerHtml() {
    var st = store.getState();
    var selectedPixels = st.pixels.filter(function (px) {
      return st.views.pixel.selectedIds.indexOf(px.id) !== -1;
    });
    var readyPixels = selectedPixels.filter(function (px) {
      return px.verifyStatus === "已具备权限";
    });
    var skippedNotReady = selectedPixels.filter(function (px) {
      return px.verifyStatus !== "已具备权限";
    });

    var activePixelId = ui.drawer.pixelId || (readyPixels[0] && readyPixels[0].id) || "";
    var activePixel = readyPixels.find(function (px) {
      return px.id === activePixelId;
    }) || readyPixels[0];

    var bm = activePixel
      ? st.bms.find(function (b) {
          return b.id === activePixel.linkedBmId;
        })
      : null;
    var adAccounts = bm ? bm.adAccounts : [];
    var chosenAdIds = ui.drawer.adAccountIds || [];

    var readyNotice =
      skippedNotReady.length > 0
        ? '<div class="notice-box notice-amber">以下所选像素尚未「已具备权限」，不可执行广告账户分配：' +
          skippedNotReady
            .map(function (p) {
              return esc(p.name) + "（" + esc(p.verifyStatus) + "）";
            })
            .join("、") +
          "</div>"
        : "";

    var contentHtml = "";
    if (!activePixel) {
      contentHtml = '<div class="empty-state" style="padding:36px 20px"><div class="empty-title">所选像素均未具备完整投放权限</div><div class="empty-desc">请先完成接收方接受或「待接受核验」后再分配给广告账户。</div></div>';
    } else {
      var pixelPicker =
        '<div><div class="field-label"><span>选择已具备权限的像素</span></div><div class="chip-list">' +
        readyPixels
          .map(function (px) {
            return (
              '<button type="button" class="sim-pill ' + (px.id === activePixel.id ? "active" : "") + '" data-assign-pixel="' + esc(px.id) + '">' +
              esc(px.name) +
              " (" +
              esc(px.linkedBmName) +
              ")</button>"
            );
          })
          .join("") +
        "</div></div>";

      var adList =
        '<div><div class="field-label"><span>选择 ' + esc(activePixel.linkedBmName) + ' 下的目标广告账户</span></div><div class="list-stack">' +
        adAccounts
          .map(function (acc) {
            var alreadyLinked = Boolean(st.pixelAdAssoc[activePixel.id + "::" + acc.id]);
            var checked = chosenAdIds.indexOf(acc.id) !== -1;
            return (
              '<label class="list-card ' + (alreadyLinked ? "disabled-item" : "") + '">' +
              '  <input type="checkbox" class="checkbox assign-ad-cb" data-ad-id="' + esc(acc.id) + '" ' + (checked ? "checked" : "") + " " + (alreadyLinked ? "disabled" : "") + ">" +
              '  <div class="list-card-main">' +
              '    <div class="list-card-title"><span>' + esc(acc.name) + "</span>" + statusBadge(acc.status) + (alreadyLinked ? '<span class="badge badge-green">已关联·跳过</span>' : "") + "</div>" +
              '    <div class="list-card-sub mono">广告账户 ID: ' + esc(acc.id) + "</div>" +
              "  </div>" +
              "</label>"
            );
          })
          .join("") +
        "</div></div>";

      contentHtml = pixelPicker + adList;
    }

    return (
      drawerHeaderHtml("分配像素到广告账户") +
      '<div class="drawer-body">' + readyNotice + contentHtml + "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">取消</button>' +
      '  <button type="button" class="btn btn-primary" id="submitPixelAssignBtn" ' + (!activePixel || chosenAdIds.length === 0 ? "disabled" : "") + ">确认入队（" + chosenAdIds.length + " 个账户）</button>" +
      "</div>"
    );
  }

  function buildPixelQueryDrawerHtml() {
    var st = store.getState();
    var results = store.queryPixelSharing(st.views.pixel.selectedIds, ui.drawer.targetBmId || "");
    return (
      drawerHeaderHtml("分享查询（只读核验）") +
      '<div class="drawer-body">' +
      "  <div>" +
      '    <div class="field-label"><span>可选目标 BM ID</span></div>' +
      '    <div style="display:flex;gap:8px">' +
      '      <input type="text" class="input mono" id="pixelQueryBmInput" placeholder="留空查询当前关联状态，或输入目标 BM ID" value="' + esc(ui.drawer.targetBmId || "") + '">' +
      '      <button type="button" class="btn" id="runPixelQueryBtn">查询</button>' +
      "    </div>" +
      "  </div>" +
      '  <div class="list-stack">' +
      results
        .map(function (r) {
          return (
            '<div class="batch-card">' +
            '  <div class="batch-head">' +
            '    <div><div class="batch-title">' + esc(r.pixelName) + '</div><div class="asset-id mono">像素: ' + esc(r.pixelId) + " · 目标 BM: " + esc(r.targetBmId) + "</div></div>" +
            "    <div>" + statusBadge(r.status) + "</div>" +
            "  </div>" +
            '  <div style="font-size:12px;color:var(--text-secondary)">' + esc(r.note) + ' · 最近核验：<span class="mono">' + esc(r.lastCheckedAt) + "</span></div>" +
            "</div>"
          );
        })
        .join("") +
      "  </div>" +
      "</div>" +
      '<div class="drawer-footer">' +
      '  <button type="button" class="btn" id="cancelDrawerBtn">关闭</button>' +
      "</div>"
    );
  }

  // ==================== Modal Rendering ====================

  function openModal(modalState) {
    ui.modal = modalState;
    renderModal();
  }

  function closeModal() {
    ui.modal = null;
    renderModal();
  }

  function renderModal() {
    var backdrop = document.getElementById("modalBackdrop");
    var card = document.getElementById("modalCard");
    if (!ui.modal) {
      backdrop.classList.add("hidden");
      card.innerHTML = "";
      return;
    }
    backdrop.classList.remove("hidden");

    if (ui.modal.type === "diagnostics") {
      card.innerHTML =
        '<div class="modal-header">' +
        '  <h3 class="drawer-title">脱敏诊断摘要已生成</h3>' +
        '  <button type="button" class="btn btn-ghost btn-sm" id="closeModalBtn">' + ICONS.close + "</button>" +
        "</div>" +
        '<div class="modal-body">' +
        "  <div>仅包含数值、布尔状态与脱敏统计，绝不含 Cookie / Token / 密码：</div>" +
        '  <pre class="code-preview">' + esc(ui.modal.jsonText) + "</pre>" +
        "</div>" +
        '<div class="modal-footer">' +
        '  <button type="button" class="btn btn-primary" id="closeModalOkBtn">知道了</button>' +
        "</div>";
    } else if (ui.modal.type === "confirm-remove") {
      card.innerHTML =
        '<div class="modal-header">' +
        '  <h3 class="drawer-title">二次确认：删除授权</h3>' +
        '  <button type="button" class="btn btn-ghost btn-sm" id="closeModalBtn">' + ICONS.close + "</button>" +
        "</div>" +
        '<div class="modal-body">' +
        '  <div class="notice-box notice-red" style="margin-bottom:10px">即将从 BM <strong>' + esc(ui.modal.bmName) + " (" + esc(ui.modal.bmId) + ")</strong> 移除 <strong>" + ui.modal.count + "</strong> 个" + esc(ui.modal.kindLabel) + "授权。</div>" +
        "  <div>移除后对应主体将失去该 BM 下的访问或投放权限，此操作将按串行队列逐项执行。确认继续吗？</div>" +
        "</div>" +
        '<div class="modal-footer">' +
        '  <button type="button" class="btn" id="closeModalBtn">取消</button>' +
        '  <button type="button" class="btn btn-danger" id="confirmRemoveExecuteBtn">确认移除</button>' +
        "</div>";
    } else if (ui.modal.type === "native-guide") {
      card.innerHTML =
        '<div class="modal-header">' +
        '  <h3 class="drawer-title">' + esc(ui.modal.title) + "</h3>" +
        '  <button type="button" class="btn btn-ghost btn-sm" id="closeModalBtn">' + ICONS.close + "</button>" +
        "</div>" +
        '<div class="modal-body">' +
        '  <div class="notice-box notice-blue">' + esc(ui.modal.message) + "</div>" +
        (ui.modal.url
          ? '<div style="margin-top:10px;font-size:12px;color:var(--text-secondary)">目标原生入口：<span class="mono">' + esc(ui.modal.url) + "</span>（原型离线模式仅做引导演示，不外发网络请求）</div>"
          : "") +
        "</div>" +
        '<div class="modal-footer">' +
        '  <button type="button" class="btn btn-primary" id="closeModalOkBtn">完成引导并返回</button>' +
        "</div>";
    }
  }

  // ==================== Actions & Event Delegation ====================

  function renderAll() {
    renderSidebar();
    renderMain();
    renderOpsEarTab();
    renderDrawer();
    renderModal();
  }

  store.subscribe(function (_state, eventType) {
    if (eventType === "batch-tick" || eventType === "batch-complete" || eventType === "batch-paused" || eventType === "batch-added" || eventType === "batch-resumed" || eventType === "batch-abandoned") {
      renderOpsEarTab();
      renderSidebar();
      if (store.getState().activePage === "dashboard") {
        renderMain();
      }
      if (ui.drawer && ui.drawer.type === "ops") {
        renderDrawer();
      }
      if (eventType === "batch-complete" && store.getState().activePage !== "dashboard") {
        // Refresh table silently only if no active form drawer is open, so inputs are never interrupted
        if (!ui.drawer) {
          renderMain();
        }
      }
      return;
    }

    if (eventType === "asset-search") {
      var st = store.getState();
      var tbody = document.getElementById("assetTableBody");
      var rows = [];
      if (tbody) {
        if (st.activePage === "bm") {
          rows = store.getFilteredBms();
          tbody.innerHTML = renderBmTableRows(rows, st.views.bm.selectedIds);
        } else if (st.activePage === "page") {
          rows = store.getFilteredPages();
          tbody.innerHTML = renderPageTableRows(rows, st.views.page.selectedIds);
        } else if (st.activePage === "pixel") {
          rows = store.getFilteredPixels();
          tbody.innerHTML = renderPixelTableRows(rows, st.views.pixel.selectedIds);
        }
      }
      var fs = document.getElementById("panelFooterSummary");
      if (fs && st.views[st.activePage]) fs.innerHTML = "总计: <span class=\"mono\">" + rows.length + "</span> 项 · 已选 <span class=\"mono\">" + st.views[st.activePage].selectedIds.length + "</span> 项";
      var selectAllEl = document.getElementById("selectAllCheckbox");
      if (selectAllEl && st.views[st.activePage]) {
        var selIds = st.views[st.activePage].selectedIds;
        selectAllEl.checked =
          rows.length > 0 &&
          rows.every(function (r) {
            return selIds.indexOf(r.id) !== -1;
          });
      }
      return;
    }

    renderAll();
  });

  document.addEventListener("click", function (e) {
    var target = e.target;
    var btn = target.closest("button");

    // Sidebar navigation
    var navBtn = target.closest("[data-nav]");
    if (navBtn) {
      ui.popoverOpen = false;
      closeDrawer();
      store.setActivePage(navBtn.getAttribute("data-nav"));
      return;
    }

    if (target.closest("#sidebarIdentityBtn")) {
      ui.popoverOpen = false;
      closeDrawer();
      store.setActivePage("dashboard");
      return;
    }

    // Ops Ear Tab
    if (target.closest("#opsEarTab") || target.closest("#dashOpenOpsBtn")) {
      openDrawer({ type: "ops" });
      return;
    }

    // Dashboard controls
    if (target.closest("#reverifyBtn")) {
      store.reverifyAccount();
      showToast("当前 FB 账号已重新核验：身份已核实", "green");
      return;
    }
    if (target.closest("#toggleAccountExpireBtn")) {
      var cur = store.getState().account.status;
      store.setAccountStatus(cur === "expired" ? "verified" : "expired");
      showToast(cur === "expired" ? "已恢复为身份已核实" : "已模拟切换为登录失效", cur === "expired" ? "green" : "red");
      return;
    }
    var modeBtn = target.closest("[data-mode]");
    if (modeBtn) {
      store.setMode(modeBtn.getAttribute("data-mode"));
      showToast("已切换数据来源为 " + (modeBtn.getAttribute("data-mode") === "real" ? "真实模式（Browser Session）" : "测试模式（Fixture）"), "blue");
      return;
    }
    if (target.closest("#copyDiagnosticsBtn")) {
      var diag = store.buildSanitizedDiagnostics();
      var jsonText = JSON.stringify(diag, null, 2);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(jsonText).catch(function () {});
      }
      showToast("已复制脱敏诊断摘要", "green");
      openModal({ type: "diagnostics", jsonText: jsonText });
      return;
    }
    var simBtn = target.closest("[data-sim]");
    if (simBtn) {
      store.setSimulator(simBtn.getAttribute("data-sim"));
      showToast("模拟器场景已切换：" + simBtn.textContent, "blue");
      return;
    }
    if (target.closest("#resetProtoBtn")) {
      ui.popoverOpen = false;
      closeDrawer();
      closeModal();
      store.resetAll();
      showToast("原型状态已重置为初始留白状态", "blue");
      return;
    }

    // Update Popover
    if (target.closest("#openUpdatePopoverBtn") || target.closest("#emptyTriggerUpdateBtn")) {
      var viewKey = store.getState().activePage;
      var curView = store.getState().views[viewKey];
      ui.popoverOpen = !ui.popoverOpen || Boolean(target.closest("#emptyTriggerUpdateBtn"));
      ui.popoverMode = (curView && curView.filterMode) || "all";
      ui.popoverInput = (curView && curView.filterInput) || "";
      renderMain();
      return;
    }
    if (target.closest("#popoverCancelBtn")) {
      ui.popoverOpen = false;
      renderMain();
      return;
    }
    if (target.closest("#popoverConfirmBtn")) {
      var active = store.getState().activePage;
      ui.popoverOpen = false;
      store.refreshAssetView(active, ui.popoverMode, ui.popoverInput);
      showToast("已拉取最新资产清单", "green");
      return;
    }

    // Clear selected chip
    var clearBtn = target.closest("[data-clear-sel]");
    if (clearBtn) {
      store.clearSelection(clearBtn.getAttribute("data-clear-sel"));
      return;
    }

    // Toolbar Actions
    var actionBtn = target.closest("[data-action]");
    if (actionBtn && !actionBtn.disabled) {
      var act = actionBtn.getAttribute("data-action");
      if (act === "bm-connect") openDrawer({ type: "bm-connect", linksText: "" });
      else if (act === "bm-invite") openDrawer({ type: "bm-invite", perm: "basic", emailsText: "" });
      else if (act === "bm-add-asset") openDrawer({ type: "bm-add-asset", assetMode: "claim", pagesText: "", riskExpanded: false });
      else if (act === "bm-remove-auth") openDrawer({ type: "bm-remove-auth", tab: "members", search: "", selectedItemIds: [] });
      else if (act === "page-auth") openDrawer({ type: "page-auth", tab: "batch", targetsText: "", showPassword: false });
      else if (act === "pixel-share") openDrawer({ type: "pixel-share", targetBmId: "", precheckGroups: null });
      else if (act === "pixel-pending") openDrawer({ type: "pixel-pending" });
      else if (act === "pixel-assign") openDrawer({ type: "pixel-assign", adAccountIds: [] });
      else if (act === "pixel-query") openDrawer({ type: "pixel-query", targetBmId: "" });
      return;
    }

    // Fill sample data in drawers
    var fillBtn = target.closest("[data-fill-sample]");
    if (fillBtn && ui.drawer) {
      var kind = fillBtn.getAttribute("data-fill-sample");
      if (kind === "bm-connect") {
        ui.drawer.linksText =
          "https://business.facebook.com/invitation/demo_inv_001\n" +
          "https://business.facebook.com/invitation/demo_inv_002\n" +
          "https://business.facebook.com/invitation/demo_inv_001";
      } else if (kind === "bm-invite") {
        ui.drawer.emailsText =
          "alice-demo@example.com\n" +
          "new-ops-01@example.com\n" +
          "new-ops-02@example.com";
      } else if (kind === "bm-add-asset") {
        ui.drawer.pagesText =
          "200010008801\n" +
          "https://www.facebook.com/profile.php?id=200010008802";
      } else if (kind === "page-auth") {
        ui.drawer.targetsText =
          "61550000990033\n" +
          "https://www.facebook.com/profile.php?id=61550000990044\n" +
          "https://www.facebook.com/demo.admin.03";
      } else if (kind === "pixel-share") {
        ui.drawer.targetBmId = "1000100010002";
        ui.drawer.precheckGroups = null;
      }
      renderDrawer();
      return;
    }

    // Close Drawer / Modal
    if (target.closest("#closeDrawerBtn") || target.closest("#cancelDrawerBtn") || target.id === "drawerBackdrop") {
      closeDrawer();
      return;
    }
    if (target.closest("#closeModalBtn") || target.closest("#closeModalOkBtn") || target.id === "modalBackdrop") {
      closeModal();
      return;
    }

    // Drawer: BM Connect Submit
    if (target.closest("#submitBmConnectBtn")) {
      var parsedLinks = StateMod.parseInvitationLinks(ui.drawer.linksText || "");
      store.enqueueBatch({
        title: "接入 BM（邀请链接）",
        opType: "bm_connect",
        bmId: "ACCOUNT",
        bmName: "账号级",
        items: parsedLinks.valid.map(function (l) {
          return { label: "邀请码 " + l.token, meta: { link: l.normalized } };
        })
      });
      openDrawer({ type: "ops" });
      showToast("已加入串行队列，可在操作记录查看进度", "blue");
      return;
    }

    // Drawer: BM Invite
    var permCard = target.closest("[data-bm-perm]");
    if (permCard) {
      ui.drawer.perm = permCard.getAttribute("data-bm-perm");
      renderDrawer();
      return;
    }
    if (target.closest("#submitBmInviteBtn")) {
      var stInv = store.getState();
      var parsedEmails = StateMod.parseEmails(ui.drawer.emailsText || "");
      var perm = ui.drawer.perm || "basic";
      var bms = stInv.bms.filter(function (b) {
        return stInv.views.bm.selectedIds.indexOf(b.id) !== -1;
      });
      bms.forEach(function (bm) {
        var items = parsedEmails.valid.map(function (email) {
          var existing = bm.members.find(function (m) {
            return m.email.toLowerCase() === email.toLowerCase();
          });
          return {
            label: email + " (" + (perm === "full" ? "完全访问权限" : "基本权限") + ")",
            preSkipped: Boolean(existing),
            skipReason: existing ? "写前防重跳过（" + existing.activeStatus + "）" : "",
            meta: { bmId: bm.id, bmName: bm.name, email: email, perm: perm }
          };
        });
        store.enqueueBatch({
          title: "BM 增加授权 · " + bm.name,
          opType: "bm_invite_member",
          bmId: bm.id,
          bmName: bm.name,
          items: items
        });
      });
      openDrawer({ type: "ops" });
      showToast("已创建 " + bms.length + " 个 BM 授权批次", "blue");
      return;
    }

    // Drawer: BM Add Asset (Pages only)
    var assetModeCard = target.closest("[data-bm-asset-mode]");
    if (assetModeCard) {
      ui.drawer.assetMode = assetModeCard.getAttribute("data-bm-asset-mode");
      renderDrawer();
      return;
    }
    if (target.closest("#toggleAssetRiskBtn")) {
      ui.drawer.riskExpanded = !ui.drawer.riskExpanded;
      renderDrawer();
      return;
    }
    if (target.closest("#submitBmAddAssetBtn")) {
      var stAst = store.getState();
      var parsedPages = StateMod.parsePageInputs(ui.drawer.pagesText || "");
      var assetMode = ui.drawer.assetMode || "claim";
      var selBms = stAst.bms.filter(function (b) {
        return stAst.views.bm.selectedIds.indexOf(b.id) !== -1;
      });
      selBms.forEach(function (bm) {
        store.enqueueBatch({
          title: "BM 增加主页（" + (assetMode === "claim" ? "获取归属权" : "申请访问权限") + "）· " + bm.name,
          opType: "bm_add_page",
          bmId: bm.id,
          bmName: bm.name,
          items: parsedPages.valid.map(function (pg) {
            return {
              label: "主页 " + pg.pageId,
              meta: { bmId: bm.id, bmName: bm.name, pageId: pg.pageId, assetMode: assetMode }
            };
          })
        });
      });
      openDrawer({ type: "ops" });
      showToast("已提交添加主页批次", "blue");
      return;
    }

    // Drawer: BM Remove Auth
    var remTab = target.closest("[data-remove-tab]");
    if (remTab) {
      ui.drawer.tab = remTab.getAttribute("data-remove-tab");
      ui.drawer.selectedItemIds = [];
      ui.drawer.search = "";
      renderDrawer();
      return;
    }
    if (target.closest("#submitBmRemoveAuthBtn")) {
      var stRem = store.getState();
      var bmRem = stRem.bms.find(function (b) {
        return b.id === stRem.views.bm.selectedIds[0];
      });
      if (!bmRem) return;
      openModal({
        type: "confirm-remove",
        bmId: bmRem.id,
        bmName: bmRem.name,
        tab: ui.drawer.tab || "members",
        count: (ui.drawer.selectedItemIds || []).length,
        kindLabel: (ui.drawer.tab || "members") === "members" ? "管理员" : "广告账户",
        itemIds: (ui.drawer.selectedItemIds || []).slice()
      });
      return;
    }
    if (target.closest("#confirmRemoveExecuteBtn")) {
      var mState = ui.modal;
      var stEx = store.getState();
      var bmEx = stEx.bms.find(function (b) {
        return b.id === mState.bmId;
      });
      if (bmEx) {
        if (mState.tab === "members") {
          store.enqueueBatch({
            title: "删除 BM 管理员 · " + bmEx.name,
            opType: "bm_remove_member",
            bmId: bmEx.id,
            bmName: bmEx.name,
            items: mState.itemIds.map(function (mid) {
              var mem = bmEx.members.find(function (x) {
                return x.id === mid;
              });
              return {
                label: (mem ? mem.name : mid) + " (" + mid + ")",
                meta: { bmId: bmEx.id, memberId: mid }
              };
            })
          });
        } else {
          store.enqueueBatch({
            title: "移除 BM 广告账户授权 · " + bmEx.name,
            opType: "bm_remove_ad_account",
            bmId: bmEx.id,
            bmName: bmEx.name,
            items: mState.itemIds.map(function (aid) {
              var acc = bmEx.adAccounts.find(function (x) {
                return x.id === aid;
              });
              return {
                label: (acc ? acc.name : aid) + " (" + aid + ")",
                meta: { bmId: bmEx.id, adAccountId: aid }
              };
            })
          });
        }
      }
      closeModal();
      openDrawer({ type: "ops" });
      showToast("删除授权批次已入队", "blue");
      return;
    }

    // Drawer: Page Auth Tabs & Actions
    var pageTab = target.closest("[data-page-tab]");
    if (pageTab) {
      ui.drawer.tab = pageTab.getAttribute("data-page-tab");
      renderDrawer();
      return;
    }
    var focusPageBtn = target.closest("[data-focus-page]");
    if (focusPageBtn) {
      ui.drawer.focusPageId = focusPageBtn.getAttribute("data-focus-page");
      renderDrawer();
      return;
    }
    if (target.closest("#togglePwdVisBtn")) {
      ui.drawer.showPassword = !ui.drawer.showPassword;
      renderDrawer();
      return;
    }
    if (target.closest("#clearPwdBtn")) {
      store.clearRememberedPassword();
      ui.drawer.password = "";
      ui.drawer.rememberPassword = false;
      renderDrawer();
      showToast("已清除本地记住密码", "green");
      return;
    }
    if (target.closest("#submitPageAuthBtn")) {
      var stPg = store.getState();
      var parsedTargets = StateMod.parseAdminTargets(ui.drawer.targetsText || "");
      var pwdVal = ui.drawer.password != null ? ui.drawer.password : stPg.rememberedPassword;
      var rememberChecked = ui.drawer.rememberPassword != null ? ui.drawer.rememberPassword : Boolean(stPg.rememberedPassword);
      if (rememberChecked) store.setRememberedPassword(pwdVal);
      else store.clearRememberedPassword();

      var selPages = stPg.pages.filter(function (p) {
        return stPg.views.page.selectedIds.indexOf(p.id) !== -1;
      });
      var batchItems = [];
      selPages.forEach(function (pg) {
        parsedTargets.valid.forEach(function (t) {
          batchItems.push({
            label: pg.name + " → " + t.display + "（全部管理权限）",
            meta: { pageId: pg.id, targetUid: t.uid, targetDisplay: t.display }
          });
        });
      });
      store.enqueueBatch({
        title: "公共主页批量授权（" + selPages.length + " 个主页）",
        opType: "page_auth",
        bmId: selPages[0] && selPages[0].ownerBmId ? selPages[0].ownerBmId : "PERSONAL",
        bmName: selPages[0] ? selPages[0].ownerBmName : "个人自有",
        items: batchItems
      });
      openDrawer({ type: "ops" });
      showToast("主页授权批次已入队", "blue");
      return;
    }
    var cancelReqBtn = target.closest("[data-cancel-page-req]");
    if (cancelReqBtn) {
      var reqId = cancelReqBtn.getAttribute("data-cancel-page-req");
      var reqPageId = cancelReqBtn.getAttribute("data-req-page-id");
      store.cancelPagePendingAuth(reqPageId, reqId);
      renderDrawer();
      showToast("已撤销该待处理授权（演示）", "amber");
      return;
    }

    // Drawer: Pixel Share
    if (target.closest("#runPixelPrecheckBtn")) {
      var targetBm = (ui.drawer.targetBmId || "").trim();
      ui.drawer.precheckGroups = store.computePixelSharePrecheck(store.getState().views.pixel.selectedIds, targetBm);
      renderDrawer();
      return;
    }
    if (target.closest("#submitPixelShareBtn")) {
      var groups = ui.drawer.precheckGroups || [];
      var targetBmId = (ui.drawer.targetBmId || "").trim();
      var createdCount = 0;
      groups.forEach(function (g) {
        var hasSubmittable = g.items.some(function (it) {
          return it.submittable;
        });
        store.enqueueBatch({
          title: "像素 BM 间分享：" + g.sourceBmName + " → " + targetBmId,
          opType: "pixel_share",
          bmId: g.sourceBmId,
          bmName: g.sourceBmName,
          items: g.items.map(function (it) {
            return {
              label: it.pixelName + " (" + it.pixelId + ")",
              preSkipped: !it.submittable,
              skipReason: it.submittable ? "" : it.precheckStatus + "（" + it.reason + "）",
              meta: { pixelId: it.pixelId, sourceBmId: g.sourceBmId, targetBmId: targetBmId }
            };
          })
        });
        if (hasSubmittable) createdCount += 1;
      });
      openDrawer({ type: "ops" });
      showToast("已按来源 BM 拆分为 " + groups.length + " 个批次（含 " + createdCount + " 个可执行批次）", "blue");
      return;
    }

    // Drawer: Pixel Pending Verification
    var metaTosBtn = target.closest("[data-open-meta-tos]");
    if (metaTosBtn) {
      openModal({
        type: "native-guide",
        title: "前往 Meta 原生设置页确认共享协议条款",
        message: "请在接收方 BM（BM B）的 Meta Business Suite 设置页核对整份共享协议并点击接受条款；完成后回到工作台点击「刷新核验」。",
        url: "https://business.facebook.com/settings/pixels/" + metaTosBtn.getAttribute("data-open-meta-tos")
      });
      return;
    }
    var refreshPendingBtn = target.closest("[data-refresh-pending-pixel]");
    if (refreshPendingBtn) {
      var px = store.refreshPendingPixel(refreshPendingBtn.getAttribute("data-refresh-pending-pixel"));
      renderDrawer();
      if (px) showToast(px.name + " 状态更新为：" + px.verifyStatus, "green");
      return;
    }

    // Drawer: Pixel Assign
    var assignPxBtn = target.closest("[data-assign-pixel]");
    if (assignPxBtn) {
      ui.drawer.pixelId = assignPxBtn.getAttribute("data-assign-pixel");
      ui.drawer.adAccountIds = [];
      renderDrawer();
      return;
    }
    if (target.closest("#submitPixelAssignBtn")) {
      var stAsg = store.getState();
      var readyPixels = stAsg.pixels.filter(function (p) {
        return stAsg.views.pixel.selectedIds.indexOf(p.id) !== -1 && p.verifyStatus === "已具备权限";
      });
      var pxObj = readyPixels.find(function (p) {
        return p.id === ui.drawer.pixelId;
      }) || readyPixels[0];
      if (!pxObj) return;
      var bmObj = stAsg.bms.find(function (b) {
        return b.id === pxObj.linkedBmId;
      });
      var adIds = ui.drawer.adAccountIds || [];
      store.enqueueBatch({
        title: "分配像素 · " + pxObj.name,
        opType: "pixel_assign",
        bmId: pxObj.linkedBmId,
        bmName: pxObj.linkedBmName,
        items: adIds.map(function (aid) {
          var acc = bmObj && bmObj.adAccounts.find(function (a) {
            return a.id === aid;
          });
          return {
            label: pxObj.name + " → " + (acc ? acc.name : aid) + " (" + aid + ")",
            meta: { pixelId: pxObj.id, adAccountId: aid }
          };
        })
      });
      openDrawer({ type: "ops" });
      showToast("分配像素批次已入队", "blue");
      return;
    }

    // Drawer: Pixel Query
    if (target.closest("#runPixelQueryBtn")) {
      renderDrawer();
      showToast("已完成分享只读核验查询", "blue");
      return;
    }

    // Ops Drawer Batch Actions
    var resumeBtn = target.closest("[data-resume-batch]");
    if (resumeBtn) {
      var res = store.resumeBatch(resumeBtn.getAttribute("data-resume-batch"));
      showToast(res.message, res.ok ? "green" : "red");
      return;
    }
    var abandonBtn = target.closest("[data-abandon-batch]");
    if (abandonBtn) {
      store.abandonBatch(abandonBtn.getAttribute("data-abandon-batch"));
      showToast("已放弃未执行项；已发项保留原有记录与核验状态", "amber");
      return;
    }
    var guideBtn = target.closest("[data-batch-guide]");
    if (guideBtn) {
      var bId = guideBtn.getAttribute("data-batch-guide");
      var bObj = store.getState().batches.find(function (b) {
        return b.id === bId;
      });
      if (bObj && bObj.nativeGuide) {
        if (bObj.nativeGuide.action === "goto-dashboard") {
          closeDrawer();
          store.setActivePage("dashboard");
        } else {
          openModal({
            type: "native-guide",
            title: bObj.nativeGuide.label,
            message: "完成 Meta 官方页面的人机/二次验证后，请关闭引导并返回「操作记录」点击「恢复批次」。",
            url: bObj.nativeGuide.url || ""
          });
        }
      }
      return;
    }

    void btn;
  });

  document.addEventListener("change", function (e) {
    var target = e.target;

    // Popover filter mode radio
    if (target.name === "popoverFilterMode") {
      ui.popoverMode = target.value;
      renderMain();
      return;
    }

    // Main table select all
    if (target.id === "selectAllCheckbox") {
      var st = store.getState();
      var rows = [];
      if (st.activePage === "bm") rows = store.getFilteredBms();
      else if (st.activePage === "page") rows = store.getFilteredPages();
      else if (st.activePage === "pixel") rows = store.getFilteredPixels();
      store.setAllVisibleSelection(
        st.activePage,
        rows.map(function (r) {
          return r.id;
        }),
        target.checked
      );
      return;
    }

    // Main table row checkbox
    if (target.classList.contains("row-checkbox")) {
      store.toggleSelection(store.getState().activePage, target.getAttribute("data-id"), target.checked);
      return;
    }

    // Remove auth select all / item
    if (target.id === "removeAuthSelectAll") {
      var stR = store.getState();
      var bmR = stR.bms.find(function (b) {
        return b.id === stR.views.bm.selectedIds[0];
      });
      if (!bmR) return;
      var qR = (ui.drawer.search || "").trim().toLowerCase();
      var ids = [];
      if ((ui.drawer.tab || "members") === "members") {
        ids = bmR.members
          .filter(function (m) {
            return !m.isCurrentAccount && (!qR || m.name.toLowerCase().indexOf(qR) !== -1 || m.id.indexOf(qR) !== -1);
          })
          .map(function (m) {
            return m.id;
          });
      } else {
        ids = bmR.adAccounts
          .filter(function (a) {
            return !qR || a.name.toLowerCase().indexOf(qR) !== -1 || a.id.indexOf(qR) !== -1;
          })
          .map(function (a) {
            return a.id;
          });
      }
      ui.drawer.selectedItemIds = target.checked ? ids : [];
      renderDrawer();
      return;
    }
    if (target.classList.contains("remove-auth-item-cb")) {
      var itemId = target.getAttribute("data-item-id");
      var list = ui.drawer.selectedItemIds || [];
      if (target.checked && list.indexOf(itemId) === -1) list.push(itemId);
      else if (!target.checked) {
        list = list.filter(function (x) {
          return x !== itemId;
        });
      }
      ui.drawer.selectedItemIds = list;
      renderDrawer();
      return;
    }

    // Page remember password checkbox
    if (target.id === "rememberPwdCb") {
      ui.drawer.rememberPassword = target.checked;
      return;
    }

    // Pixel assign ad account checkbox
    if (target.classList.contains("assign-ad-cb")) {
      var adId = target.getAttribute("data-ad-id");
      var curAds = ui.drawer.adAccountIds || [];
      if (target.checked && curAds.indexOf(adId) === -1) curAds.push(adId);
      else if (!target.checked) {
        curAds = curAds.filter(function (x) {
          return x !== adId;
        });
      }
      ui.drawer.adAccountIds = curAds;
      renderDrawer();
    }
  });

  document.addEventListener("input", function (e) {
    var target = e.target;

    if (target.id === "popoverFilterInput") {
      ui.popoverInput = target.value;
      return;
    }

    if (target.id === "assetSearchInput") {
      store.setViewSearch(target.getAttribute("data-search"), target.value);
      return;
    }

    if (target.id === "bmConnectLinksInput") {
      ui.drawer.linksText = target.value;
      var pL = StateMod.parseInvitationLinks(target.value);
      var cntEl = document.getElementById("bmConnectCounter");
      if (cntEl) cntEl.textContent = pL.uniqueCount + "/100";
      var statEl = document.getElementById("bmConnectStats");
      if (statEl) {
        statEl.className = pL.tooMany ? "field-error" : "field-hint";
        statEl.textContent =
          "有效且已去重 " +
          pL.uniqueCount +
          " 条" +
          (pL.duplicates ? "（自动合并重复 " + pL.duplicates + " 条）" : "") +
          (pL.invalid.length ? " · 格式无效 " + pL.invalid.length + " 条" : "") +
          (pL.tooMany ? "（超出 100 条上限）" : "");
      }
      var subBtn = document.getElementById("submitBmConnectBtn");
      if (subBtn) subBtn.disabled = pL.uniqueCount === 0 || pL.tooMany;
      return;
    }

    if (target.id === "bmInviteEmailsInput") {
      ui.drawer.emailsText = target.value;
      var pE = StateMod.parseEmails(target.value);
      var invStat = document.getElementById("bmInviteStats");
      var invBadge = document.getElementById("bmInviteCountBadge");
      if (invBadge) invBadge.textContent = pE.uniqueCount + " 个";
      if (invStat) {
        invStat.textContent =
          "有效邮箱 " +
          pE.uniqueCount +
          " 个" +
          (pE.duplicates ? "（去重 " + pE.duplicates + " 个）" : "") +
          (pE.invalid.length ? " · 无效 " + pE.invalid.length + " 行" : "");
      }
      var invBtn = document.getElementById("submitBmInviteBtn");
      if (invBtn) invBtn.disabled = pE.uniqueCount === 0;
      return;
    }

    if (target.id === "bmAddPagesInput") {
      ui.drawer.pagesText = target.value;
      var pP = StateMod.parsePageInputs(target.value);
      var pgStat = document.getElementById("bmAddPageStats");
      var pgBadge = document.getElementById("bmAddPageCountBadge");
      if (pgBadge) pgBadge.textContent = pP.uniqueCount + " 个";
      if (pgStat) {
        pgStat.textContent =
          "有效主页 " +
          pP.uniqueCount +
          " 个" +
          (pP.duplicates ? "（去重 " + pP.duplicates + " 个）" : "") +
          (pP.invalid.length ? " · 无法解析 " + pP.invalid.length + " 行" : "");
      }
      var pgBtn = document.getElementById("submitBmAddAssetBtn");
      if (pgBtn) pgBtn.disabled = pP.uniqueCount === 0;
      return;
    }

    if (target.id === "removeAuthSearchInput") {
      ui.drawer.search = target.value;
      // Preserve cursor by re-rendering only when needed or restoring focus
      var pos = target.selectionStart;
      renderDrawer();
      var el = document.getElementById("removeAuthSearchInput");
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
      return;
    }

    if (target.id === "pageTargetsInput" || target.id === "pagePwdInput") {
      if (target.id === "pageTargetsInput") ui.drawer.targetsText = target.value;
      else ui.drawer.password = target.value;
      var pT = StateMod.parseAdminTargets(ui.drawer.targetsText || "");
      var curPwd = ui.drawer.password != null ? ui.drawer.password : store.getState().rememberedPassword;
      var ctr = document.getElementById("pageTargetCounter");
      var pStat = document.getElementById("pageTargetsStats");
      if (ctr) {
        ctr.textContent = pT.uniqueCount + "/5";
        ctr.style.color = pT.exceeded ? "var(--red)" : "var(--text-secondary)";
      }
      if (pStat) {
        pStat.className = pT.exceeded ? "field-error" : "field-hint";
        pStat.textContent =
          "已识别 " +
          pT.uniqueCount +
          "/5 个对象" +
          (pT.duplicates ? "（去重 " + pT.duplicates + " 个）" : "") +
          (pT.invalid.length ? " · 格式无效 " + pT.invalid.length + " 行" : "") +
          (pT.exceeded ? " — 每次最多填写 5 个受权对象，请删减后再提交" : "");
      }
      var authBtn = document.getElementById("submitPageAuthBtn");
      if (authBtn) {
        authBtn.disabled = pT.uniqueCount === 0 || pT.exceeded || String(curPwd || "").trim().length === 0;
      }
      var clrBtn = document.getElementById("clearPwdBtn");
      if (clrBtn) {
        clrBtn.disabled = !store.getState().rememberedPassword && !String(curPwd || "");
      }
      return;
    }

    if (target.id === "pixelTargetBmInput") {
      ui.drawer.targetBmId = target.value;
      ui.drawer.precheckGroups = null;
      var preBtn = document.getElementById("runPixelPrecheckBtn");
      if (preBtn) preBtn.disabled = !/^\d{6,20}$/.test(target.value.trim());
      var shareBtn = document.getElementById("submitPixelShareBtn");
      if (shareBtn) shareBtn.disabled = true;
      return;
    }

    if (target.id === "pixelQueryBmInput") {
      ui.drawer.targetBmId = target.value;
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (ui.modal) {
      closeModal();
      return;
    }
    if (ui.popoverOpen) {
      ui.popoverOpen = false;
      renderMain();
      return;
    }
    if (ui.drawer) {
      closeDrawer();
    }
  });

  renderAll();
})(window);
