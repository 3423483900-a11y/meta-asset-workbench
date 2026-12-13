import { waitFor } from './chrome-driver.mjs';

export function controls(page) {
  const js = source => page.evaluate(source);
  const q = JSON.stringify;
  const selector = css => `document.querySelector(${q(css)})`;

  const setNativeValue = (css, value, events) =>
    js(`(() => {
      const e = ${selector(css)};
      if (!e) throw new Error('Element not found: ' + ${q(css)});
      const proto = e instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : e instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(e, ${q(value)});
      else e.value = ${q(value)};
      for (const type of ${q(events)}) {
        e.dispatchEvent(new Event(type, { bubbles: true }));
      }
    })()`);

  return {
    text: css => js(`${selector(css)}?.innerText ?? ""`),
    click: css => js(`${selector(css)}.click()`),
    async clickWhenReady(css, timeout) {
      await waitFor(`可点击控件 ${css}`, () =>
        js(`(() => { const el = ${selector(css)}; return Boolean(el && !el.disabled && el.getClientRects().length); })()`),
        timeout
      );
      await js(`${selector(css)}.click()`);
    },
    async choose(css, value) {
      await setNativeValue(css, value, ['input', 'change']);
    },
    async input(css, value) {
      await setNativeValue(css, value, ['input', 'change']);
    },
    async button(label, scope = 'document') {
      const find = `[...${scope}.querySelectorAll("button")].find(e => e.textContent.trim() === ${q(label)} && !e.disabled && e.getClientRects().length)`;
      await waitFor(`可点击的 ${label}`, () => js(`Boolean(${find})`));
      await js(`${find}.click()`);
    },
    contains: (css, word, timeout) =>
      waitFor(word, () => js(`(${selector(css)}?.innerText ?? "").includes(${q(word)})`), timeout),
    async identity(role, scenario = 'verified') {
      await waitFor('初次环境核验完成', () =>
        js('Boolean(globalThis.__WB_QA__) && document.getElementById("verification-status")?.dataset.state !== "pending"')
      );
      await this.click('#nav-dashboard');
      await js(`globalThis.__WB_QA__.setEnvironment({ mode: 'fixture', identity: ${q(role)}, scenario: ${q(scenario)} })`);
      const expectedAccount = role === 'A' ? '10001' : '10002';
      const expectedBmName = role === 'A' ? '星河工作室' : '远山传媒';
      await waitFor(`测试身份 ${role} (${scenario}) 核验完成`, () =>
        js(`(() => {
          const status = document.getElementById("verification-status");
          const acc = document.getElementById("account-id");
          const bm = document.getElementById("bm-summary");
          const enabledAssets = document.querySelectorAll("#asset-nav button:enabled").length;
          return status?.dataset.state === "verified" &&
            acc?.textContent === ${q(expectedAccount)} &&
            (bm?.innerText ?? "").includes(${q(expectedBmName)}) &&
            enabledAssets === 3;
        })()`)
      );
    },
    async nav(navId) {
      const css = `#nav-${navId}`;
      await this.clickWhenReady(css);
    },
    async openPixelsBlank() {
      await this.nav('pixel');
      await waitFor('像素管理默认留白态', () =>
        js('Boolean(document.getElementById("pixel-blank-state")) && document.querySelector("#pixel-workspace-panel table") === null')
      );
    },
    async updatePixels({ scope = 'all', pixelIds = '', bmIds = '' } = {}) {
      if (scope === 'all') {
        const beforeSeq = await js('Number(document.getElementById("pixel-update-trigger")?.getAttribute("data-updated-seq") || 0)');
        await this.clickWhenReady('#pixel-update-trigger');
        await waitFor('像素列表一键更新完成', () =>
          js(`(() => {
            const btn = document.getElementById("pixel-update-trigger");
            const seq = Number(btn?.getAttribute("data-updated-seq") || 0);
            return seq > ${beforeSeq} && btn?.getAttribute("aria-busy") !== "true" && !document.getElementById("pixel-blank-state");
          })()`)
        );
        return;
      }
      await this.clickWhenReady('#pixel-update-scope-trigger');
      await waitFor('更新范围浮层展开', () =>
        js('Boolean(document.getElementById("pixel-update-popover")?.getClientRects().length)')
      );
      await this.clickWhenReady(`#pixel-update-popover [data-scope=${q(scope)}]`);
      if (scope === 'pixelIds') {
        await waitFor('像素 ID 过滤输入框可见', () =>
          js('Boolean(document.querySelector("#pixel-update-pixel-ids")?.getClientRects().length)')
        );
        await this.input('#pixel-update-pixel-ids', pixelIds);
      }
      if (scope === 'bmIds') {
        await waitFor('像素 BM ID 过滤输入框可见', () =>
          js('Boolean(document.querySelector("#pixel-update-bm-ids")?.getClientRects().length)')
        );
        await this.input('#pixel-update-bm-ids', bmIds);
      }
      await this.clickWhenReady('#pixel-update-confirm');
      await waitFor('像素列表按需拉取完成', () =>
        js('!document.getElementById("pixel-update-popover")?.getClientRects().length && !document.getElementById("pixel-blank-state")')
      );
    },
    async openBmBlank() {
      await this.nav('bm');
      await waitFor('BM 管理默认留白态', () =>
        js('Boolean(document.getElementById("bm-blank-state")) && document.querySelector("#bm-workspace-panel table") === null')
      );
    },
    async updateBm({ scope = 'all', bmIds = '' } = {}) {
      if (scope === 'all') {
        const beforeSeq = await js('Number(document.getElementById("bm-update-trigger")?.getAttribute("data-updated-seq") || 0)');
        await this.clickWhenReady('#bm-update-trigger');
        await waitFor('BM 列表一键更新完成', () =>
          js(`(() => {
            const btn = document.getElementById("bm-update-trigger");
            const seq = Number(btn?.getAttribute("data-updated-seq") || 0);
            return seq > ${beforeSeq} && btn?.getAttribute("aria-busy") !== "true" && !document.getElementById("bm-blank-state");
          })()`)
        );
        return;
      }
      await this.clickWhenReady('#bm-update-scope-trigger');
      await waitFor('BM 更新范围浮层展开', () =>
        js('Boolean(document.getElementById("bm-update-popover")?.getClientRects().length)')
      );
      await this.clickWhenReady(`#bm-update-popover [data-scope=${q(scope)}]`);
      if (scope === 'bmIds') {
        await waitFor('BM ID 过滤输入框可见', () =>
          js('Boolean(document.querySelector("#bm-update-bm-ids")?.getClientRects().length)')
        );
        await this.input('#bm-update-bm-ids', bmIds);
      }
      await this.clickWhenReady('#bm-update-confirm');
      await waitFor('BM 列表按需拉取完成', () =>
        js('!document.getElementById("bm-update-popover")?.getClientRects().length && !document.getElementById("bm-blank-state")')
      );
    },
    async searchBm(query) {
      await this.input('#bm-table-search', query);
    },
    async selectBm(bmId, checked = true) {
      const css = `input[data-bm-id=${q(bmId)}]`;
      await waitFor(`BM 复选框 ${bmId} 可见`, () =>
        js(`Boolean(document.querySelector(${q(css)})?.getClientRects().length)`)
      );
      const current = await js(`Boolean(document.querySelector(${q(css)})?.checked)`);
      if (current !== checked) {
        await this.click(css);
        await waitFor(`BM ${bmId} 勾选状态为 ${checked}`, () =>
          js(`Boolean(document.querySelector(${q(css)})?.checked) === ${checked}`)
        );
      }
    },
    async openBmConnectDrawer() {
      await this.clickWhenReady('#bm-action-connect');
      await waitFor('接入 BM 分栏打开', () =>
        js('Boolean(document.getElementById("bm-connect-links"))')
      );
    },
    async openBmInviteDrawer() {
      await this.clickWhenReady('#bm-action-invite');
      await waitFor('增加授权分栏打开', () =>
        js('Boolean(document.getElementById("bm-invite-emails"))')
      );
    },
    async openBmRemoveAuthDrawer() {
      await this.clickWhenReady('#bm-action-remove-auth');
      await waitFor('删除授权分栏打开', () =>
        js('Boolean(document.getElementById("bm-remove-tab-member"))')
      );
    },
    async openBmAddAssetDrawer() {
      await this.clickWhenReady('#bm-action-add-asset');
      await waitFor('增加资产（增加主页）分栏打开', () =>
        js('Boolean(document.getElementById("bm-add-page-targets")) && Boolean(document.getElementById("bm-add-page-mode-claim"))')
      );
    },
    async switchBmAddPageMode(mode) {
      const btnId = mode === 'request' ? 'bm-add-page-mode-request' : 'bm-add-page-mode-claim';
      await this.clickWhenReady(`#${btnId}`);
      await waitFor(`增加主页模式切换为 ${mode}`, () =>
        js(`Boolean(document.getElementById(${q(btnId)})?.getAttribute("aria-pressed") === "true")`)
      );
    },
    async reviewBmAddPages(rawText, { expectConfirm = true, timeout } = {}) {
      await this.input('#bm-add-page-targets', rawText);
      await this.clickWhenReady('#bm-add-page-review');
      if (expectConfirm) {
        await waitFor('增加主页双 ID 核对清单就绪并允许确认提交', () =>
          js('Boolean(document.querySelector("#bm-add-page-confirm:not(:disabled)"))'),
          timeout
        );
      } else {
        await waitFor('增加主页双 ID 核对清单渲染完成', () =>
          js('Boolean(document.querySelector("#right-inspector-pane table"))'),
          timeout
        );
      }
    },
    async openPagesBlank() {
      await this.nav('page');
      await waitFor('主页管理默认留白态', () =>
        js('Boolean(document.getElementById("page-blank-state")) && document.querySelector("#page-workspace-panel table") === null')
      );
    },
    async updatePages({ scope = 'all', pageIds = '', bmIds = '' } = {}) {
      if (scope === 'all') {
        const beforeSeq = await js('Number(document.getElementById("page-update-trigger")?.getAttribute("data-updated-seq") || 0)');
        await this.clickWhenReady('#page-update-trigger');
        await waitFor('主页列表一键更新完成', () =>
          js(`(() => {
            const btn = document.getElementById("page-update-trigger");
            const seq = Number(btn?.getAttribute("data-updated-seq") || 0);
            return seq > ${beforeSeq} && btn?.getAttribute("aria-busy") !== "true" && !document.getElementById("page-blank-state");
          })()`)
        );
        return;
      }
      await this.clickWhenReady('#page-update-scope-trigger');
      await waitFor('主页更新范围浮层展开', () =>
        js('Boolean(document.getElementById("page-update-popover")?.getClientRects().length)')
      );
      await this.clickWhenReady(`#page-update-popover [data-scope=${q(scope)}]`);
      if (scope === 'pageIds') {
        await waitFor('主页 ID 过滤输入框可见', () =>
          js('Boolean(document.querySelector("#page-update-page-ids")?.getClientRects().length)')
        );
        await this.input('#page-update-page-ids', pageIds);
      }
      if (scope === 'bmIds') {
        await waitFor('主页 BM ID 过滤输入框可见', () =>
          js('Boolean(document.querySelector("#page-update-bm-ids")?.getClientRects().length)')
        );
        await this.input('#page-update-bm-ids', bmIds);
      }
      await this.clickWhenReady('#page-update-confirm');
      await waitFor('主页列表按需拉取完成', () =>
        js('!document.getElementById("page-update-popover")?.getClientRects().length && !document.getElementById("page-blank-state")')
      );
    },
    async searchPages(query) {
      await this.input('#page-table-search', query);
    },
    async selectPage(pageInternalId, checked = true) {
      const css = `input[data-page-id=${q(pageInternalId)}]`;
      await waitFor(`主页复选框 ${pageInternalId} 可见`, () =>
        js(`Boolean(document.querySelector(${q(css)})?.getClientRects().length)`)
      );
      const current = await js(`Boolean(document.querySelector(${q(css)})?.checked)`);
      if (current !== checked) {
        await this.click(css);
        await waitFor(`主页 ${pageInternalId} 勾选状态为 ${checked}`, () =>
          js(`Boolean(document.querySelector(${q(css)})?.checked) === ${checked}`)
        );
      }
    },
    async switchPageAuthTab(tab) {
      const tabId = `page-auth-tab-${tab}`;
      await this.clickWhenReady(`#${tabId}`);
      const readyExpr = tab === 'bulk'
        ? 'Boolean(document.getElementById("page-bulk-form") || document.getElementById("page-bulk-confirm"))'
        : 'Boolean(document.getElementById("page-roster-mount"))';
      await waitFor(`主页授权页签 ${tab} 切换就绪`, () =>
        js(`document.getElementById(${q(tabId)})?.getAttribute("aria-selected") === "true" && ${readyExpr}`)
      );
    },
    async openPageAuthDrawer(tab = 'bulk') {
      await this.clickWhenReady('#page-action-auth');
      await waitFor('主页授权分栏打开', () =>
        js('Boolean(document.getElementById("page-auth-tab-bulk"))')
      );
      if (tab !== 'bulk') {
        await this.switchPageAuthTab(tab);
      }
    },
    async openOpsDrawer() {
      await waitFor('左侧任务队列入口可见', () =>
        js('Boolean(document.getElementById("nav-task-queue"))')
      );
      const alreadyOpen = await js('Boolean(document.querySelector(\'#right-inspector-pane[data-inspector-mode="queue"]\'))');
      if (!alreadyOpen) {
        await this.click('#nav-task-queue');
      }
      await waitFor('任务队列分栏打开', () =>
        js('Boolean(document.querySelector(\'#right-inspector-pane[data-inspector-mode="queue"]\'))')
      );
    },
    async closeOpsDrawer() {
      const isOpen = await js('Boolean(document.getElementById("right-inspector-pane"))');
      if (isOpen) {
        await this.click('#inspector-close');
        await waitFor('右侧分栏关闭', () =>
          js('!document.getElementById("right-inspector-pane")')
        );
      }
    },
    opsRow(keywords) {
      return js(`[...document.querySelectorAll("#right-inspector-pane .ops-item-row")].some(r => ${keywords.map(w => `r.innerText.includes(${q(w)})`).join(' && ')})`);
    },
    inlineRow(keywords) {
      return js(`[...document.querySelectorAll("#right-inspector-pane .ops-item-row")].some(r => ${keywords.map(w => `r.innerText.includes(${q(w)})`).join(' && ')})`);
    },
    opsBatchStatus(title, expectedStatus) {
      return js(`[...document.querySelectorAll("#right-inspector-pane .ops-batch-card")].some(card => {
        const cardTitle = card.querySelector(".ops-batch-title")?.innerText?.trim() ?? "";
        const badge = card.querySelector(".ops-batch-head .ops-badge")?.innerText?.trim() ?? "";
        return cardTitle === ${q(title)} && badge === ${q(expectedStatus)};
      })`);
    },
    opsBatchCardStatus(title, keyword, expectedStatus) {
      return js(`[...document.querySelectorAll("#right-inspector-pane .ops-batch-card")].some(card => {
        const cardTitle = card.querySelector(".ops-batch-title")?.innerText?.trim() ?? "";
        const badge = card.querySelector(".ops-batch-head .ops-badge")?.innerText?.trim() ?? "";
        return cardTitle === ${q(title)} && (card.innerText ?? "").includes(${q(keyword)}) && badge === ${q(expectedStatus)};
      })`);
    },
    async readDiagnosticsJson() {
      await js(`(() => {
        window.__copiedDiagnostics = '';
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async text => {
              window.__copiedDiagnostics = String(text ?? '');
            }
          },
          configurable: true
        });
      })()`);
      await this.clickWhenReady('#copy-diagnostics');
      return waitFor('复制排障日志 JSON', () =>
        js(`(() => {
          const status = document.getElementById('copy-diagnostics-status')?.innerText?.trim() ?? '';
          const raw = window.__copiedDiagnostics || '';
          return status === '已复制' && raw ? raw : null;
        })()`)
      );
    }
  };
}
