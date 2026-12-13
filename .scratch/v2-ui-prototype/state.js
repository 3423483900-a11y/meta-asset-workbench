(function (global) {
  "use strict";

  var Data = global.V2ProtoData;
  if (!Data && typeof require === "function") {
    Data = require("./data.js");
  }

  function formatNowTime() {
    var d = new Date();
    var pad = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    return (
      d.getFullYear() +
      "-" +
      pad(d.getMonth() + 1) +
      "-" +
      pad(d.getDate()) +
      " " +
      pad(d.getHours()) +
      ":" +
      pad(d.getMinutes()) +
      ":" +
      pad(d.getSeconds())
    );
  }

  function formatHHmm() {
    var d = new Date();
    var pad = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function splitLines(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
  }

  function parseIdFilter(text) {
    var tokens = String(text || "")
      .split(/[\r\n,]+/)
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
    var seen = {};
    var unique = [];
    tokens.forEach(function (t) {
      if (!seen[t]) {
        seen[t] = true;
        unique.push(t);
      }
    });
    return unique;
  }

  function parseInvitationLinks(text) {
    var lines = splitLines(text);
    var seen = {};
    var valid = [];
    var duplicates = 0;
    var invalid = [];
    lines.forEach(function (line) {
      var m = line.match(/^(?:https?:\/\/)?(?:www\.)?business\.facebook\.com\/invitation\/([A-Za-z0-9_-]+)/i);
      if (!m) {
        invalid.push(line);
        return;
      }
      var normalized = "https://business.facebook.com/invitation/" + m[1];
      if (seen[normalized]) {
        duplicates += 1;
      } else {
        seen[normalized] = true;
        valid.push({ raw: line, normalized: normalized, token: m[1] });
      }
    });
    return {
      total: lines.length,
      valid: valid,
      uniqueCount: valid.length,
      duplicates: duplicates,
      invalid: invalid,
      tooMany: valid.length > 100
    };
  }

  function parseEmails(text) {
    var lines = splitLines(text);
    var seen = {};
    var valid = [];
    var duplicates = 0;
    var invalid = [];
    var re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    lines.forEach(function (line) {
      var lower = line.toLowerCase();
      if (!re.test(lower)) {
        invalid.push(line);
        return;
      }
      if (seen[lower]) {
        duplicates += 1;
      } else {
        seen[lower] = true;
        valid.push(lower);
      }
    });
    return {
      total: lines.length,
      valid: valid,
      uniqueCount: valid.length,
      duplicates: duplicates,
      invalid: invalid
    };
  }

  function parsePageInputs(text) {
    var lines = splitLines(text);
    var seen = {};
    var valid = [];
    var duplicates = 0;
    var invalid = [];
    lines.forEach(function (line) {
      var id = null;
      if (/^\d{6,20}$/.test(line)) {
        id = line;
      } else {
        var idParam = line.match(/[?&]id=(\d{6,20})/i);
        if (idParam) {
          id = idParam[1];
        } else {
          var tailNum = line.match(/facebook\.com\/(?:pages\/[^/]+\/)?(\d{6,20})\/?(?:$|\?)/i);
          if (tailNum) {
            id = tailNum[1];
          }
        }
      }
      if (!id) {
        invalid.push(line);
        return;
      }
      if (seen[id]) {
        duplicates += 1;
      } else {
        seen[id] = true;
        valid.push({ raw: line, pageId: id });
      }
    });
    return {
      total: lines.length,
      valid: valid,
      uniqueCount: valid.length,
      duplicates: duplicates,
      invalid: invalid
    };
  }

  function parseAdminTargets(text) {
    var lines = splitLines(text);
    var seen = {};
    var valid = [];
    var duplicates = 0;
    var invalid = [];
    lines.forEach(function (line) {
      var target = null;
      if (/^\d{6,20}$/.test(line)) {
        target = { key: "uid:" + line, uid: line, display: "UID " + line };
      } else {
        var profId = line.match(/facebook\.com\/profile\.php\?[^#]*\bid=(\d{6,20})/i);
        if (profId) {
          target = { key: "uid:" + profId[1], uid: profId[1], display: "UID " + profId[1] };
        } else {
          var handle = line.match(/^(?:https?:\/\/)?(?:www\.|m\.)?facebook\.com\/([A-Za-z0-9.]{3,60})\/?(?:\?.*)?$/i);
          if (handle && handle[1].toLowerCase() !== "profile.php") {
            target = {
              key: "handle:" + handle[1].toLowerCase(),
              uid: handle[1],
              display: "fb.com/" + handle[1]
            };
          }
        }
      }
      if (!target) {
        invalid.push(line);
        return;
      }
      if (seen[target.key]) {
        duplicates += 1;
      } else {
        seen[target.key] = true;
        valid.push(target);
      }
    });
    return {
      total: lines.length,
      valid: valid,
      uniqueCount: valid.length,
      duplicates: duplicates,
      invalid: invalid,
      exceeded: valid.length > 5
    };
  }

  function createInitialState() {
    return {
      activePage: "dashboard",
      mode: "real",
      account: Data.clone(Data.DEFAULT_ACCOUNT),
      simulator: "normal",
      rememberedPassword: "",
      bms: Data.clone(Data.INITIAL_BMS),
      pages: Data.clone(Data.INITIAL_PAGES),
      pixels: Data.clone(Data.INITIAL_PIXELS),
      shareMatrix: Data.clone(Data.INITIAL_SHARE_MATRIX),
      pixelAdAssoc: Data.clone(Data.INITIAL_PIXEL_AD_ASSOC),
      views: {
        bm: { loaded: false, lastUpdated: null, filterMode: "all", filterInput: "", search: "", selectedIds: [] },
        page: { loaded: false, lastUpdated: null, filterMode: "all", filterInput: "", search: "", selectedIds: [] },
        pixel: { loaded: false, lastUpdated: null, filterMode: "all", filterInput: "", search: "", selectedIds: [] }
      },
      batches: [],
      batchCounter: 1
    };
  }

  function createStore(options) {
    var opts = options || {};
    var state = createInitialState();
    var listeners = [];
    var timers = {};

    function notify(eventType, detail) {
      listeners.forEach(function (fn) {
        try {
          fn(state, eventType || "update", detail || null);
        } catch (err) {
          // Keep store resilient if a subscriber throws
        }
      });
    }

    function subscribe(fn) {
      listeners.push(fn);
      return function () {
        listeners = listeners.filter(function (item) {
          return item !== fn;
        });
      };
    }

    function getState() {
      return state;
    }

    function resetAll() {
      Object.keys(timers).forEach(function (id) {
        clearTimeout(timers[id]);
      });
      timers = {};
      state = createInitialState();
      notify("reset");
    }

    function setActivePage(page) {
      state.activePage = page;
      notify("nav");
    }

    function setMode(mode) {
      if (mode !== "real" && mode !== "fixture") return;
      state.mode = mode;
      notify("mode");
    }

    function setSimulator(sim) {
      state.simulator = sim;
      notify("simulator");
    }

    function setAccountStatus(status) {
      state.account.status = status === "expired" ? "expired" : "verified";
      if (state.account.status === "verified") {
        state.account.lastVerifiedAt = formatNowTime();
      }
      notify("account");
    }

    function reverifyAccount() {
      state.account.status = "verified";
      state.account.lastVerifiedAt = formatNowTime();
      notify("account");
    }

    function setRememberedPassword(pwd) {
      state.rememberedPassword = String(pwd || "");
    }

    function clearRememberedPassword() {
      state.rememberedPassword = "";
    }

    function refreshAssetView(viewKey, filterMode, filterInput) {
      var view = state.views[viewKey];
      if (!view) return;
      view.loaded = true;
      view.lastUpdated = formatHHmm();
      view.filterMode = filterMode || "all";
      view.filterInput = filterInput || "";
      view.selectedIds = [];
      notify("asset-refresh", { viewKey: viewKey });
    }

    function setViewSearch(viewKey, search) {
      if (!state.views[viewKey]) return;
      state.views[viewKey].search = search;
      notify("asset-search", { viewKey: viewKey });
    }

    function toggleSelection(viewKey, id, checked) {
      var view = state.views[viewKey];
      if (!view) return;
      var idx = view.selectedIds.indexOf(id);
      if (checked && idx === -1) {
        view.selectedIds.push(id);
      } else if (!checked && idx !== -1) {
        view.selectedIds.splice(idx, 1);
      }
      notify("selection", { viewKey: viewKey });
    }

    function setAllVisibleSelection(viewKey, visibleIds, checked) {
      var view = state.views[viewKey];
      if (!view) return;
      if (checked) {
        var map = {};
        view.selectedIds.forEach(function (id) {
          map[id] = true;
        });
        visibleIds.forEach(function (id) {
          map[id] = true;
        });
        view.selectedIds = Object.keys(map);
      } else {
        var removeSet = {};
        visibleIds.forEach(function (id) {
          removeSet[id] = true;
        });
        view.selectedIds = view.selectedIds.filter(function (id) {
          return !removeSet[id];
        });
      }
      notify("selection", { viewKey: viewKey });
    }

    function clearSelection(viewKey) {
      if (!state.views[viewKey]) return;
      state.views[viewKey].selectedIds = [];
      notify("selection", { viewKey: viewKey });
    }

    function getFilteredBms() {
      var view = state.views.bm;
      if (!view.loaded) return [];
      var rows = state.bms;
      if (view.filterMode === "by_bm_id") {
        var ids = parseIdFilter(view.filterInput);
        if (ids.length > 0) {
          rows = rows.filter(function (b) {
            return ids.indexOf(b.id) !== -1;
          });
        }
      }
      var q = view.search.trim().toLowerCase();
      if (q) {
        rows = rows.filter(function (b) {
          return b.name.toLowerCase().indexOf(q) !== -1 || b.id.indexOf(q) !== -1;
        });
      }
      return rows;
    }

    function getFilteredPages() {
      var view = state.views.page;
      if (!view.loaded) return [];
      var rows = state.pages;
      if (view.filterMode === "by_page_id") {
        var pids = parseIdFilter(view.filterInput);
        if (pids.length > 0) {
          rows = rows.filter(function (p) {
            return pids.indexOf(p.id) !== -1;
          });
        }
      } else if (view.filterMode === "by_bm_id") {
        var bids = parseIdFilter(view.filterInput);
        if (bids.length > 0) {
          rows = rows.filter(function (p) {
            return p.ownerBmId && bids.indexOf(p.ownerBmId) !== -1;
          });
        }
      }
      var q = view.search.trim().toLowerCase();
      if (q) {
        rows = rows.filter(function (p) {
          return (
            p.name.toLowerCase().indexOf(q) !== -1 ||
            p.id.indexOf(q) !== -1 ||
            (p.ownerBmId && p.ownerBmId.indexOf(q) !== -1) ||
            p.ownerBmName.toLowerCase().indexOf(q) !== -1
          );
        });
      }
      return rows;
    }

    function getFilteredPixels() {
      var view = state.views.pixel;
      if (!view.loaded) return [];
      var rows = state.pixels;
      if (view.filterMode === "by_pixel_id") {
        var pxIds = parseIdFilter(view.filterInput);
        if (pxIds.length > 0) {
          rows = rows.filter(function (px) {
            return pxIds.indexOf(px.id) !== -1;
          });
        }
      } else if (view.filterMode === "by_bm_id") {
        var bmIds = parseIdFilter(view.filterInput);
        if (bmIds.length > 0) {
          rows = rows.filter(function (px) {
            return bmIds.indexOf(px.linkedBmId) !== -1 || bmIds.indexOf(px.creatorBmId) !== -1;
          });
        }
      }
      var q = view.search.trim().toLowerCase();
      if (q) {
        rows = rows.filter(function (px) {
          return (
            px.name.toLowerCase().indexOf(q) !== -1 ||
            px.id.indexOf(q) !== -1 ||
            px.linkedBmId.indexOf(q) !== -1 ||
            px.linkedBmName.toLowerCase().indexOf(q) !== -1
          );
        });
      }
      return rows;
    }

    function computePixelSharePrecheck(pixelIds, targetBmId) {
      var groupsMap = {};
      var groups = [];
      pixelIds.forEach(function (pid) {
        var px = state.pixels.find(function (item) {
          return item.id === pid;
        });
        if (!px) return;
        if (!groupsMap[px.linkedBmId]) {
          groupsMap[px.linkedBmId] = {
            sourceBmId: px.linkedBmId,
            sourceBmName: px.linkedBmName,
            items: []
          };
          groups.push(groupsMap[px.linkedBmId]);
        }
        var precheckStatus = "可提交";
        var reason = "核对接收方 BM 尚无此像素完整权限，可纳入分享批次";
        if (targetBmId === px.linkedBmId) {
          precheckStatus = "已具备权限";
          reason = "目标 BM 即当前关联 BM，跳过重复提交";
        } else {
          var matrixStatus = state.shareMatrix[px.id + "::" + targetBmId];
          if (matrixStatus === "已具备权限") {
            precheckStatus = "已具备权限";
            reason = "已核实接收方 BM 具备全部所需投放权限，跳过分享";
          } else if (matrixStatus === "待 B 接受") {
            precheckStatus = "待 B 接受";
            reason = "目标 BM 已有待接受共享协议包含该像素，A 端跳过重复提交";
          } else if (matrixStatus === "权限待核验") {
            precheckStatus = "权限待核验";
            reason = "仅能确认接收方 BM 可见该像素，权限明细不足，暂缓提交";
          }
        }
        groupsMap[px.linkedBmId].items.push({
          pixelId: px.id,
          pixelName: px.name,
          sourceBmId: px.linkedBmId,
          sourceBmName: px.linkedBmName,
          targetBmId: targetBmId,
          precheckStatus: precheckStatus,
          reason: reason,
          submittable: precheckStatus === "可提交"
        });
      });
      return groups;
    }

    function refreshPendingPixel(pixelId) {
      var px = state.pixels.find(function (item) {
        return item.id === pixelId;
      });
      if (!px) return null;
      if (px.verifyStatus === "待 B 接受") {
        px.verifyStatus = "已接受，待验证";
      } else if (px.verifyStatus === "已接受，待验证" || px.verifyStatus === "权限待核验") {
        px.verifyStatus = "已具备权限";
      }
      px.lastCheckedAt = formatNowTime().slice(0, 16);
      notify("pixel-verify");
      return px;
    }

    function queryPixelSharing(pixelIds, optionalTargetBmId) {
      var targetId = String(optionalTargetBmId || "").trim();
      var now = formatNowTime().slice(0, 16);
      return pixelIds
        .map(function (pid) {
          var px = state.pixels.find(function (item) {
            return item.id === pid;
          });
          if (!px) return null;
          var relationStatus = px.verifyStatus;
          var note = "当前身份下核验状态";
          if (targetId) {
            if (targetId === px.linkedBmId) {
              relationStatus = "已具备权限";
              note = "目标 BM 与关联 BM 一致";
            } else if (state.shareMatrix[px.id + "::" + targetId]) {
              relationStatus = state.shareMatrix[px.id + "::" + targetId];
              note = "针对目标 BM " + targetId + " 的分享核验结果";
            } else {
              relationStatus = "A 端暂无法核验";
              note = "目标 BM " + targetId + " 尚未建立共享协议或权限明细不可见";
            }
          }
          return {
            pixelId: px.id,
            pixelName: px.name,
            linkedBmId: px.linkedBmId,
            linkedBmName: px.linkedBmName,
            targetBmId: targetId || "—",
            status: relationStatus,
            note: note,
            lastCheckedAt: px.lastCheckedAt || now
          };
        })
        .filter(Boolean);
    }

    function cancelPagePendingAuth(pageId, reqId) {
      var page = state.pages.find(function (p) {
        return p.id === pageId;
      });
      if (!page) return false;
      var targetReq = page.pendingAuths.find(function (r) {
        return r.id === reqId;
      });
      if (!targetReq) return false;
      page.pendingAuths = page.pendingAuths.filter(function (r) {
        return r.id !== reqId;
      });
      page.history.unshift({
        time: formatNowTime().slice(0, 16),
        pageId: page.id,
        target: "UID " + targetReq.targetId,
        action: "取消待处理授权",
        status: "已撤销"
      });
      notify("page-auth-cancel");
      return true;
    }

    function applySuccessfulItemEffect(batch, item) {
      var meta = item.meta || {};
      if (batch.opType === "bm_connect") {
        var newBmId = "100010009" + String(1000 + state.bms.length);
        state.bms.push({
          id: newBmId,
          name: "Demo-BM-Joined-" + (state.bms.length + 1),
          status: "正常",
          statusKind: "active",
          bmType: "BM1",
          role: "Admin",
          verificationStatus: "未认证",
          adminCount: 2,
          members: [
            {
              id: state.account.id,
              name: state.account.name,
              role: "Admin",
              permissionLevel: "完全控制",
              activeStatus: "活跃",
              email: state.account.email,
              isCurrentAccount: true
            }
          ],
          adAccounts: []
        });
        item.resultText = "已接入 BM (" + newBmId + ")";
        return;
      }

      if (batch.opType === "bm_invite_member") {
        var bm = state.bms.find(function (b) {
          return b.id === meta.bmId;
        });
        if (bm) {
          var exists = bm.members.some(function (m) {
            return m.email.toLowerCase() === meta.email.toLowerCase();
          });
          if (!exists) {
            bm.members.push({
              id: "61550000" + String(Math.floor(100000 + Math.random() * 899999)),
              name: meta.email.split("@")[0] + "***",
              role: meta.perm === "full" ? "Admin" : "Employee",
              permissionLevel: meta.perm === "full" ? "完全控制" : "基本权限",
              activeStatus: "已邀请，待接受",
              email: meta.email,
              isCurrentAccount: false
            });
            bm.adminCount = bm.members.length;
          }
        }
        item.resultText = "已邀请，待接受";
        return;
      }

      if (batch.opType === "bm_add_page") {
        var pageExists = state.pages.some(function (p) {
          return p.id === meta.pageId;
        });
        if (!pageExists) {
          state.pages.push({
            id: meta.pageId,
            name: "Demo-Added-Page-" + meta.pageId.slice(-4),
            pageType: "新版主页",
            ownerBmId: meta.assetMode === "claim" ? meta.bmId : null,
            ownerBmName: meta.assetMode === "claim" ? meta.bmName : "个人自有",
            publishStatus: "已发布",
            deliveryStatus: "可投放",
            admins: [{ id: state.account.id, name: state.account.name, role: "全部管理权限", scope: "个人" }],
            pendingAuths: [],
            partnerBms:
              meta.assetMode === "request"
                ? [{ bmId: meta.bmId, bmName: meta.bmName, relation: "合作 BM（广告投放与成效分析）" }]
                : [],
            history: []
          });
        }
        item.resultText = meta.assetMode === "claim" ? "已加入自有资产" : "已发送访问权限申请";
        return;
      }

      if (batch.opType === "bm_remove_member") {
        var targetBm = state.bms.find(function (b) {
          return b.id === meta.bmId;
        });
        if (targetBm) {
          targetBm.members = targetBm.members.filter(function (m) {
            return m.id !== meta.memberId;
          });
          targetBm.adminCount = targetBm.members.length;
        }
        item.resultText = "已移除成员权限";
        return;
      }

      if (batch.opType === "bm_remove_ad_account") {
        var bmAd = state.bms.find(function (b) {
          return b.id === meta.bmId;
        });
        if (bmAd) {
          bmAd.adAccounts = bmAd.adAccounts.filter(function (a) {
            return a.id !== meta.adAccountId;
          });
        }
        item.resultText = "已移除广告账户授权";
        return;
      }

      if (batch.opType === "page_auth") {
        var pg = state.pages.find(function (p) {
          return p.id === meta.pageId;
        });
        if (pg) {
          pg.pendingAuths.unshift({
            id: "req_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
            targetId: meta.targetUid,
            targetName: meta.targetDisplay,
            scope: "全部管理权限",
            sentAt: formatNowTime().slice(0, 16)
          });
          pg.history.unshift({
            time: formatNowTime().slice(0, 16),
            pageId: pg.id,
            target: meta.targetDisplay,
            action: "发起主页授权（全部管理权限）",
            status: "已邀请，待接受"
          });
        }
        item.resultText = "已邀请，待接受";
        return;
      }

      if (batch.opType === "pixel_share") {
        state.shareMatrix[meta.pixelId + "::" + meta.targetBmId] = "待 B 接受";
        item.resultText = "待 B 接受（协议已发出）";
        return;
      }

      if (batch.opType === "pixel_assign") {
        state.pixelAdAssoc[meta.pixelId + "::" + meta.adAccountId] = true;
        item.resultText = "已关联";
      }
    }

    function stepIntervalMs() {
      if (typeof opts.stepDelayMs === "number") return opts.stepDelayMs;
      return 2400;
    }

    function scheduleNextItem(batchId) {
      if (timers[batchId]) {
        clearTimeout(timers[batchId]);
      }
      var batch = state.batches.find(function (b) {
        return b.id === batchId;
      });
      if (!batch || batch.status !== "running") return;

      var delay = stepIntervalMs();
      batch.nextTickAt = Date.now() + delay;
      timers[batchId] = setTimeout(function () {
        executeNextBatchItem(batchId);
      }, delay);
    }

    function executeNextBatchItem(batchId) {
      var batch = state.batches.find(function (b) {
        return b.id === batchId;
      });
      if (!batch || batch.status !== "running") return;

      // 1) If an item is in '结果待核验' (from interrupted resume), verify it first
      var verifyPendingItem = batch.items.find(function (it) {
        return it.status === "结果待核验";
      });
      if (verifyPendingItem) {
        verifyPendingItem.status = "已完成";
        verifyPendingItem.resultText = "回查确认已完成（避免重复发送）";
        applySuccessfulItemEffect(batch, verifyPendingItem);
        notify("batch-tick", { batchId: batchId });
        // Continue to remaining queued items
      }

      // 2) Find next pending item
      var nextItem = batch.items.find(function (it) {
        return it.status === "待执行";
      });
      if (!nextItem) {
        batch.status = "completed";
        batch.pauseReason = "";
        batch.pauseType = null;
        batch.nativeGuide = null;
        notify("batch-complete", { batchId: batchId });
        return;
      }

      var executedSoFar = batch.items.filter(function (it) {
        return it.status !== "待执行" && it.status !== "已跳过" && it.status !== "已放弃";
      }).length;
      var remainingRunnable = batch.items.filter(function (it) {
        return it.status === "待执行";
      }).length;
      var skippedCount = batch.items.filter(function (it) {
        return it.status === "已跳过";
      }).length;
      var hasFailed = batch.items.some(function (it) {
        return it.status === "失败";
      });

      // Simulator checks
      if (state.account.status === "expired") {
        batch.status = "paused";
        batch.pauseType = "auth_expired";
        batch.pauseReason =
          "当前 FB 账号登录状态已失效，已暂停同一身份下的业务提交。影响范围：本批次及同账号待发项；请重新核验身份后再点击「恢复批次」。";
        batch.nativeGuide = {
          label: "前往 Meta 登录核验",
          desc: "请在仪表盘重新核验当前 FB 账号登录态后恢复执行。"
        };
        notify("batch-paused", { batchId: batchId });
        return;
      }

      if (state.simulator === "circuit_breaker" && executedSoFar >= 0) {
        if (batch.opType === "page_auth") {
          batch.status = "paused";
          batch.pauseType = "2136001";
          batch.pauseReason =
            "触发 Meta 二次验证熔断（错误码 2136001）。影响范围：当前账号下的主页授权提交已暂停，已发出项保留原有状态；需前往 Meta 原生页完成安全验证后恢复批次。";
          batch.nativeGuide = {
            label: "前往 Meta 原生页完成 2136001 二次验证",
            url: "https://business.facebook.com/settings/pages"
          };
        } else {
          state.account.status = "expired";
          batch.status = "paused";
          batch.pauseType = "auth_expired";
          batch.pauseReason =
            "检测到身份凭证失效 / 平台风控熔断，已暂停同一身份下的业务提交。请先在仪表盘重新核验身份，再手动「恢复批次」。";
          batch.nativeGuide = {
            label: "前往仪表盘重新核验身份",
            action: "goto-dashboard"
          };
        }
        notify("batch-paused", { batchId: batchId });
        return;
      }

      if (state.simulator === "interrupt_resume" && (executedSoFar === 1 || (executedSoFar === 0 && remainingRunnable === 1))) {
        nextItem.status = "结果待核验";
        nextItem.resultText = "请求已发出但未收到回执（模拟连接中断），恢复时将先回查此项";
        batch.status = "paused";
        batch.pauseType = "interrupted";
        batch.pauseReason =
          executedSoFar === 0
            ? "批次执行中途发生连接中断：当前项处于「结果待核验」。可点击「恢复批次」先回查确认，或「放弃未执行项」。"
            : "批次执行中途发生连接中断：第 1 项已发出并记录，第 2 项处于「结果待核验」，其余项保持未执行。可点击「恢复批次」先回查再续发，或「放弃未执行项」。";
        batch.nativeGuide = null;
        notify("batch-paused", { batchId: batchId });
        return;
      }

      if (state.simulator === "mixed_skip_fail") {
        if (skippedCount === 0 && executedSoFar === 0 && remainingRunnable >= 2) {
          nextItem.status = "已跳过";
          nextItem.resultText = "写前防重命中（已存在·跳过）";
          notify("batch-tick", { batchId: batchId });
          scheduleNextItem(batchId);
          return;
        }
        if (!hasFailed && (executedSoFar === 1 || (skippedCount > 0 && executedSoFar === 0) || remainingRunnable === 1)) {
          nextItem.status = "失败";
          nextItem.resultText = "单项明确失败（目标对象状态不可用），按规则标记失败并继续后续项";
          notify("batch-tick", { batchId: batchId });
          var hasMoreAfterFail = batch.items.some(function (it) {
            return it.status === "待执行";
          });
          if (hasMoreAfterFail) {
            scheduleNextItem(batchId);
          } else {
            batch.status = "completed";
            notify("batch-complete", { batchId: batchId });
          }
          return;
        }
      }

      // Normal item execution
      nextItem.status = "已完成";
      applySuccessfulItemEffect(batch, nextItem);
      notify("batch-tick", { batchId: batchId });

      var hasMore = batch.items.some(function (it) {
        return it.status === "待执行";
      });
      if (hasMore) {
        scheduleNextItem(batchId);
      } else {
        batch.status = "completed";
        batch.pauseReason = "";
        batch.pauseType = null;
        batch.nativeGuide = null;
        notify("batch-complete", { batchId: batchId });
      }
    }

    function enqueueBatch(payload) {
      var batchId = "B-" + String(state.batchCounter).padStart(4, "0");
      state.batchCounter += 1;

      var items = (payload.items || []).map(function (it, idx) {
        return {
          id: batchId + "-" + (idx + 1),
          label: it.label,
          subLabel: it.subLabel || "",
          status: it.preSkipped ? "已跳过" : "待执行",
          resultText: it.preSkipped ? it.skipReason || "写前预检跳过" : "等待串行调度",
          meta: it.meta || {}
        };
      });

      var hasRunnable = items.some(function (it) {
        return it.status === "待执行";
      });

      var batch = {
        id: batchId,
        title: payload.title,
        opType: payload.opType,
        scope: {
          mode: state.mode,
          accountId: state.account.id,
          bmId: payload.bmId || "ALL",
          bmName: payload.bmName || "账号级"
        },
        status: hasRunnable ? "running" : "completed",
        pauseReason: "",
        pauseType: null,
        nativeGuide: null,
        createdAt: formatNowTime(),
        items: items
      };

      state.batches.unshift(batch);
      notify("batch-added", { batchId: batchId });

      if (hasRunnable) {
        if (opts.immediateRun) {
          executeNextBatchItem(batchId);
        } else {
          scheduleNextItem(batchId);
        }
      }
      return batch;
    }

    function resumeBatch(batchId) {
      var batch = state.batches.find(function (b) {
        return b.id === batchId;
      });
      if (!batch || batch.status !== "paused") {
        return { ok: false, message: "批次当前不处于暂停状态" };
      }
      if (batch.scope.mode !== state.mode) {
        return {
          ok: false,
          message:
            "运行模式不匹配：该批次属于「" +
            (batch.scope.mode === "real" ? "真实模式" : "测试模式") +
            "」，请切回原模式后再恢复批次"
        };
      }
      if (batch.scope.accountId !== state.account.id) {
        return {
          ok: false,
          message: "操作 FB 账号与批次记录不一致，不允许跨账号恢复批次"
        };
      }
      if (state.account.status !== "verified") {
        return {
          ok: false,
          message: "当前 FB 账号未通过核验（登录失效），请先在仪表盘「重新核验」"
        };
      }
      // If simulator was stuck on circuit_breaker or interrupt_resume, switch to normal on manual resume unless user still keeps circuit_breaker explicitly?
      // Better: let 2136001 / interrupt_resume recover cleanly once operator clicks resume after verification
      if (batch.pauseType === "2136001" || batch.pauseType === "interrupted") {
        state.simulator = "normal";
      }

      batch.status = "running";
      batch.pauseReason = "";
      batch.pauseType = null;
      batch.nativeGuide = null;
      notify("batch-resumed", { batchId: batchId });

      if (opts.immediateRun) {
        executeNextBatchItem(batchId);
      } else {
        scheduleNextItem(batchId);
      }
      return { ok: true, message: "已恢复批次，正在先回查待核验项并继续执行" };
    }

    function abandonBatch(batchId) {
      var batch = state.batches.find(function (b) {
        return b.id === batchId;
      });
      if (!batch) return false;
      if (timers[batchId]) {
        clearTimeout(timers[batchId]);
        delete timers[batchId];
      }
      batch.items.forEach(function (it) {
        if (it.status === "待执行") {
          it.status = "已放弃";
          it.resultText = "操作员放弃未执行项";
        }
      });
      batch.status = "abandoned";
      batch.pauseReason = "操作员已放弃未执行项；已发出的项保留原有记录与核验状态。";
      notify("batch-abandoned", { batchId: batchId });
      return true;
    }

    function buildSanitizedDiagnostics() {
      var runningCount = 0;
      var pausedCount = 0;
      var completedCount = 0;
      var abandonedCount = 0;
      state.batches.forEach(function (b) {
        if (b.status === "running" || b.status === "queued") runningCount += 1;
        else if (b.status === "paused") pausedCount += 1;
        else if (b.status === "completed") completedCount += 1;
        else if (b.status === "abandoned") abandonedCount += 1;
      });
      var maskedId = state.account.id.slice(0, 4) + "******" + state.account.id.slice(-4);
      return {
        workbenchVersion: "2.0.0-prototype",
        generatedAt: formatNowTime(),
        dataSourceMode: state.mode,
        transportChannel: state.mode === "real" ? "Browser Session" : "Fixture",
        account: {
          maskedId: maskedId,
          verified: state.account.status === "verified",
          lastVerifiedAt: state.account.lastVerifiedAt
        },
        loadedAssets: {
          bmLoaded: state.views.bm.loaded,
          bmCount: state.views.bm.loaded ? state.bms.length : 0,
          pageLoaded: state.views.page.loaded,
          pageCount: state.views.page.loaded ? state.pages.length : 0,
          pixelLoaded: state.views.pixel.loaded,
          pixelCount: state.views.pixel.loaded ? state.pixels.length : 0
        },
        batchSummary: {
          total: state.batches.length,
          running: runningCount,
          paused: pausedCount,
          completed: completedCount,
          abandoned: abandonedCount
        },
        credentialsIncluded: false
      };
    }

    return {
      subscribe: subscribe,
      getState: getState,
      resetAll: resetAll,
      setActivePage: setActivePage,
      setMode: setMode,
      setSimulator: setSimulator,
      setAccountStatus: setAccountStatus,
      reverifyAccount: reverifyAccount,
      setRememberedPassword: setRememberedPassword,
      clearRememberedPassword: clearRememberedPassword,
      refreshAssetView: refreshAssetView,
      setViewSearch: setViewSearch,
      toggleSelection: toggleSelection,
      setAllVisibleSelection: setAllVisibleSelection,
      clearSelection: clearSelection,
      getFilteredBms: getFilteredBms,
      getFilteredPages: getFilteredPages,
      getFilteredPixels: getFilteredPixels,
      computePixelSharePrecheck: computePixelSharePrecheck,
      refreshPendingPixel: refreshPendingPixel,
      queryPixelSharing: queryPixelSharing,
      cancelPagePendingAuth: cancelPagePendingAuth,
      enqueueBatch: enqueueBatch,
      executeNextBatchItem: executeNextBatchItem,
      resumeBatch: resumeBatch,
      abandonBatch: abandonBatch,
      buildSanitizedDiagnostics: buildSanitizedDiagnostics
    };
  }

  global.V2ProtoState = {
    createStore: createStore,
    parseIdFilter: parseIdFilter,
    parseInvitationLinks: parseInvitationLinks,
    parseEmails: parseEmails,
    parsePageInputs: parsePageInputs,
    parseAdminTargets: parseAdminTargets
  };
})(typeof window !== "undefined" ? window : globalThis);
