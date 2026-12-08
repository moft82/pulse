import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Family } from "../../../shared/model";
import type { TimeExportFormat, TimeRangePreset } from "../../../shared/time-model";
import type { DashboardSnapshot, PulseController } from "./controller";

type WebviewMessage =
  | { type: "ready" }
  | { type: "refreshAll" }
  | { type: "refreshAccount"; accountId: string }
  | { type: "setActive"; family: Family; accountId: string }
  | { type: "pinWorkspace"; accountId: string }
  | { type: "openTerminal"; family: Family }
  | { type: "copyDigest"; preset: "today" | "7d" }
  | { type: "exportReport"; format: TimeExportFormat }
  | { type: "setFilter"; preset: TimeRangePreset; family: Family | "all" }
  | { type: "testOpenCodex" }
  | { type: "openWebDashboard" };

export class PulseDashboardViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = "pulse.dashboard";
  private view: vscode.WebviewView | null = null;

  constructor(private readonly controller: PulseController) {
    this.controller.onDidChange(() => {
      void this.pushSnapshot();
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.buildHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg: WebviewMessage) => {
      void this.handleMessage(msg);
    });

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) this.view = null;
    });
  }

  private async handleMessage(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case "ready":
        await this.pushSnapshot();
        break;
      case "refreshAll":
        await this.controller.refreshQuotas({ manual: false });
        break;
      case "refreshAccount":
        await this.controller.refreshQuotas({ manual: true, accountId: msg.accountId });
        break;
      case "setActive":
        await this.controller.setActiveAccount(msg.family, msg.accountId);
        break;
      case "pinWorkspace":
        await this.controller.pinCurrentWorkspace(msg.accountId);
        break;
      case "openTerminal":
        await this.controller.openTerminalWithActiveAccount(msg.family);
        break;
      case "copyDigest":
        await this.controller.copyDigest(msg.preset);
        break;
      case "exportReport":
        await this.controller.exportReport(msg.format);
        break;
      case "setFilter":
        await this.controller.setReportFilter(msg.preset, msg.family);
        break;
      case "testOpenCodex":
        await this.controller.testOpenCodexGateway();
        break;
      case "openWebDashboard":
        await this.controller.openWebDashboard();
        break;
    }
  }

  async pushSnapshot(): Promise<void> {
    if (!this.view) return;
    const snapshot: DashboardSnapshot = await this.controller.buildSnapshot();
    void this.view.webview.postMessage({ type: "snapshot", data: snapshot });
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("hex");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pulse AI</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background, #0f172a);
      --card: var(--vscode-editor-background, #1e293b);
      --fg: var(--vscode-foreground, #e2e8f0);
      --muted: var(--vscode-descriptionForeground, #94a3b8);
      --border: var(--vscode-panel-border, rgba(148,163,184,0.2));
      --accent: var(--vscode-button-background, #38bdf8);
      --accent-fg: var(--vscode-button-foreground, #ffffff);
      --ok: var(--vscode-charts-green, #22c55e);
      --warn: var(--vscode-charts-yellow, #f59e0b);
      --danger: var(--vscode-charts-red, #ef4444);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 12px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--vscode-font-family, system-ui, sans-serif);
      font-size: 12px;
      line-height: 1.45;
    }
    .num { font-variant-numeric: tabular-nums; }
    .stack { display: flex; flex-direction: column; gap: 10px; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
    .tabs {
      display: flex;
      gap: 3px;
      padding: 3px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--card);
    }
    .tab {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--muted);
      padding: 5px 8px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 11px;
      font-weight: 600;
    }
    .tab.active { background: var(--accent); color: var(--accent-fg); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .kpi-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .kpi-val { font-size: 17px; font-weight: 700; }
    .muted { color: var(--muted); font-size: 11px; }
    .title { font-size: 13px; font-weight: 700; }
    .strong { font-weight: 600; }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .badge.ok { border-color: var(--ok); color: var(--ok); }
    .badge.warn { border-color: var(--warn); color: var(--warn); }
    .badge.danger { border-color: var(--danger); color: var(--danger); }
    .badge.accent { border-color: var(--accent); color: var(--accent); }
    .bar-track { height: 5px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); }
    button.btn {
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    button.btn.primary { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
    button.btn:hover { opacity: 0.85; }
    .divider { border-top: 1px solid var(--border); padding-top: 8px; }
  </style>
</head>
<body>
  <div id="root" class="stack"><div class="muted">Loading Pulse AI…</div></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let snap = null;
    let activeTab = "overview";

    const I18N = {
      en: {
        overview: "Overview",
        time: "Time",
        accounts: "Accounts",
        todayWall: "Today Wall-Clock",
        todayActive: "Today Active AI",
        standup: "Standup Digest",
        copyToday: "Copy Daily",
        copyWeek: "Copy 7d",
        providers: "Provider Quotas",
        todayProjects: "Today's Projects",
        models: "Model Efficiency",
        noTurns: "No recorded turns yet.",
        refresh: "Refresh",
        use: "Use",
        active: "Active",
        terminal: "Terminal",
        pin: "Pin Folder",
        manualOnly: "Manual only",
        contextOnly: "Context only",
        export: "Export",
        ocxCard: "OpenCodex Gateway & Telemetry",
        ocxTest: "Test & Load Models",
        ocxNoData: "No ~/.opencodex/usage.jsonl or gateway usage yet.",
        ocxTokens: "Tokens",
        ocxCache: "Cache hit",
        ocxTtft: "TTFT",
        ocxModels: "Models",
        ocxLocal: "Local ocx",
        ocxGateway: "Gateway",
        openWeb: "Full Web ↗",
        apiCostCard: "Tokens & Est. API Cost",
        todayCost: "Today Cost",
        weekCost: "7d Est. Cost",
        cacheSaved: "Cache saved",
        codingCard: "Editor Coding (Keyboard)",
        combinedTotal: "Combined Total",
        topLangs: "Languages",
      },
      ko: {
        overview: "오늘 현황",
        time: "시간·효율",
        accounts: "계정",
        todayWall: "오늘 체류시간",
        todayActive: "오늘 AI 합계",
        standup: "회고 요약 복사",
        copyToday: "오늘 회고",
        copyWeek: "7일 회고",
        providers: "프로바이더 쿼터",
        todayProjects: "오늘 프로젝트",
        models: "모델별 효율 비교",
        noTurns: "기록된 AI 턴이 아직 없습니다.",
        refresh: "새로고침",
        use: "사용",
        active: "사용 중",
        terminal: "터미널",
        pin: "폴더 고정",
        manualOnly: "수동 조회",
        contextOnly: "컨텍스트 분리",
        export: "내보내기",
        ocxCard: "OpenCodex 게이트웨이 · 텔레메트리",
        ocxTest: "연결 테스트 · 모델 조회",
        ocxNoData: "~/.opencodex/usage.jsonl 또는 원격 사용 기록이 아직 없습니다.",
        ocxTokens: "토큰",
        ocxCache: "캐시 히트",
        ocxTtft: "TTFT",
        ocxModels: "모델",
        ocxLocal: "로컬 ocx",
        ocxGateway: "게이트웨이",
        openWeb: "전체 웹 대시보드 ↗",
        apiCostCard: "토큰 · 예상 API 비용",
        todayCost: "오늘 예상 비용",
        weekCost: "7일 예상 비용",
        cacheSaved: "캐시 절감",
        codingCard: "키보드·에디터 코딩",
        combinedTotal: "통합 작업시간",
        topLangs: "사용 언어",
      },
      ja: {
        overview: "今日の概要",
        time: "時間・効率",
        accounts: "アカウント",
        todayWall: "今日の滞在時間",
        todayActive: "今日のAI合計",
        standup: "要約コピー",
        copyToday: "今日の要約",
        copyWeek: "7日間要約",
        providers: "プロバイダークォータ",
        todayProjects: "今日のプロジェクト",
        models: "モデル効率比較",
        noTurns: "記録されたAIターンはまだありません。",
        refresh: "更新",
        use: "切替",
        active: "使用中",
        terminal: "ターミナル",
        pin: "フォルダ固定",
        manualOnly: "手動更新",
        contextOnly: "分離専用",
        export: "出力",
        ocxCard: "OpenCodex ゲートウェイ・テレメトリ",
        ocxTest: "接続テスト・モデル取得",
        ocxNoData: "~/.opencodex/usage.jsonl またはゲートウェイ履歴がまだありません。",
        ocxTokens: "トークン",
        ocxCache: "キャッシュ率",
        ocxTtft: "TTFT",
        ocxModels: "モデル",
        ocxLocal: "ローカル ocx",
        ocxGateway: "ゲートウェイ",
        openWeb: "フルWeb ↗",
        apiCostCard: "トークン・推定APIコスト",
        todayCost: "今日の推定",
        weekCost: "7日間推定",
        cacheSaved: "キャッシュ節約",
        codingCard: "キーボード・実装時間",
        combinedTotal: "統合実働時間",
        topLangs: "言語別",
      },
      zh: {
        overview: "今日概览",
        time: "时间与效率",
        accounts: "账号",
        todayWall: "今日项目耗时",
        todayActive: "今日AI总计",
        standup: "复制摘要",
        copyToday: "今日摘要",
        copyWeek: "7日摘要",
        providers: "提供商配额",
        todayProjects: "今日项目",
        models: "模型效率对比",
        noTurns: "暂无记录的AI轮次。",
        refresh: "刷新",
        use: "切换",
        active: "使用中",
        terminal: "终端",
        pin: "绑定目录",
        manualOnly: "手动刷新",
        contextOnly: "仅隔离",
        export: "导出",
        ocxCard: "OpenCodex 网关与遥测",
        ocxTest: "测试连接并获取模型",
        ocxNoData: "暂无 ~/.opencodex/usage.jsonl 或网关用量数据。",
        ocxTokens: "Token",
        ocxCache: "缓存命中",
        ocxTtft: "TTFT",
        ocxModels: "模型",
        ocxLocal: "本地 ocx",
        ocxGateway: "网关",
        openWeb: "完整网页版 ↗",
        apiCostCard: "Token 与预估 API 费用",
        todayCost: "今日预估",
        weekCost: "7日预估",
        cacheSaved: "缓存节省",
        codingCard: "键盘与编辑器编码",
        combinedTotal: "合并总工时",
        topLangs: "语言分布",
      },
    };

    const LABELS = { claude: "Claude", codex: "Codex", agy: "Antigravity", grok: "Grok" };

    function esc(str) {
      return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function fmtMs(ms) {
      if (!ms || ms < 1000) return "0s";
      const s = Math.round(ms / 1000);
      if (s < 60) return s + "s";
      const m = Math.floor(s / 60);
      if (m < 60) return m + "m";
      return Math.floor(m / 60) + "h " + (m % 60) + "m";
    }

    function fmtTok(n) {
      if (!n || n <= 0) return "0";
      if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
      if (n >= 1000) return (n / 1000).toFixed(1) + "K";
      return String(Math.round(n));
    }

    function fmtUsd(usd) {
      if (!usd || usd <= 0) return "$0.00";
      if (usd < 0.01) return "<$0.01";
      return "$" + usd.toFixed(2);
    }

    function peakWindow(usage) {
      if (!usage || !usage.windows || !usage.windows.length) return null;
      return usage.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
    }

    function barColor(pct) {
      return pct >= 90 ? "var(--danger)" : pct >= 70 ? "var(--warn)" : "var(--ok)";
    }

    function render() {
      const root = document.getElementById("root");
      if (!snap) return;
      const t = I18N[snap.locale] || I18N.en;
      const isOC = snap.operatingMode === "opencodex";
      if (isOC && activeTab === "accounts") activeTab = "overview";

      let body = "";
      body += '<div class="row">';
      body += isOC ? '<span class="badge warn">OpenCodex Mode (Telemetry Only)</span>' : '<span></span>';
      body += '<button class="btn" data-action="openWebDashboard">' + t.openWeb + '</button>';
      body += '</div>';
      if (activeTab === "overview") {
        const r = snap.todayReport;
        const w = snap.weekReport;
        const maxP = Math.max(1, ...r.projects.map((p) => p.wallClockMs));

        body += '<div class="kpi-grid">';
        body += '<div class="card"><div class="muted">' + t.todayWall + '</div><div class="kpi-val num">' + fmtMs(r.totals.wallClockMs) + '</div><div class="muted num">' + r.totals.projectCount + ' proj</div></div>';
        body += '<div class="card"><div class="muted">' + t.todayActive + '</div><div class="kpi-val num">' + fmtMs(r.totals.activeTurnMs) + '</div><div class="muted num">' + r.totals.turnCount + ' turns</div></div>';
        body += '</div>';

        body += '<div class="card"><div class="row"><span class="strong">' + t.standup + '</span><div class="row">';
        body += '<button class="btn primary" data-action="copyDigest" data-preset="today">' + t.copyToday + '</button>';
        body += '<button class="btn" data-action="copyDigest" data-preset="7d">' + t.copyWeek + '</button>';
        body += '</div></div></div>';

        if ((r.totals.codingMs || 0) > 0 || (w.totals.codingMs || 0) > 0) {
          body += '<div class="card"><div class="title">' + t.codingCard + '</div>';
          body += '<div class="kpi-grid">';
          body += '<div><div class="muted">' + t.codingCard + '</div><div class="kpi-val num">' + fmtMs(r.totals.codingMs) + '</div><div class="muted num">7d ' + fmtMs(w.totals.codingMs) + '</div></div>';
          body += '<div><div class="muted">' + t.combinedTotal + '</div><div class="kpi-val num">' + fmtMs(r.totals.totalWorkMs) + '</div><div class="muted num">7d ' + fmtMs(w.totals.totalWorkMs) + '</div></div>';
          body += '</div>';
          if (w.byLanguage && w.byLanguage.length) {
            body += '<div class="muted">' + t.topLangs + ': ' + w.byLanguage.slice(0, 4).map((l) => '<span class="badge">' + esc(l.language) + ' ' + fmtMs(l.codingMs) + '</span>').join(' ') + '</div>';
          }
          body += '</div>';
        }

        if ((r.totals.totalTokens || 0) > 0 || (w.totals.totalTokens || 0) > 0) {
          body += '<div class="card"><div class="title">' + t.apiCostCard + '</div>';
          body += '<div class="kpi-grid">';
          body += '<div><div class="muted">' + t.todayCost + '</div><div class="kpi-val num">' + fmtUsd(r.totals.estimatedCostUsd) + '</div><div class="muted num">' + fmtTok(r.totals.totalTokens) + ' tok</div></div>';
          body += '<div><div class="muted">' + t.weekCost + '</div><div class="kpi-val num">' + fmtUsd(w.totals.estimatedCostUsd) + '</div><div class="muted num">' + fmtTok(w.totals.totalTokens) + ' · ' + t.cacheSaved + ' ' + fmtUsd(w.totals.cacheSavingsUsd) + '</div></div>';
          body += '</div></div>';
        }

        const ocx = snap.openCodex;
        const ocxTel = ocx ? ocx.telemetry : null;
        if (isOC || (ocxTel && ocxTel.requests > 0)) {
          const stBadge = ocx && ocx.status
            ? '<span class="badge ' + (ocx.status.ok ? 'ok' : 'danger') + '">' + esc(ocx.status.message) + '</span>'
            : '<span class="badge accent">' + (ocxTel && ocxTel.source === "gateway-api" ? t.ocxGateway : t.ocxLocal) + '</span>';
          body += '<div class="card"><div class="row"><span class="title">' + t.ocxCard + ' ' + stBadge + '</span>';
          body += '<button class="btn" data-action="testOpenCodex">' + t.ocxTest + '</button></div>';
          if (ocx && ocx.url) {
            body += '<div class="muted">' + esc(ocx.url) + '</div>';
          }
          if (ocxTel && ocxTel.requests > 0) {
            body += '<div class="row num"><span class="muted">' + t.ocxTokens + ': <strong>' + fmtTok(ocxTel.totalTokens) + '</strong> (' + ocxTel.requests + ' req)</span>';
            if (ocxTel.cacheHitRatePct !== null) body += '<span class="muted">' + t.ocxCache + ': <strong>' + ocxTel.cacheHitRatePct + '%</strong></span>';
            if (ocxTel.avgTtftMs !== null) body += '<span class="muted">' + t.ocxTtft + ': <strong>' + ocxTel.avgTtftMs + 'ms</strong></span>';
            if (ocxTel.estimatedCostUsd !== null) body += '<span class="muted">~$' + ocxTel.estimatedCostUsd.toFixed(2) + '</span>';
            body += '</div>';
            if (ocxTel.providers && ocxTel.providers.length) {
              for (const p of ocxTel.providers) {
                body += '<div class="row"><span><span class="badge ok">' + esc(p.provider) + '</span>' + (p.sharePct !== null ? ' <span class="muted num">' + p.sharePct + '%</span>' : '') + '</span>';
                body += '<span class="num muted">' + fmtTok(p.totalTokens) + ' · ' + p.requests + ' req' + (p.cacheHitRatePct !== null ? ' · ' + p.cacheHitRatePct + '%' : '') + (p.estimatedCostUsd !== null ? ' · ~' + fmtUsd(p.estimatedCostUsd) : '') + '</span></div>';
              }
            }
            for (const m of ocxTel.models.slice(0, 4)) {
              body += '<div class="row"><span><span class="badge accent">' + esc(m.provider) + '</span> ' + esc(m.model) + '</span>';
              body += '<span class="num muted">' + fmtTok(m.totalTokens) + ' · ' + m.requests + (m.cacheHitRatePct !== null ? ' · ' + m.cacheHitRatePct + '%' : '') + '</span></div>';
            }
          } else {
            body += '<div class="muted">' + t.ocxNoData + '</div>';
          }
          if (ocx && ocx.models && ocx.models.length) {
            body += '<div class="muted">' + t.ocxModels + ' (' + ocx.models.length + '): ' + ocx.models.slice(0, 8).map((m) => '<span class="badge">' + esc(m.id) + '</span>').join(' ') + '</div>';
          }
          body += '</div>';
        }

        if (!isOC) {
          body += '<div class="card"><div class="row"><span class="title">' + t.providers + '</span><button class="btn" data-action="refreshAll">' + t.refresh + '</button></div>';
          for (const fam of ["claude", "codex", "agy", "grok"]) {
            const activeId = snap.state.activeByFamily[fam];
            const acc = snap.state.accounts.find((a) => a.id === activeId) || snap.state.accounts.find((a) => a.family === fam);
            if (!acc) continue;
            const u = snap.usage[acc.id];
            const pk = peakWindow(u);
            const pct = pk ? Math.round(pk.usedPercent) : null;
            body += '<div><div class="row"><span class="strong">' + LABELS[fam] + ' · ' + esc(acc.label) + '</span><span class="muted num">' + (pct !== null ? pct + '%' : (fam === "agy" ? t.manualOnly : '-')) + '</span></div>';
            if (pct !== null) {
              body += '<div class="bar-track" style="margin-top:4px"><div class="bar-fill" style="width:' + Math.min(100, pct) + '%;background:' + barColor(pct) + '"></div></div>';
            }
            body += '</div>';
          }
          body += '</div>';
        } else {
          const agyAcc = snap.state.accounts.find((a) => a.family === "agy");
          if (agyAcc) {
            const u = snap.usage[agyAcc.id];
            body += '<div class="card"><div class="row"><span class="title">Antigravity (agy) <span class="badge warn">' + t.manualOnly + '</span></span>';
            body += '<button class="btn primary" data-action="refreshAccount" data-id="' + esc(agyAcc.id) + '">' + t.refresh + '</button></div>';
            if (u && u.windows && u.windows.length) {
              for (const win of u.windows) {
                const wp = Math.round(win.usedPercent);
                body += '<div><div class="row"><span class="strong">' + esc(win.label) + '</span><span class="muted num">' + wp + '%</span></div>';
                body += '<div class="bar-track" style="margin-top:4px"><div class="bar-fill" style="width:' + Math.min(100, wp) + '%;background:' + barColor(wp) + '"></div></div></div>';
              }
            } else if (u && u.error) {
              body += '<div class="muted">' + esc(u.error) + '</div>';
            } else {
              body += '<div class="muted">' + t.manualOnly + '</div>';
            }
            body += '</div>';
          }
        }

        body += '<div class="card"><div class="title">' + t.todayProjects + '</div>';
        if (!r.projects.length) {
          body += '<div class="muted">' + t.noTurns + '</div>';
        } else {
          for (const p of r.projects.slice(0, 5)) {
            body += '<div><div class="row"><span class="strong">' + esc(p.projectName) + '</span><span class="muted num">' + fmtMs(p.wallClockMs) + ' · ' + p.turnCount + ((p.totalTokens || 0) > 0 ? ' · ' + fmtUsd(p.estimatedCostUsd) : '') + '</span></div>';
            body += '<div class="bar-track" style="margin-top:4px"><div class="bar-fill" style="width:' + Math.round((p.wallClockMs / maxP) * 100) + '%"></div></div></div>';
          }
        }
        body += '</div>';

        if (w.byModel.length) {
          body += '<div class="card"><div class="title">' + t.models + ' (7d)</div>';
          for (const m of w.byModel.slice(0, 5)) {
            const tone = m.successRatePct >= 95 ? "ok" : m.successRatePct >= 80 ? "warn" : "danger";
            body += '<div class="row"><span><span class="badge accent">' + LABELS[m.family] + '</span> ' + esc(m.model) + '</span>';
            body += '<span class="num muted">' + fmtMs(m.avgTurnMs) + ((m.totalTokens || 0) > 0 ? ' · ' + fmtUsd(m.estimatedCostUsd) : '') + ' <span class="badge ' + tone + '">' + m.successRatePct + '%</span></span></div>';
          }
          body += '</div>';
        }
      } else if (activeTab === "time") {
        const rep = snap.activeReport;
        const maxP = Math.max(1, ...rep.projects.map((p) => p.wallClockMs));
        body += '<div class="card"><div class="row">';
        for (const p of ["today", "7d", "30d", "month", "all"]) {
          body += '<button class="btn ' + (snap.reportPreset === p ? 'primary' : '') + '" data-action="setPreset" data-preset="' + p + '">' + p + '</button>';
        }
        body += '</div><div class="row divider"><span class="muted">' + t.export + '</span><div class="row">';
        body += '<button class="btn primary" data-action="exportReport" data-format="markdown">MD</button>';
        body += '<button class="btn" data-action="exportReport" data-format="csv">CSV</button>';
        body += '<button class="btn" data-action="exportReport" data-format="json">JSON</button>';
        body += '</div></div></div>';

        if ((rep.totals.codingMs || 0) > 0) {
          body += '<div class="card"><div class="row"><span class="title">' + t.codingCard + '</span><span class="badge accent num">' + t.combinedTotal + ' ' + fmtMs(rep.totals.totalWorkMs) + '</span></div>';
          body += '<div class="row num muted"><span>' + t.codingCard + ': ' + fmtMs(rep.totals.codingMs) + '</span><span>AI: ' + fmtMs(rep.totals.wallClockMs) + '</span></div>';
          if (rep.byLanguage && rep.byLanguage.length) {
            body += '<div class="muted">' + rep.byLanguage.slice(0, 5).map((l) => '<span class="badge">' + esc(l.language) + ' ' + fmtMs(l.codingMs) + '</span>').join(' ') + '</div>';
          }
          body += '</div>';
        }

        if ((rep.totals.totalTokens || 0) > 0) {
          body += '<div class="card"><div class="row"><span class="title">' + t.apiCostCard + '</span><span class="badge accent num">~' + fmtUsd(rep.totals.estimatedCostUsd) + '</span></div>';
          body += '<div class="row num muted"><span>' + fmtTok(rep.totals.totalTokens) + ' tok</span><span>' + t.cacheSaved + ': ' + fmtUsd(rep.totals.cacheSavingsUsd) + '</span></div></div>';
        }

        if (rep.byModel.length) {
          body += '<div class="card"><div class="title">' + t.models + '</div>';
          for (const m of rep.byModel) {
            const tone = m.successRatePct >= 95 ? "ok" : m.successRatePct >= 80 ? "warn" : "danger";
            body += '<div class="row"><span><span class="badge accent">' + LABELS[m.family] + '</span> ' + esc(m.model) + '</span>';
            body += '<span class="num muted">' + fmtMs(m.activeTurnMs) + ' · avg ' + fmtMs(m.avgTurnMs) + ' (' + m.turnCount + ')' + ((m.totalTokens || 0) > 0 ? ' · ' + fmtTok(m.totalTokens) + ' · ~' + fmtUsd(m.estimatedCostUsd) : '') + ' <span class="badge ' + tone + '">' + m.successRatePct + '%</span></span></div>';
          }
          body += '</div>';
        }

        body += '<div class="card"><div class="title">' + t.todayProjects + '</div>';
        if (!rep.projects.length) {
          body += '<div class="muted">' + t.noTurns + '</div>';
        } else {
          for (const p of rep.projects) {
            body += '<div><div class="row"><span class="strong">' + esc(p.projectName) + '</span><span class="muted num">' + fmtMs(p.wallClockMs) + ' / AI ' + fmtMs(p.activeTurnMs) + ' (' + p.turnCount + ')' + ((p.totalTokens || 0) > 0 ? ' · ' + fmtTok(p.totalTokens) + ' · ~' + fmtUsd(p.estimatedCostUsd) : '') + '</span></div>';
            body += '<div class="bar-track" style="margin-top:4px"><div class="bar-fill" style="width:' + Math.round((p.wallClockMs / maxP) * 100) + '%"></div></div></div>';
          }
        }
        body += '</div>';
      } else {
        for (const fam of ["claude", "codex", "agy", "grok"]) {
          const list = snap.state.accounts.filter((a) => a.family === fam);
          const activeId = snap.state.activeByFamily[fam];
          body += '<div class="card"><div class="row"><span class="title">' + LABELS[fam] + '</span><div class="row">';
          if (fam === "agy") body += '<span class="badge warn">' + t.manualOnly + '</span>';
          if (fam === "grok") body += '<span class="badge warn">' + t.contextOnly + '</span>';
          body += '<button class="btn" data-action="openTerminal" data-family="' + fam + '">' + t.terminal + '</button></div></div>';

          for (const acc of list) {
            const u = snap.usage[acc.id];
            const isAct = activeId === acc.id;
            body += '<div class="divider"><div class="row"><span class="strong">' + esc(acc.label) + (isAct ? ' <span class="badge ok">' + t.active + '</span>' : '') + '</span><div class="row">';
            if (!isAct && fam !== "agy") {
              body += '<button class="btn primary" data-action="setActive" data-family="' + fam + '" data-id="' + esc(acc.id) + '">' + t.use + '</button>';
            }
            if (fam !== "agy" && snap.workspacePath) {
              body += '<button class="btn" data-action="pinWorkspace" data-id="' + esc(acc.id) + '">' + t.pin + '</button>';
            }
            body += '<button class="btn" data-action="refreshAccount" data-id="' + esc(acc.id) + '">' + t.refresh + '</button>';
            body += '</div></div>';
            if (u && u.windows && u.windows.length) {
              for (const win of u.windows.slice(0, 2)) {
                body += '<div style="margin-top:5px"><div class="row"><span class="muted">' + esc(win.label) + '</span><span class="muted num">' + Math.round(win.usedPercent) + '%</span></div>';
                body += '<div class="bar-track" style="margin-top:2px"><div class="bar-fill" style="width:' + Math.min(100, win.usedPercent) + '%;background:' + barColor(win.usedPercent) + '"></div></div></div>';
              }
            } else if (u && u.error) {
              body += '<div class="muted" style="margin-top:4px">' + esc(u.error) + '</div>';
            }
            body += '</div>';
          }
          body += '</div>';
        }
      }

      root.innerHTML =
        '<div class="tabs">' +
        '<button class="tab ' + (activeTab === "overview" ? "active" : "") + '" data-tab="overview">' + t.overview + '</button>' +
        '<button class="tab ' + (activeTab === "time" ? "active" : "") + '" data-tab="time">' + t.time + '</button>' +
        (isOC ? '' : '<button class="tab ' + (activeTab === "accounts" ? "active" : "") + '" data-tab="accounts">' + t.accounts + '</button>') +
        '</div>' + body;
    }

    document.addEventListener("click", (e) => {
      const target = e.target.closest("button");
      if (!target) return;
      if (target.dataset.tab) {
        activeTab = target.dataset.tab;
        render();
        return;
      }
      const act = target.dataset.action;
      if (act === "refreshAll") vscode.postMessage({ type: "refreshAll" });
      else if (act === "refreshAccount") vscode.postMessage({ type: "refreshAccount", accountId: target.dataset.id });
      else if (act === "setActive") vscode.postMessage({ type: "setActive", family: target.dataset.family, accountId: target.dataset.id });
      else if (act === "pinWorkspace") vscode.postMessage({ type: "pinWorkspace", accountId: target.dataset.id });
      else if (act === "openTerminal") vscode.postMessage({ type: "openTerminal", family: target.dataset.family });
      else if (act === "copyDigest") vscode.postMessage({ type: "copyDigest", preset: target.dataset.preset });
      else if (act === "exportReport") vscode.postMessage({ type: "exportReport", format: target.dataset.format });
      else if (act === "setPreset") vscode.postMessage({ type: "setFilter", preset: target.dataset.preset, family: snap ? snap.reportFamily : "all" });
      else if (act === "testOpenCodex") vscode.postMessage({ type: "testOpenCodex" });
      else if (act === "openWebDashboard") vscode.postMessage({ type: "openWebDashboard" });
    });

    window.addEventListener("message", (event) => {
      if (event.data && event.data.type === "snapshot") {
        snap = event.data.data;
        render();
      }
    });

    vscode.postMessage({ type: "ready" });
  </script>
</body>
</html>`;
  }
}
