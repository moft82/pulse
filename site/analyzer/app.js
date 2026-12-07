import {
  anonymizeReport,
  aggregateTimeReport,
  FAMILY_LABEL,
  formatDurationMs,
  formatStandupDigest,
  formatTimeCsv,
  formatTimeJson,
  formatTimeMarkdown,
  formatTokensCompact,
  formatUsd,
  generateSampleEditorRecords,
  generateSampleRecords,
  normalizeOpenCodexUrl,
  parseAnyJsonl,
  parseOpenCodexModelsResponse,
  parseOpenCodexUsageReportJson,
  summarizeOpenCodexEntries,
} from "./engine.js";

const I18N = {
  en: {
    pageTitle: "Pulse AI — Local AI Session Analyzer",
    navHome: "Home",
    navAnalyzer: "Web Analyzer",
    navLocalDashboard: "Local Dashboard",
    navPaseo: "Paseo Marketplace",
    navGitHub: "GitHub",
    privacyPill: "100% Browser-Local · 0 Bytes Uploaded · Works Offline",
    livePrivacyPill: "127.0.0.1 Loopback Server · Auto-Scanned Locally · 0 Bytes Uploaded",
    heroTitle: "Analyze Your Claude & Codex AI Time in Seconds",
    liveHeroTitle: "Your Local AI Developer Dashboard",
    heroSub: "Drop your local ~/.claude/projects or ~/.codex/sessions folder (or OpenCodex ~/.opencodex/usage.jsonl / Pulse ledger). Everything runs inside your browser with zero uploads.",
    liveHeroSub: "Automatically scanning local ~/.claude, ~/.codex, ~/.opencodex, Paseo, and VS Code session telemetry on this machine.",
    liveStatusLabel: "Live Local Daemon",
    liveBtnRefresh: "Refresh Now",
    liveBtnRefreshing: "Refreshing…",
    liveAutoPoll: "Auto-refresh 30s",
    liveToggleDrop: "Import Extra Files",
    liveHideDrop: "Hide Import Tools",
    liveUpdatedAt: "Updated {time}",
    liveGatewayConnected: "OpenCodex {url}",
    liveSrcClaude: "Claude {n} files",
    liveSrcCodex: "Codex {n} files",
    liveSrcLedger: "Ledger {n} files",
    liveSrcEditor: "Editor {n} files",
    liveSrcOcx: "ocx {n} req",
    liveBanner: "Live local mode · {turns} turns loaded automatically from your machine (0 bytes sent externally).",
    liveEmpty: "Connected to local Pulse server, but no Claude, Codex, OpenCodex, or Pulse session files were found yet. Run a CLI session or import files below.",
    liveFetchError: "Failed to refresh local snapshot: {error}",
    kpiSourceCli: "Live Local CLI",
    kpiSourceVscode: "VS Code Local",
    dropTitle: "Drop .jsonl / .json files or session folders here",
    dropHint: "Supports Claude Code (~/.claude/projects), Codex CLI / Extension (~/.codex/sessions), OpenCodex (~/.opencodex/usage.jsonl or ocx usage --json), and Pulse AI ledgers.",
    btnPickFolder: "Select Folder",
    btnPickFiles: "Select .jsonl / .json",
    btnSample: "Sample Demo",
    btnClear: "Clear",
    finderTip: "macOS Finder tip: press Cmd + Shift + . to view hidden folders like ~/.claude, ~/.codex, or ~/.opencodex",
    copyCmd: "Copy command",
    copied: "Copied!",
    sampleBanner: "Viewing built-in 30-day sample data. Drop your local ~/.claude/projects, ~/.codex/sessions, or ~/.opencodex folder above to inspect your real AI time.",
    localBanner: "Local mode · {files} file(s) scanned · {turns} turns loaded (0 bytes sent over network).",
    emptyLocal: "No turns found yet. Drop a Claude Code, Codex CLI, OpenCodex usage.jsonl, or Pulse JSONL file, or click Sample Demo.",
    ocxSummaryTitle: "OpenCodex (ocx): Connect Gateway API or Paste ocx usage --json",
    ocxSummaryBadge: "Opt-in · 0 network requests until clicked",
    ocxBtnFetch: "Fetch Models & Usage",
    ocxBtnPaste: "Analyze Pasted JSON",
    ocxCardTitle: "OpenCodex Gateway & Token Telemetry",
    ocxRequests: "Requests",
    ocxTokens: "Total Tokens",
    ocxCacheHit: "Prompt Cache Hit",
    ocxTtftCost: "Avg TTFT / Est. Cost",
    ocxModelsTitle: "Discovered /v1/models",
    ocxCorsHint: "Request blocked or failed (browser CORS / Mixed Content on HTTP LAN gateways). Run `ocx usage --range 30d --json` and paste the JSON below instead.",
    ocxConnectedOk: "Connected to OpenCodex gateway ({models} model(s)).",
    ocxPasteOk: "Parsed OpenCodex data cleanly.",
    ocxPasteErr: "Could not parse valid OpenCodex JSON or JSONL.",
    presets: { today: "Today", "7d": "7 Days", "30d": "30 Days", month: "This Month", all: "All Time" },
    allProviders: "All Providers",
    hideNames: "Hide project names",
    clearProjectFilter: "Filtered project: {name} ×",
    kpiWall: "Wall-Clock (dedup)",
    kpiWallSub: "{projects} project(s)",
    kpiActive: "Active AI (sum)",
    kpiActiveSub: "{turns} turns · {mult}× parallel",
    kpiReliability: "Model Reliability",
    kpiReliabilitySub: "avg {avg} · {wasted} wasted",
    kpiScope: "Scope & Source",
    kpiSourceSample: "Sample Demo",
    kpiSourceLocal: "Local Browser",
    kpiScopeSub: "{days} active day(s)",
    codingCardTitle: "Editor Keyboard & Combined Work Time",
    codingCardBadge: "Zero-Keystroke Privacy Telemetry",
    kpiCoding: "Editor Coding (Keyboard)",
    kpiCodingSub: "{events} activity events",
    kpiTotalWork: "Combined Work (dedup)",
    kpiTotalWorkSub: "AI + Keyboard union",
    kpiTopLang: "Top Language",
    kpiTopLangSub: "{count} language(s) active",
    kpiCodingShare: "Coding Share",
    kpiCodingShareSub: "{overlap} parallel w/ AI",
    costCardTitle: "Token Usage & Est. API Cost",
    costCardBadge: "API-Equivalent Pricing",
    kpiApiCost: "Est. API Cost",
    kpiApiCostSub: "{in} in · {out} out",
    kpiTotalTokens: "Total Tokens",
    kpiTotalTokensSub: "{read} read · {write} write",
    kpiCacheHit: "Prompt Cache Hit",
    kpiCacheSavings: "Saved by Cache",
    kpiCacheSavingsSub: "vs uncached input rate",
    chartTitle: "Daily Wall-Clock vs Active AI",
    chartLegendWall: "Wall-Clock (dedup)",
    chartLegendActive: "Active AI (sum)",
    chartLegendCoding: "Editor Coding",
    projectsTitle: "Projects",
    projectsHint: "Click a project to filter",
    modelsTitle: "Model Efficiency",
    digestTitle: "Standup Digest & Exports",
    btnCopyDigest: "Copy Digest",
    btnShareCard: "Download Share Card (PNG)",
    btnExportMd: "Markdown (.md)",
    btnExportCsvSum: "CSV Summary (.csv)",
    btnExportCsvRaw: "CSV Raw (.csv)",
    btnExportJson: "JSON (.json)",
    colProject: "Project",
    colWall: "Wall",
    colActive: "Active AI",
    colCoding: "Coding",
    colTurns: "Turns",
    colSuccess: "Success",
    colAvg: "Avg",
    noDataInRange: "No turns recorded in this filter.",
    convTitle: "Want automatic tracking every day + live provider quotas?",
    convSub: "Install Pulse AI locally as a Paseo plugin (with automatic multi-account failover) or standalone VS Code / Cursor / Windsurf extension.",
    convPaseo: "Install on Paseo Marketplace",
    convVscode: "Download VS Code / Cursor .vsix",
    parseError: "No valid Claude, Codex, or Pulse JSONL turns detected in the dropped files.",
  },
  ko: {
    pageTitle: "Pulse AI — 브라우저 로컬 AI 세션 분석기",
    navHome: "홈",
    navAnalyzer: "웹 분석기",
    navLocalDashboard: "로컬 대시보드",
    navPaseo: "Paseo 마켓",
    navGitHub: "GitHub",
    privacyPill: "100% 브라우저 로컬 처리 · 서버 전송 0바이트 · 오프라인 동작",
    livePrivacyPill: "127.0.0.1 로컬 서버 · PC 자동 스캔 · 외부 전송 0바이트",
    heroTitle: "Claude · Codex AI 작업 시간을 설치 없이 바로 분석하세요",
    liveHeroTitle: "내 PC 실시간 AI 작업 대시보드",
    heroSub: "로컬 ~/.claude/projects, ~/.codex/sessions 폴더 또는 OpenCodex (~/.opencodex/usage.jsonl / ocx usage --json)를 드롭하세요. 모든 계산은 브라우저 안에서만 실행됩니다.",
    liveHeroSub: "이 PC의 ~/.claude, ~/.codex, ~/.opencodex, Paseo·VS Code 장부를 자동으로 스캔해 실시간 시각화합니다.",
    liveStatusLabel: "로컬 실시간 데몬",
    liveBtnRefresh: "지금 새로고침",
    liveBtnRefreshing: "스캔 중…",
    liveAutoPoll: "30초 자동 갱신",
    liveToggleDrop: "추가 파일 가져오기",
    liveHideDrop: "파일 업로드 숨기기",
    liveUpdatedAt: "갱신 {time}",
    liveGatewayConnected: "OpenCodex {url}",
    liveSrcClaude: "Claude 파일 {n}개",
    liveSrcCodex: "Codex 파일 {n}개",
    liveSrcLedger: "장부 {n}개",
    liveSrcEditor: "에디터 {n}개",
    liveSrcOcx: "ocx {n}건",
    liveBanner: "로컬 실시간 대시보드 · 이 PC에서 총 {turns}턴을 자동 스캔했습니다 (외부 전송 0바이트).",
    liveEmpty: "로컬 Pulse 서버에 연결되었지만 아직 Claude·Codex·OpenCodex 세션 파일이 없습니다. CLI를 실행하거나 아래에서 파일을 직접 올려 보세요.",
    liveFetchError: "로컬 스냅샷을 불러오지 못했습니다: {error}",
    kpiSourceCli: "로컬 CLI 실시간",
    kpiSourceVscode: "VS Code 로컬",
    dropTitle: ".jsonl / .json 파일 또는 세션 폴더를 여기에 드래그하세요",
    dropHint: "Claude Code, Codex CLI·확장, OpenCodex (~/.opencodex/usage.jsonl · ocx usage --json), Pulse AI 장부를 자동 인식합니다.",
    btnPickFolder: "폴더 선택",
    btnPickFiles: ".jsonl / .json 선택",
    btnSample: "샘플 데모",
    btnClear: "초기화",
    finderTip: "macOS Finder 팁: Cmd + Shift + . 를 누르면 ~/.claude, ~/.codex, ~/.opencodex 숨김 폴더가 보입니다",
    copyCmd: "명령어 복사",
    copied: "복사됨!",
    sampleBanner: "현재 내장된 30일 샘플 데이터를 보고 있습니다. 위 영역에 로컬 ~/.claude/projects, ~/.codex/sessions, ~/.opencodex 폴더를 드롭하면 실제 기록을 바로 분석합니다.",
    localBanner: "로컬 분석 모드 · 파일 {files}개 스캔 · 총 {turns}턴 로드됨 (외부 전송 0바이트).",
    emptyLocal: "표시할 턴 기록이 없습니다. Claude/Codex/OpenCodex 로그를 올리거나 샘플 데모를 눌러 보세요.",
    ocxSummaryTitle: "OpenCodex (ocx): 게이트웨이 API 연결 또는 ocx usage --json 붙여넣기",
    ocxSummaryBadge: "선택 기능 · 버튼 클릭 전 네트워크 요청 0건",
    ocxBtnFetch: "모델·사용량 조회",
    ocxBtnPaste: "붙여넣은 JSON 분석",
    ocxCardTitle: "OpenCodex 게이트웨이 · 토큰 텔레메트리",
    ocxRequests: "요청 수",
    ocxTokens: "총 토큰",
    ocxCacheHit: "프롬프트 캐시 히트",
    ocxTtftCost: "평균 TTFT / 예상 비용",
    ocxModelsTitle: "조회된 /v1/models",
    ocxCorsHint: "게이트웨이 요청에 실패했습니다 (브라우저 CORS 또는 HTTPS→HTTP Mixed Content 제한). 아래에 `ocx usage --range 30d --json` 결과를 붙여넣어 분석하세요.",
    ocxConnectedOk: "OpenCodex 게이트웨이 연결 완료 (모델 {models}개).",
    ocxPasteOk: "OpenCodex 데이터를 성공적으로 분석했습니다.",
    ocxPasteErr: "유효한 OpenCodex JSON 또는 JSONL 형식을 찾지 못했습니다.",
    presets: { today: "오늘", "7d": "최근 7일", "30d": "최근 30일", month: "이번 달", all: "전체" },
    allProviders: "전체 프로바이더",
    hideNames: "프로젝트 이름 숨기기",
    clearProjectFilter: "선택된 프로젝트: {name} ×",
    kpiWall: "실제 체류시간 (중복 제거)",
    kpiWallSub: "프로젝트 {projects}개",
    kpiActive: "AI 가동시간 합계",
    kpiActiveSub: "{turns}턴 · 병렬 {mult}×",
    kpiReliability: "모델 성공률",
    kpiReliabilitySub: "평균 {avg} · 실패 낭비 {wasted}",
    kpiScope: "분석 범위 · 출처",
    kpiSourceSample: "샘플 데모",
    kpiSourceLocal: "로컬 파일",
    kpiScopeSub: "활동 {days}일",
    codingCardTitle: "에디터 키보드 코딩 · 통합 실작업시간",
    codingCardBadge: "키 내용 저장 안 함 · 프라이버시 보호",
    kpiCoding: "에디터 코딩 (키보드·입력)",
    kpiCodingSub: "활성 입력 이벤트 {events}회",
    kpiTotalWork: "AI + 코딩 통합시간 (중복제거)",
    kpiTotalWorkSub: "AI 턴과 에디터 코딩 합집합",
    kpiTopLang: "주력 언어",
    kpiTopLangSub: "활성 언어 {count}개",
    kpiCodingShare: "직접 코딩 비중",
    kpiCodingShareSub: "AI와 동시 작업 {overlap}",
    costCardTitle: "토큰 사용량 & API 환산 예상 비용",
    costCardBadge: "API 종량제 기준 추정",
    kpiApiCost: "예상 API 비용",
    kpiApiCostSub: "입력 {in} · 출력 {out}",
    kpiTotalTokens: "총 토큰 사용량",
    kpiTotalTokensSub: "캐시 읽기 {read} · 쓰기 {write}",
    kpiCacheHit: "프롬프트 캐시 적중률",
    kpiCacheSavings: "캐시 절감 비용",
    kpiCacheSavingsSub: "비캐시 일반 입력 대비",
    chartTitle: "일별 체류시간 vs AI 가동시간",
    chartLegendWall: "체류시간 (중복 제거)",
    chartLegendActive: "AI 합계",
    chartLegendCoding: "에디터 코딩",
    projectsTitle: "프로젝트별 투입 시간",
    projectsHint: "프로젝트를 클릭하면 필터링됩니다",
    modelsTitle: "모델별 효율 비교",
    digestTitle: "스탠드업 회고 & 내보내기",
    btnCopyDigest: "회고 복사",
    btnShareCard: "공유 카드 저장 (PNG)",
    btnExportMd: "Markdown (.md)",
    btnExportCsvSum: "CSV 요약 (.csv)",
    btnExportCsvRaw: "CSV 원본 (.csv)",
    btnExportJson: "JSON (.json)",
    colProject: "프로젝트",
    colWall: "체류",
    colActive: "AI 합계",
    colCoding: "코딩",
    colTurns: "턴",
    colSuccess: "성공률",
    colAvg: "평균",
    noDataInRange: "선택한 조건에 해당하는 턴이 없습니다.",
    convTitle: "매일 자동 추적과 실시간 쿼터 관리까지 원하시나요?",
    convSub: "Paseo 플러그인(자동 멀티계정 페일오버 포함) 또는 VS Code · Cursor · Windsurf 단독 확장을 무료로 설치할 수 있습니다.",
    convPaseo: "Paseo 마켓에서 설치",
    convVscode: "VS Code / Cursor .vsix 다운로드",
    parseError: "올린 파일에서 유효한 Claude, Codex 또는 Pulse JSONL 턴 기록을 찾지 못했습니다.",
  },
  ja: {
    pageTitle: "Pulse AI — ローカルAIセッション分析",
    navHome: "ホーム",
    navAnalyzer: "Webアナライザ",
    navLocalDashboard: "ローカルダッシュボード",
    navPaseo: "Paseoマーケット",
    navGitHub: "GitHub",
    privacyPill: "100%ブラウザ完結 · 送信0バイト · オフライン動作",
    livePrivacyPill: "127.0.0.1 ローカルサーバ · PC自動スキャン · 外部送信0バイト",
    heroTitle: "Claude・CodexのAI開発時間をブラウザだけで即座に分析",
    liveHeroTitle: "ローカル AI 開発ダッシュボード",
    heroSub: "ローカルの ~/.claude/projects、~/.codex/sessions、または OpenCodex (~/.opencodex/usage.jsonl) をドロップするだけ。データは外部へ送信されません。",
    liveHeroSub: "このPC内の ~/.claude、~/.codex、~/.opencodex、Paseo / VS Code 台帳を自動スキャンしてリアルタイム集計します。",
    liveStatusLabel: "ローカルリアルタイム",
    liveBtnRefresh: "今すぐ更新",
    liveBtnRefreshing: "更新中…",
    liveAutoPoll: "30秒自動更新",
    liveToggleDrop: "追加ファイル読込",
    liveHideDrop: "読込ツールを隠す",
    liveUpdatedAt: "更新 {time}",
    liveGatewayConnected: "OpenCodex {url}",
    liveSrcClaude: "Claude {n}件",
    liveSrcCodex: "Codex {n}件",
    liveSrcLedger: "台帳 {n}件",
    liveSrcEditor: "エディタ {n}件",
    liveSrcOcx: "ocx {n}件",
    liveBanner: "ローカルリアルタイムモード · PCから{turns}ターンを自動読み込みしました（外部送信0バイト）。",
    liveEmpty: "ローカル Pulse サーバに接続しましたが、まだ Claude / Codex / OpenCodex ログが見つかりません。セッション実行後に更新してください。",
    liveFetchError: "ローカルスナップショットの更新に失敗しました: {error}",
    kpiSourceCli: "ローカルCLI",
    kpiSourceVscode: "VS Codeローカル",
    dropTitle: ".jsonl / .json ファイルまたはフォルダをここにドロップ",
    dropHint: "Claude Code、Codex CLI/拡張、OpenCodex (usage.jsonl / ocx usage --json)、Pulse AI 台帳を自動判別します。",
    btnPickFolder: "フォルダ選択",
    btnPickFiles: ".jsonl / .json 選択",
    btnSample: "サンプルデモ",
    btnClear: "クリア",
    finderTip: "macOS Finder: Cmd + Shift + . で ~/.claude・~/.codex・~/.opencodex が表示されます",
    copyCmd: "コピー",
    copied: "コピー完了!",
    sampleBanner: "30日分のサンプルデータを表示中。上のエリアに ~/.claude/projects、~/.codex/sessions、~/.opencodex をドロップすると実際の履歴を分析します。",
    localBanner: "ローカルモード · {files}ファイルをスキャン · {turns}ターン読み込み完了（外部送信0バイト）。",
    emptyLocal: "ターン履歴がありません。JSONLファイルをドロップするか、サンプルデモをお試しください。",
    ocxSummaryTitle: "OpenCodex (ocx): ゲートウェイAPI接続 / ocx usage --json 貼り付け",
    ocxSummaryBadge: "任意機能 · クリックまで通信0回",
    ocxBtnFetch: "モデル・使用量を取得",
    ocxBtnPaste: "貼り付けたJSONを分析",
    ocxCardTitle: "OpenCodex ゲートウェイ・トークンテレメトリ",
    ocxRequests: "リクエスト数",
    ocxTokens: "合計トークン",
    ocxCacheHit: "キャッシュヒット率",
    ocxTtftCost: "平均 TTFT / 推定コスト",
    ocxModelsTitle: "取得済み /v1/models",
    ocxCorsHint: "接続に失敗しました（CORSまたはMixed Content制限の可能性）。`ocx usage --range 30d --json` の出力を下に貼り付けて分析できます。",
    ocxConnectedOk: "OpenCodex ゲートウェイに接続しました（{models}モデル）。",
    ocxPasteOk: "OpenCodex データを解析しました。",
    ocxPasteErr: "有効な OpenCodex JSON / JSONL が見つかりませんでした。",
    presets: { today: "今日", "7d": "7日間", "30d": "30日間", month: "今月", all: "全期間" },
    allProviders: "全プロバイダー",
    hideNames: "プロジェクト名を隠す",
    clearProjectFilter: "絞り込み: {name} ×",
    kpiWall: "実滞在時間 (重複除外)",
    kpiWallSub: "{projects} プロジェクト",
    kpiActive: "AI稼働合計",
    kpiActiveSub: "{turns}ターン · 並列 {mult}×",
    kpiReliability: "モデル成功率",
    kpiReliabilitySub: "平均 {avg} · 失敗ロス {wasted}",
    kpiScope: "対象範囲・ソース",
    kpiSourceSample: "サンプルデモ",
    kpiSourceLocal: "ローカル読込",
    kpiScopeSub: "稼働 {days}日",
    codingCardTitle: "エディタ入力 · 統合実作業時間",
    codingCardBadge: "キー内容非保存 · プライバシー保護",
    kpiCoding: "エディタ入力時間",
    kpiCodingSub: "入力イベント {events}件",
    kpiTotalWork: "AI+コード統合時間 (重複除外)",
    kpiTotalWorkSub: "AIターンとコード入力の和集合",
    kpiTopLang: "主要言語",
    kpiTopLangSub: "使用言語 {count}件",
    kpiCodingShare: "手動コード比率",
    kpiCodingShareSub: "AI並列作業 {overlap}",
    costCardTitle: "トークン使用量・API換算コスト",
    costCardBadge: "API従量課金換算",
    kpiApiCost: "推定APIコスト",
    kpiApiCostSub: "入力 {in} · 出力 {out}",
    kpiTotalTokens: "総トークン",
    kpiTotalTokensSub: "読込 {read} · 書込 {write}",
    kpiCacheHit: "キャッシュヒット率",
    kpiCacheSavings: "キャッシュ節約額",
    kpiCacheSavingsSub: "非キャッシュ単価比較",
    chartTitle: "日別 実滞在時間 vs AI稼働時間",
    chartLegendWall: "実滞在時間 (重複除外)",
    chartLegendActive: "AI稼働合計",
    chartLegendCoding: "エディタ入力",
    projectsTitle: "プロジェクト別内訳",
    projectsHint: "クリックで絞り込み",
    modelsTitle: "モデル効率比較",
    digestTitle: "日報ダイジェスト & エクスポート",
    btnCopyDigest: "日報をコピー",
    btnShareCard: "シェア画像を保存 (PNG)",
    btnExportMd: "Markdown (.md)",
    btnExportCsvSum: "CSV 集計 (.csv)",
    btnExportCsvRaw: "CSV 生データ (.csv)",
    btnExportJson: "JSON (.json)",
    colProject: "プロジェクト",
    colWall: "滞在",
    colActive: "AI合計",
    colCoding: "コード",
    colTurns: "ターン",
    colSuccess: "成功率",
    colAvg: "平均",
    noDataInRange: "条件に一致するターンがありません。",
    convTitle: "毎日の自動記録とリアルタイムクォータ管理も使ってみませんか？",
    convSub: "Paseo プラグイン（自動フェイルオーバー対応）または VS Code / Cursor / Windsurf 単体拡張を無料で導入できます。",
    convPaseo: "Paseo Marketplace で導入",
    convVscode: "VS Code / Cursor .vsix を入手",
    parseError: "有効な Claude / Codex / Pulse JSONL ターンが見つかりませんでした。",
  },
  zh: {
    pageTitle: "Pulse AI — 本地 AI 会话分析器",
    navHome: "首页",
    navAnalyzer: "Web 分析器",
    navLocalDashboard: "本地仪表盘",
    navPaseo: "Paseo 市场",
    navGitHub: "GitHub",
    privacyPill: "100% 浏览器本地处理 · 零上传 · 支持离线",
    livePrivacyPill: "127.0.0.1 本地服务 · 本机自动扫描 · 零外部上传",
    heroTitle: "无需安装，秒级分析你的 Claude 与 Codex AI 开发耗时",
    liveHeroTitle: "本机实时 AI 开发仪表盘",
    heroSub: "将本地 ~/.claude/projects、~/.codex/sessions 或 OpenCodex (~/.opencodex/usage.jsonl) 拖入页面即可生成报表。所有解析完全在浏览器本地完成。",
    liveHeroSub: "自动扫描本机 ~/.claude、~/.codex、~/.opencodex 以及 Paseo / VS Code 记录并实时统计。",
    liveStatusLabel: "本地实时守护",
    liveBtnRefresh: "立即刷新",
    liveBtnRefreshing: "扫描中…",
    liveAutoPoll: "30秒自动刷新",
    liveToggleDrop: "导入额外文件",
    liveHideDrop: "隐藏导入面板",
    liveUpdatedAt: "更新于 {time}",
    liveGatewayConnected: "OpenCodex {url}",
    liveSrcClaude: "Claude {n} 个文件",
    liveSrcCodex: "Codex {n} 个文件",
    liveSrcLedger: "账本 {n} 个",
    liveSrcEditor: "编辑器 {n} 个",
    liveSrcOcx: "ocx {n} 次",
    liveBanner: "本地实时模式 · 已从本机自动加载 {turns} 条轮次（零外部网络上传）。",
    liveEmpty: "已连接本地 Pulse 服务，但暂未发现 Claude、Codex 或 OpenCodex 会话日志。",
    liveFetchError: "刷新本地快照失败: {error}",
    kpiSourceCli: "本地 CLI 实时",
    kpiSourceVscode: "VS Code 本地",
    dropTitle: "拖放 .jsonl / .json 文件或会话目录到此处",
    dropHint: "自动识别 Claude Code、Codex CLI/扩展、OpenCodex (usage.jsonl / ocx usage --json) 与 Pulse AI 账本格式。",
    btnPickFolder: "选择文件夹",
    btnPickFiles: "选择 .jsonl / .json",
    btnSample: "示例数据",
    btnClear: "清空",
    finderTip: "macOS 访达提示：按 Cmd + Shift + . 显示 ~/.claude、~/.codex 与 ~/.opencodex 目录",
    copyCmd: "复制命令",
    copied: "已复制!",
    sampleBanner: "当前正在查看内置 30 天示例数据。拖入本地 ~/.claude/projects、~/.codex/sessions 或 ~/.opencodex 文件夹即可分析你的真实记录。",
    localBanner: "本地模式 · 已扫描 {files} 个文件 · 加载 {turns} 条轮次（零网络上传）。",
    emptyLocal: "暂无数据。请拖入 Claude/Codex/OpenCodex 日志，或点击“示例数据”。",
    ocxSummaryTitle: "OpenCodex (ocx): 连接网关 API 或粘贴 ocx usage --json",
    ocxSummaryBadge: "可选功能 · 点击前零网络请求",
    ocxBtnFetch: "获取模型与用量",
    ocxBtnPaste: "分析粘贴的 JSON",
    ocxCardTitle: "OpenCodex 网关与 Token 遥测",
    ocxRequests: "请求数",
    ocxTokens: "总 Token",
    ocxCacheHit: "缓存命中率",
    ocxTtftCost: "平均 TTFT / 预估费用",
    ocxModelsTitle: "已发现 /v1/models",
    ocxCorsHint: "网关请求受阻（可能是浏览器 CORS 或 HTTPS→HTTP 混合内容限制）。可直接在下方粘贴 `ocx usage --range 30d --json` 输出进行分析。",
    ocxConnectedOk: "已连接 OpenCodex 网关（{models} 个模型）。",
    ocxPasteOk: "OpenCodex 数据解析完成。",
    ocxPasteErr: "未识别出有效的 OpenCodex JSON 或 JSONL 内容。",
    presets: { today: "今日", "7d": "近7天", "30d": "近30天", month: "本月", all: "全部" },
    allProviders: "全部提供商",
    hideNames: "隐藏项目名称",
    clearProjectFilter: "已筛选项目: {name} ×",
    kpiWall: "实际耗时（去重）",
    kpiWallSub: "{projects} 个项目",
    kpiActive: "AI 累计运行",
    kpiActiveSub: "{turns} 轮 · {mult}× 并行",
    kpiReliability: "模型成功率",
    kpiReliabilitySub: "平均 {avg} · 失败损耗 {wasted}",
    kpiScope: "范围与来源",
    kpiSourceSample: "示例数据",
    kpiSourceLocal: "本地文件",
    kpiScopeSub: "活跃 {days} 天",
    codingCardTitle: "编辑器输入 · 综合工时",
    codingCardBadge: "不记录按键内容 · 隐私安全",
    kpiCoding: "编辑器编码时长",
    kpiCodingSub: "活动事件 {events} 次",
    kpiTotalWork: "AI + 编码总工时（去重）",
    kpiTotalWorkSub: "AI 轮次与键盘编码并集",
    kpiTopLang: "主力语言",
    kpiTopLangSub: "使用语言 {count} 种",
    kpiCodingShare: "手写编码占比",
    kpiCodingShareSub: "与 AI 并行 {overlap}",
    costCardTitle: "Token 用量与按 API 计费估算",
    costCardBadge: "API 等价费率估算",
    kpiApiCost: "预估 API 费用",
    kpiApiCostSub: "输入 {in} · 输出 {out}",
    kpiTotalTokens: "总 Token 数",
    kpiTotalTokensSub: "缓存读 {read} · 写 {write}",
    kpiCacheHit: "缓存命中率",
    kpiCacheSavings: "缓存节省费用",
    kpiCacheSavingsSub: "对比无缓存输入价",
    chartTitle: "每日实际耗时 vs AI 累计耗时",
    chartLegendWall: "实际耗时（去重）",
    chartLegendActive: "AI 累计耗时",
    chartLegendCoding: "编辑器编码",
    projectsTitle: "项目分布",
    projectsHint: "点击项目可筛选",
    modelsTitle: "模型效率对比",
    digestTitle: "站会摘要与导出",
    btnCopyDigest: "复制摘要",
    btnShareCard: "下载分享卡片 (PNG)",
    btnExportMd: "Markdown (.md)",
    btnExportCsvSum: "CSV 汇总 (.csv)",
    btnExportCsvRaw: "CSV 明细 (.csv)",
    btnExportJson: "JSON (.json)",
    colProject: "项目",
    colWall: "实际",
    colActive: "AI 累计",
    colCoding: "编码",
    colTurns: "轮次",
    colSuccess: "成功率",
    colAvg: "平均",
    noDataInRange: "当前筛选条件下没有记录。",
    convTitle: "想要每天自动统计并监控各账号实时配额？",
    convSub: "可免费安装 Paseo 插件（支持自动故障切换）或独立的 VS Code / Cursor / Windsurf 扩展。",
    convPaseo: "前往 Paseo 市场安装",
    convVscode: "下载 VS Code / Cursor .vsix",
    parseError: "未能从拖入的文件中识别出有效的 Claude、Codex 或 Pulse JSONL 记录。",
  },
};

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function detectLocale() {
  const qs = new URLSearchParams(location.search).get("lang");
  if (qs && qs in I18N) return qs;
  const nav = (navigator.language || "en").toLowerCase();
  if (nav.startsWith("ko")) return "ko";
  if (nav.startsWith("ja")) return "ja";
  if (nav.startsWith("zh")) return "zh";
  return "en";
}

function fmt(template, vars) {
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
}

const SKIP_DIRS = new Set([".git", "node_modules", ".Trash"]);

async function collectEntriesFiles(entries, depth = 0, out = []) {
  if (depth > 6) return out;
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.isFile) {
      if (entry.name.endsWith(".jsonl") || entry.name.endsWith(".json")) {
        const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
        if (file) {
          out.push({ file, path: entry.fullPath || file.webkitRelativePath || file.name });
        }
      }
    } else if (entry.isDirectory && !SKIP_DIRS.has(entry.name)) {
      const reader = entry.createReader();
      const children = [];
      while (true) {
        const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch || batch.length === 0) break;
        children.push(...batch);
      }
      await collectEntriesFiles(children, depth + 1, out);
    }
  }
  return out;
}

function detectLocalOrigin() {
  if (typeof location === "undefined" || typeof document === "undefined") return null;
  const host = location.hostname;
  if (host !== "127.0.0.1" && host !== "localhost") return null;
  const meta = document.querySelector('meta[name="pulse-local-api"]');
  const content = meta?.getAttribute("content")?.trim();
  return content === "cli" || content === "vscode" ? content : null;
}

const LOCAL_ORIGIN = detectLocalOrigin();

const state = {
  locale: detectLocale(),
  mode: LOCAL_ORIGIN ? "live" : "sample", // "sample" | "local" | "live"
  liveOrigin: LOCAL_ORIGIN,
  liveAutoPoll: true,
  liveExtraOpen: false,
  liveLoading: false,
  liveError: null,
  liveSources: null,
  liveGeneratedAt: null,
  liveFirstLoadDone: false,
  records: [],
  editorRecords: [],
  opencodexEntries: [],
  opencodexReport: null,
  opencodexSummariesByRange: null,
  opencodexModels: [],
  opencodexStatus: null,
  filesScanned: 0,
  formatCounts: { claude: 0, codex: 0, "pulse-ledger": 0, "editor-activity": 0, "opencodex-jsonl": 0, "opencodex-report": 0, unknown: 0 },
  preset: "7d",
  family: "all",
  projectId: null,
  anonymize: false,
  notice: null,
};

let livePollTimer = null;

async function refreshLiveSnapshot() {
  if (!state.liveOrigin) return;
  state.liveLoading = true;
  updateStaticShellText();
  try {
    const res = await fetch("/api/snapshot", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    state.mode = "live";
    state.liveOrigin = data.origin === "vscode" || data.origin === "cli" ? data.origin : state.liveOrigin;
    state.records = Array.isArray(data.records) ? data.records : [];
    state.editorRecords = Array.isArray(data.editorRecords) ? data.editorRecords : [];
    state.liveSources = data.sources ?? null;
    state.liveGeneratedAt = data.generatedAt ?? new Date().toISOString();
    state.liveError = null;
    state.notice = null;

    const ocx = data.openCodex ?? {};
    state.opencodexSummariesByRange = ocx.summariesByRange ?? null;
    state.opencodexReport = ocx.gatewayConnected && ocx.summary && ocx.summary.requests > 0 ? ocx.summary : null;
    state.opencodexModels = Array.isArray(ocx.models) ? ocx.models : [];
    state.opencodexStatus = ocx.gatewayError ? { kind: "err", text: ocx.gatewayError } : null;

    if (!state.liveFirstLoadDone) {
      state.liveFirstLoadDone = true;
      if (state.records.length > 0 || state.editorRecords.length > 0) {
        const rep7d = aggregateTimeReport(state.records, { preset: "7d" }, { editorRecords: state.editorRecords });
        if (rep7d.totals.turnCount === 0 && rep7d.totals.codingMs === 0) {
          const rep30d = aggregateTimeReport(state.records, { preset: "30d" }, { editorRecords: state.editorRecords });
          state.preset = rep30d.totals.turnCount > 0 || rep30d.totals.codingMs > 0 ? "30d" : "all";
        }
      }
    }
  } catch (err) {
    state.liveError = err instanceof Error ? err.message : String(err);
  } finally {
    state.liveLoading = false;
    render();
  }
}

function startLivePolling() {
  if (!state.liveOrigin || livePollTimer) return;
  livePollTimer = setInterval(() => {
    if (!state.liveAutoPoll || document.hidden || state.mode !== "live") return;
    void refreshLiveSnapshot();
  }, 30_000);
}

function loadSample() {
  state.mode = "sample";
  state.records = generateSampleRecords();
  state.editorRecords = generateSampleEditorRecords();
  state.opencodexEntries = [];
  state.opencodexReport = null;
  state.opencodexModels = [];
  state.opencodexStatus = null;
  state.filesScanned = 0;
  state.formatCounts = { claude: 0, codex: 0, "pulse-ledger": 0, "editor-activity": 0, "opencodex-jsonl": 0, "opencodex-report": 0, unknown: 0 };
  state.projectId = null;
  state.notice = null;
  render();
}

function clearRecords() {
  state.mode = "local";
  state.records = [];
  state.editorRecords = [];
  state.opencodexEntries = [];
  state.opencodexReport = null;
  state.opencodexModels = [];
  state.opencodexStatus = null;
  state.filesScanned = 0;
  state.formatCounts = { claude: 0, codex: 0, "pulse-ledger": 0, "editor-activity": 0, "opencodex-jsonl": 0, "opencodex-report": 0, unknown: 0 };
  state.projectId = null;
  state.notice = null;
  render();
}

async function ingestFiles(fileItems) {
  if (!fileItems || fileItems.length === 0) return;
  const jsonlItems = fileItems.filter(({ file }) => file.name.endsWith(".jsonl") || file.name.endsWith(".json"));
  if (jsonlItems.length === 0) {
    state.notice = { kind: "warn", text: I18N[state.locale].parseError };
    render();
    return;
  }

  const dedup = new Map();
  const edDedup = new Map();
  const ocxDedup = new Map();
  if (state.mode === "local") {
    for (const r of state.records) dedup.set(r.id, r);
    for (const er of state.editorRecords) edDedup.set(er.id, er);
    for (const e of state.opencodexEntries) ocxDedup.set(e.id, e);
  }

  let addedAnything = 0;
  let scanned = 0;
  const counts =
    state.mode === "local"
      ? { ...state.formatCounts }
      : { claude: 0, codex: 0, "pulse-ledger": 0, "editor-activity": 0, "opencodex-jsonl": 0, "opencodex-report": 0, unknown: 0 };
  let newOcxReport = state.mode === "local" ? state.opencodexReport : null;
  let newOcxModels = state.mode === "local" ? [...state.opencodexModels] : [];

  for (const { file, path } of jsonlItems) {
    scanned += 1;
    const raw = await file.text();
    const res = parseAnyJsonl(raw, { fileKey: path || file.name, fallbackPath: path || file.name });
    counts[res.format] = (counts[res.format] ?? 0) + 1;
    for (const rec of res.records) {
      if (!dedup.has(rec.id)) {
        dedup.set(rec.id, rec);
        addedAnything += 1;
      }
    }
    if (res.editorRecords) {
      for (const er of res.editorRecords) {
        if (!edDedup.has(er.id)) {
          edDedup.set(er.id, er);
          addedAnything += 1;
        }
      }
    }
    if (res.opencodexEntries) {
      for (const e of res.opencodexEntries) {
        if (!ocxDedup.has(e.id)) {
          ocxDedup.set(e.id, e);
          addedAnything += 1;
        }
      }
    }
    if (res.opencodexSummary) {
      newOcxReport = res.opencodexSummary;
      addedAnything += 1;
    }
    if (res.opencodexModels && res.opencodexModels.length > 0) {
      newOcxModels = res.opencodexModels;
      addedAnything += 1;
    }
  }

  if (dedup.size === 0 && edDedup.size === 0 && ocxDedup.size === 0 && !newOcxReport && newOcxModels.length === 0) {
    state.notice = { kind: "warn", text: I18N[state.locale].parseError };
    render();
    return;
  }

  const wasLocal = state.mode === "local";
  state.mode = "local";
  state.records = [...dedup.values()];
  state.editorRecords = [...edDedup.values()];
  state.opencodexEntries = [...ocxDedup.values()];
  state.opencodexReport = newOcxReport;
  state.opencodexModels = newOcxModels;
  state.filesScanned = (wasLocal ? state.filesScanned : 0) + scanned;
  state.formatCounts = counts;
  state.projectId = null;
  state.notice = addedAnything === 0 ? { kind: "info", text: I18N[state.locale].parseError } : null;
  const probe7d = aggregateTimeReport(state.records, { preset: "7d" }, { editorRecords: state.editorRecords });
  if ((state.records.length > 0 || state.editorRecords.length > 0) && probe7d.totals.turnCount === 0 && probe7d.totals.codingMs === 0) {
    state.preset = "30d";
  }
  render();
}

function getEffectiveReport() {
  const filter = {
    preset: state.preset,
    ...(state.family !== "all" ? { family: state.family } : {}),
    ...(state.projectId ? { projectId: state.projectId } : {}),
  };
  const rawReport = aggregateTimeReport(state.records, filter, { editorRecords: state.editorRecords });
  const displayReport = state.anonymize ? anonymizeReport(rawReport).report : rawReport;
  return { rawReport, displayReport };
}

function triggerDownload(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function generateShareCardPng(displayReport) {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");

  // Background gradient
  ctx.fillStyle = "#101413";
  ctx.fillRect(0, 0, 1200, 630);
  const g1 = ctx.createRadialGradient(180, 110, 10, 180, 110, 520);
  g1.addColorStop(0, "rgba(32, 116, 74, 0.28)");
  g1.addColorStop(1, "rgba(16, 20, 19, 0)");
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, 1200, 630);

  const g2 = ctx.createRadialGradient(1040, 520, 10, 1040, 520, 460);
  g2.addColorStop(0, "rgba(14, 165, 233, 0.14)");
  g2.addColorStop(1, "rgba(16, 20, 19, 0)");
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, 1200, 630);

  // Header brand emblem
  drawRoundedRect(ctx, 56, 48, 48, 48, 12);
  ctx.fillStyle = "#16202e";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Pulse wave inside emblem
  ctx.beginPath();
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 3;
  ctx.moveTo(64, 72);
  ctx.lineTo(72, 72);
  ctx.lineTo(76, 61);
  ctx.lineTo(80, 84);
  ctx.lineTo(85, 65);
  ctx.lineTo(89, 72);
  ctx.lineTo(96, 72);
  ctx.stroke();

  ctx.fillStyle = "#fafafa";
  ctx.font = "700 28px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("Pulse AI", 120, 74);

  const rangeText =
    displayReport.range.from && displayReport.range.to
      ? `${displayReport.range.from} ~ ${displayReport.range.to}`
      : displayReport.range.preset;
  const tokCostSuffix =
    displayReport.totals.totalTokens > 0
      ? ` · ${formatTokensCompact(displayReport.totals.totalTokens)} tok · ~${formatUsd(displayReport.totals.estimatedCostUsd)}`
      : "";
  ctx.fillStyle = "#9ca3af";
  ctx.font = "500 17px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(`AI Developer Telemetry Recap · ${rangeText}${tokCostSuffix}`, 120, 100);

  // Badge on top right
  const badgeText = state.mode === "sample" ? "SAMPLE DEMO" : state.mode === "live" ? "LOCAL DASHBOARD" : "100% LOCAL";
  ctx.font = "700 13px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
  const bw = ctx.measureText(badgeText).width + 28;
  drawRoundedRect(ctx, 1144 - bw, 52, bw, 32, 16);
  ctx.fillStyle = "rgba(32, 116, 74, 0.25)";
  ctx.fill();
  ctx.strokeStyle = "rgba(108, 177, 123, 0.5)";
  ctx.stroke();
  ctx.fillStyle = "#8ce0a3";
  ctx.fillText(badgeText, 1144 - bw + 14, 73);

  // 3 KPI cards
  const successRate =
    displayReport.totals.turnCount > 0
      ? Math.round(((displayReport.totals.turnCount - displayReport.totals.failedTurnCount) / displayReport.totals.turnCount) * 1000) / 10
      : 100;
  const kpis = [
    {
      label: "WALL-CLOCK (DEDUP)",
      value: formatDurationMs(displayReport.totals.wallClockMs),
      sub: `${displayReport.totals.projectCount} project(s)`,
      color: "#6cb17b",
    },
    {
      label: "ACTIVE AI TURN TIME",
      value: formatDurationMs(displayReport.totals.activeTurnMs),
      sub: `${displayReport.totals.turnCount} turns · avg ${formatDurationMs(displayReport.totals.avgTurnMs)}`,
      color: "#38bdf8",
    },
    {
      label: "MODEL RELIABILITY",
      value: `${successRate}%`,
      sub: `${displayReport.totals.failedTurnCount} failed · ${formatDurationMs(displayReport.totals.wastedTurnMs)} wasted`,
      color: successRate >= 95 ? "#6cb17b" : successRate >= 80 ? "#f59e0b" : "#ef4444",
    },
  ];

  kpis.forEach((k, idx) => {
    const x = 56 + idx * 368;
    const y = 136;
    drawRoundedRect(ctx, x, y, 348, 132, 14);
    ctx.fillStyle = "#1a1e1d";
    ctx.fill();
    ctx.strokeStyle = "#2b3230";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = "#9ca3af";
    ctx.font = "700 12px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(k.label, x + 22, y + 32);

    ctx.fillStyle = k.color;
    ctx.font = "800 40px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(k.value, x + 22, y + 84);

    ctx.fillStyle = "#a1a5a4";
    ctx.font = "500 14px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(k.sub, x + 22, y + 112);
  });

  // Two lower panels: Top Projects & Top Models
  const panels = [
    { x: 56, title: "TOP PROJECTS", rows: displayReport.projects.slice(0, 4), kind: "project" },
    { x: 610, title: "TOP MODELS", rows: displayReport.byModel.slice(0, 4), kind: "model" },
  ];

  panels.forEach((panel) => {
    drawRoundedRect(ctx, panel.x, 294, 534, 250, 14);
    ctx.fillStyle = "#1a1e1d";
    ctx.fill();
    ctx.strokeStyle = "#2b3230";
    ctx.stroke();

    ctx.fillStyle = "#9ca3af";
    ctx.font = "700 12px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(panel.title, panel.x + 24, 326);

    const maxVal = Math.max(
      1,
      ...panel.rows.map((r) => (panel.kind === "project" ? r.wallClockMs : r.activeTurnMs)),
    );

    panel.rows.forEach((r, idx) => {
      const ry = 358 + idx * 44;
      const label = panel.kind === "project" ? r.projectName : `${FAMILY_LABEL[r.family] ?? r.family} · ${r.model}`;
      const valText =
        panel.kind === "project"
          ? `${formatDurationMs(r.wallClockMs)} (${r.turnCount})`
          : `${formatDurationMs(r.activeTurnMs)} · ${r.successRatePct}%`;
      const ratio = (panel.kind === "project" ? r.wallClockMs : r.activeTurnMs) / maxVal;

      ctx.fillStyle = "#fafafa";
      ctx.font = "600 15px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText(label.slice(0, 34), panel.x + 24, ry);

      ctx.fillStyle = "#a1a5a4";
      ctx.font = "600 14px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
      const vw = ctx.measureText(valText).width;
      ctx.fillText(valText, panel.x + 510 - vw, ry);

      drawRoundedRect(ctx, panel.x + 24, ry + 10, 486, 7, 3.5);
      ctx.fillStyle = "#252b2a";
      ctx.fill();

      drawRoundedRect(ctx, panel.x + 24, ry + 10, Math.max(12, Math.round(486 * ratio)), 7, 3.5);
      ctx.fillStyle = panel.kind === "project" ? "#20744A" : "#0ea5e9";
      ctx.fill();
    });
  });

  // Footer
  ctx.fillStyle = "#6b7280";
  ctx.font = "500 15px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("moft82.github.io/pulse/analyzer · Zero-upload local AI developer telemetry", 56, 588);

  canvas.toBlob((blob) => {
    if (blob) triggerDownload("pulse-ai-recap.png", blob, "image/png");
  }, "image/png");
}

function updateStaticShellText() {
  const t = I18N[state.locale];
  const isLiveShell = Boolean(state.liveOrigin);
  document.title = isLiveShell ? `${t.navLocalDashboard} · Pulse AI` : t.pageTitle;
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  const navHomeEl = document.getElementById("nav-home");
  if (navHomeEl && isLiveShell) {
    navHomeEl.setAttribute("href", "https://moft82.github.io/pulse/");
    navHomeEl.setAttribute("target", "_blank");
    navHomeEl.setAttribute("rel", "noopener noreferrer");
  }

  setTxt("nav-home", t.navHome);
  setTxt("nav-analyzer", isLiveShell ? t.navLocalDashboard : t.navAnalyzer);
  setTxt("nav-paseo", t.navPaseo);
  setTxt("nav-github", t.navGitHub);
  setTxt("privacy-pill-text", isLiveShell ? t.livePrivacyPill : t.privacyPill);
  setTxt("hero-title", isLiveShell ? t.liveHeroTitle : t.heroTitle);
  setTxt("hero-sub", isLiveShell ? t.liveHeroSub : t.heroSub);
  setTxt("drop-title", t.dropTitle);
  setTxt("drop-hint", t.dropHint);
  setTxt("btn-pick-folder", t.btnPickFolder);
  setTxt("btn-pick-files", t.btnPickFiles);
  setTxt("btn-sample", t.btnSample);
  setTxt("btn-clear", t.btnClear);
  setTxt("finder-tip", t.finderTip);
  setTxt("ocx-summary-title", t.ocxSummaryTitle);
  setTxt("ocx-summary-badge", t.ocxSummaryBadge);
  setTxt("btn-ocx-fetch", t.ocxBtnFetch);
  setTxt("btn-ocx-paste", t.ocxBtnPaste);
  const ocxSt = document.getElementById("ocx-status");
  if (ocxSt) {
    ocxSt.textContent = state.opencodexStatus?.text ?? "";
    ocxSt.className = state.opencodexStatus?.kind === "err" ? "ocx-status err" : "ocx-status";
  }

  const liveBar = document.getElementById("live-bar");
  const dropZone = document.getElementById("drop-zone");
  const ocxPanel = document.getElementById("opencodex-connect");
  const convVscode = document.getElementById("conv-vscode");
  if (isLiveShell) {
    if (liveBar) liveBar.hidden = false;
    if (dropZone) dropZone.hidden = !state.liveExtraOpen;
    if (ocxPanel) ocxPanel.hidden = !state.liveExtraOpen;
    if (convVscode && state.liveOrigin === "vscode") convVscode.style.display = "none";
    setTxt("live-status-label", t.liveStatusLabel);
    setTxt("live-autopoll-label", t.liveAutoPoll);
    setTxt("btn-live-refresh", state.liveLoading ? t.liveBtnRefreshing : t.liveBtnRefresh);
    setTxt("btn-toggle-drop", state.liveExtraOpen ? t.liveHideDrop : t.liveToggleDrop);
    const refreshBtn = document.getElementById("btn-live-refresh");
    if (refreshBtn) refreshBtn.disabled = state.liveLoading;
    const autoPollChk = document.getElementById("live-autopoll");
    if (autoPollChk) autoPollChk.checked = state.liveAutoPoll;
    const timeLocaleMap = { en: "en-US", ko: "ko-KR", ja: "ja-JP", zh: "zh-CN" };
    const timeStr = state.liveGeneratedAt
      ? new Date(state.liveGeneratedAt).toLocaleTimeString(timeLocaleMap[state.locale] || "en-US", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      : "...";
    setTxt("live-updated-at", fmt(t.liveUpdatedAt, { time: timeStr }));
    const pillsEl = document.getElementById("live-source-pills");
    if (pillsEl) {
      const s = state.liveSources;
      if (!s) {
        pillsEl.innerHTML = "";
      } else {
        const pills = [
          `<span class="live-pill">${esc(fmt(t.liveSrcClaude, { n: s.claudeFiles ?? 0 }))}</span>`,
          `<span class="live-pill">${esc(fmt(t.liveSrcCodex, { n: s.codexFiles ?? 0 }))}</span>`,
          `<span class="live-pill">${esc(fmt(t.liveSrcLedger, { n: s.ledgerFiles ?? 0 }))}</span>`,
          `<span class="live-pill ${(s.editorFiles ?? 0) > 0 ? "ok" : ""}">${esc(fmt(t.liveSrcEditor, { n: s.editorFiles ?? 0 }))}</span>`,
        ];
        if ((s.opencodexEntries ?? 0) > 0) {
          pills.push(`<span class="live-pill ok">${esc(fmt(t.liveSrcOcx, { n: s.opencodexEntries }))}</span>`);
        }
        if (s.opencodexGatewayConnected && s.opencodexGatewayUrl) {
          pills.push(`<span class="live-pill ok">${esc(fmt(t.liveGatewayConnected, { url: s.opencodexGatewayUrl }))}</span>`);
        }
        pillsEl.innerHTML = pills.join("");
      }
    }
  } else {
    if (liveBar) liveBar.hidden = true;
    if (dropZone) dropZone.hidden = false;
    if (ocxPanel) ocxPanel.hidden = false;
  }

  setTxt("conv-title", t.convTitle);
  setTxt("conv-sub", t.convSub);
  setTxt("conv-paseo", t.convPaseo);
  setTxt("conv-vscode", t.convVscode);
  const langSelect = document.getElementById("lang-select");
  if (langSelect) langSelect.value = state.locale;
}

function render() {
  updateStaticShellText();
  const root = document.getElementById("dashboard");
  if (!root) return;
  const t = I18N[state.locale];
  const { rawReport, displayReport } = getEffectiveReport();

  const statusBanner =
    state.notice
      ? `<div class="banner warn">${esc(state.notice.text)}</div>`
      : state.mode === "live" && state.liveError
        ? `<div class="banner warn">${esc(fmt(t.liveFetchError, { error: state.liveError }))}</div>`
        : state.mode === "live"
          ? state.records.length === 0 && state.editorRecords.length === 0
            ? `<div class="banner">${esc(t.liveEmpty)}</div>`
            : `<div class="banner ok">${esc(fmt(t.liveBanner, { turns: state.records.length }))}</div>`
          : state.mode === "sample"
            ? `<div class="banner info">${esc(t.sampleBanner)}</div>`
            : state.records.length === 0 && state.editorRecords.length === 0
              ? `<div class="banner">${esc(t.emptyLocal)}</div>`
              : `<div class="banner ok">${esc(fmt(t.localBanner, { files: state.filesScanned, turns: state.records.length }))}</div>`;

  const selectedProjectName = state.projectId
    ? displayReport.projects.find((p) => p.projectId === state.projectId)?.projectName ??
      rawReport.projects.find((p) => p.projectId === state.projectId)?.projectName ??
      "Project"
    : null;

  const presetsHtml = ["today", "7d", "30d", "month", "all"]
    .map(
      (p) =>
        `<button type="button" class="chip ${state.preset === p ? "active" : ""}" data-preset="${p}">${esc(t.presets[p])}</button>`,
    )
    .join("");

  const familiesHtml = [
    ["all", t.allProviders],
    ["claude", FAMILY_LABEL.claude],
    ["codex", FAMILY_LABEL.codex],
    ["agy", FAMILY_LABEL.agy],
    ["grok", FAMILY_LABEL.grok],
  ]
    .map(
      ([id, label]) =>
        `<button type="button" class="chip ${state.family === id ? "active" : ""}" data-family="${id}">${esc(label)}</button>`,
    )
    .join("");

  const successRate =
    displayReport.totals.turnCount > 0
      ? Math.round(((displayReport.totals.turnCount - displayReport.totals.failedTurnCount) / displayReport.totals.turnCount) * 1000) / 10
      : 100;
  const mult =
    displayReport.totals.wallClockMs > 0
      ? (displayReport.totals.activeTurnMs / displayReport.totals.wallClockMs).toFixed(2)
      : "1.00";

  // Daily Bar Chart
  const days = displayReport.byDay;
  const hasCoding = (displayReport.totals.codingMs ?? 0) > 0;
  const maxDayMs = Math.max(1, ...days.map((d) => Math.max(d.wallClockMs, d.activeTurnMs, d.codingMs ?? 0)));
  const chartHtml =
    days.length === 0
      ? `<div class="empty">${esc(t.noDataInRange)}</div>`
      : `<div class="chart-bars" data-count="${days.length}">
          ${days
            .map((d, i) => {
              const wallPct = Math.max(2, Math.round((d.wallClockMs / maxDayMs) * 100));
              const activePct = Math.max(2, Math.round((d.activeTurnMs / maxDayMs) * 100));
              const codingPct = Math.max(2, Math.round(((d.codingMs ?? 0) / maxDayMs) * 100));
              const showLabel = days.length <= 10 || i === 0 || i === days.length - 1 || i % Math.ceil(days.length / 7) === 0;
              const tooltip = `${d.date} · ${t.colWall} ${formatDurationMs(d.wallClockMs)} · ${t.colActive} ${formatDurationMs(d.activeTurnMs)}${d.codingMs > 0 ? ` · ${t.colCoding} ${formatDurationMs(d.codingMs)}` : ""} (${d.turnCount})`;
              return `<div class="day-col" title="${esc(tooltip)}">
                <div class="day-pair">
                  <div class="bar bar-wall" style="height:${wallPct}%"></div>
                  <div class="bar bar-active" style="height:${activePct}%"></div>
                  ${hasCoding ? `<div class="bar bar-coding" style="height:${codingPct}%"></div>` : ""}
                </div>
                <span class="day-lbl">${showLabel ? esc(d.date.slice(5)) : ""}</span>
              </div>`;
            })
            .join("")}
        </div>`;

  // Projects Breakdown
  const maxProjMs = Math.max(1, ...displayReport.projects.map((p) => p.totalWorkMs ?? p.wallClockMs));
  const projectsHtml =
    displayReport.projects.length === 0
      ? `<div class="empty">${esc(t.noDataInRange)}</div>`
      : displayReport.projects
          .map((p) => {
            const pct = Math.max(2, Math.round(((p.totalWorkMs ?? p.wallClockMs) / maxProjMs) * 100));
            const failPct = p.turnCount > 0 ? Math.round((p.failedTurnCount / p.turnCount) * 100) : 0;
            const activeCls = state.projectId === p.projectId ? "selected" : "";
            const codingPart = (p.codingMs ?? 0) > 0 ? ` · ${esc(formatDurationMs(p.codingMs))} coding` : "";
            return `<button type="button" class="proj-row ${activeCls}" data-project-id="${esc(p.projectId)}">
              <div class="proj-top">
                <span class="proj-name">${esc(p.projectName)}</span>
                <span class="num muted">${esc(formatDurationMs(p.wallClockMs))} wall · ${esc(formatDurationMs(p.activeTurnMs))} AI (${p.turnCount}${failPct > 0 ? `, ${failPct}% fail` : ""})${codingPart}${p.totalTokens > 0 ? ` · ${esc(formatTokensCompact(p.totalTokens))} · ~${esc(formatUsd(p.estimatedCostUsd))}` : ""}</span>
              </div>
              <div class="track"><div class="fill" style="width:${pct}%"></div></div>
            </button>`;
          })
          .join("");

  // Models Breakdown
  const modelsHtml =
    displayReport.byModel.length === 0
      ? `<div class="empty">${esc(t.noDataInRange)}</div>`
      : displayReport.byModel
          .map((m) => {
            const tone = m.successRatePct >= 95 ? "ok" : m.successRatePct >= 80 ? "warn" : "danger";
            return `<div class="model-row">
              <div class="model-left">
                <span class="fam-badge">${esc(FAMILY_LABEL[m.family] ?? m.family)}</span>
                <span class="model-name">${esc(m.model)}</span>
              </div>
              <div class="model-right num">
                <span class="muted">${esc(formatDurationMs(m.activeTurnMs))} · ${esc(t.colAvg)} ${esc(formatDurationMs(m.avgTurnMs))} (${m.turnCount})${m.totalTokens > 0 ? ` · ${esc(formatTokensCompact(m.totalTokens))} · ~${esc(formatUsd(m.estimatedCostUsd))}` : ""}</span>
                <span class="rate-badge ${tone}">${m.successRatePct}%</span>
              </div>
            </div>`;
          })
          .join("");

  const totPromptIn =
    displayReport.totals.inputTokens + displayReport.totals.cacheReadTokens + displayReport.totals.cacheWriteTokens;
  const globalCacheHitPct =
    totPromptIn > 0 ? Math.min(100, Math.round((displayReport.totals.cacheReadTokens / totPromptIn) * 1000) / 10) : null;
  const tokenCostCardHtml =
    displayReport.totals.totalTokens > 0
      ? `<div class="card" id="token-cost-card">
          <div class="card-head">
            <h2>${esc(t.costCardTitle)}</h2>
            <span class="fam-badge">${esc(t.costCardBadge)}</span>
          </div>
          <div class="kpi-grid">
            <div class="card kpi">
              <div class="muted">${esc(t.kpiApiCost)}</div>
              <div class="kpi-val num" id="kpi-cost">${esc(formatUsd(displayReport.totals.estimatedCostUsd))}</div>
              <div class="muted num">${esc(fmt(t.kpiApiCostSub, { in: formatTokensCompact(displayReport.totals.inputTokens), out: formatTokensCompact(displayReport.totals.outputTokens) }))}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiTotalTokens)}</div>
              <div class="kpi-val num" id="kpi-tokens">${esc(formatTokensCompact(displayReport.totals.totalTokens))}</div>
              <div class="muted num">${esc(fmt(t.kpiTotalTokensSub, { read: formatTokensCompact(displayReport.totals.cacheReadTokens), write: formatTokensCompact(displayReport.totals.cacheWriteTokens) }))}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCacheHit)}</div>
              <div class="kpi-val num" id="kpi-cache-hit">${globalCacheHitPct !== null ? `${globalCacheHitPct}%` : "-"}</div>
              <div class="muted num">${esc(formatTokensCompact(displayReport.totals.cacheReadTokens))} cached</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCacheSavings)}</div>
              <div class="kpi-val num" id="kpi-cache-savings">${esc(formatUsd(displayReport.totals.cacheSavingsUsd))}</div>
              <div class="muted">${esc(t.kpiCacheSavingsSub)}</div>
            </div>
          </div>
        </div>`
      : "";

  const langs = displayReport.byLanguage ?? [];
  const topLang = langs[0] ?? null;
  const totalWork = displayReport.totals.totalWorkMs ?? displayReport.totals.wallClockMs;
  const codingMs = displayReport.totals.codingMs ?? 0;
  const codingSharePct = totalWork > 0 ? Math.min(100, Math.round((codingMs / totalWork) * 100)) : 0;
  const overlapMs = Math.max(0, codingMs + displayReport.totals.wallClockMs - totalWork);
  const codingCardHtml =
    codingMs > 0
      ? `<div class="card" id="coding-activity-card">
          <div class="card-head">
            <h2>${esc(t.codingCardTitle)}</h2>
            <span class="fam-badge">${esc(t.codingCardBadge)}</span>
          </div>
          <div class="kpi-grid">
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCoding)}</div>
              <div class="kpi-val num" id="kpi-coding">${esc(formatDurationMs(codingMs))}</div>
              <div class="muted num">${esc(fmt(t.kpiCodingSub, { events: displayReport.totals.codingEventCount ?? 0 }))}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiTotalWork)}</div>
              <div class="kpi-val num" id="kpi-total-work">${esc(formatDurationMs(totalWork))}</div>
              <div class="muted">${esc(t.kpiTotalWorkSub)}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiTopLang)}</div>
              <div class="kpi-val" id="kpi-top-lang">${esc(topLang ? topLang.language : "-")}</div>
              <div class="muted num">${esc(topLang ? `${formatDurationMs(topLang.codingMs)} · ${fmt(t.kpiTopLangSub, { count: langs.length })}` : "")}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCodingShare)}</div>
              <div class="kpi-val num" id="kpi-coding-share">${codingSharePct}%</div>
              <div class="muted num">${esc(fmt(t.kpiCodingShareSub, { overlap: formatDurationMs(overlapMs) }))}</div>
            </div>
          </div>
          ${
            langs.length > 0
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:12px" id="coding-language-chips">
                  ${langs
                    .slice(0, 8)
                    .map((l) => `<span class="fam-badge">${esc(l.language)} · ${esc(formatDurationMs(l.codingMs))}</span>`)
                    .join("")}
                </div>`
              : ""
          }
        </div>`
      : "";

  const digest = formatStandupDigest(displayReport);

  const ocxRangeKey =
    state.preset === "month"
      ? "30d"
      : state.preset === "today" || state.preset === "7d" || state.preset === "30d" || state.preset === "all"
        ? state.preset
        : "7d";
  const liveLocalOcx = state.opencodexSummariesByRange
    ? state.opencodexSummariesByRange[ocxRangeKey] ??
      state.opencodexSummariesByRange["7d"] ??
      state.opencodexSummariesByRange.all ??
      null
    : null;
  const ocxSummary =
    state.mode === "live"
      ? state.opencodexReport ?? liveLocalOcx
      : state.opencodexReport ??
        (state.mode === "local" && state.opencodexEntries.length > 0
          ? summarizeOpenCodexEntries(state.opencodexEntries, { range: state.preset, family: state.family })
          : null);

  const ocxCardHtml =
    (ocxSummary && ocxSummary.requests > 0) || state.opencodexModels.length > 0
      ? `<div class="card" id="opencodex-telemetry-card">
          <div class="card-head">
            <h2>${esc(t.ocxCardTitle)}</h2>
            ${ocxSummary ? `<span class="fam-badge">${esc(ocxSummary.source === "gateway-api" ? "Gateway API" : "Local ocx")}</span>` : ""}
          </div>
          ${
            ocxSummary && ocxSummary.requests > 0
              ? `<div class="kpi-grid">
                  <div class="card kpi">
                    <div class="muted">${esc(t.ocxRequests)}</div>
                    <div class="kpi-val num" id="ocx-req-val">${ocxSummary.requests}</div>
                    <div class="muted num">${ocxSummary.failedRequests} fail</div>
                  </div>
                  <div class="card kpi">
                    <div class="muted">${esc(t.ocxTokens)}</div>
                    <div class="kpi-val num" id="ocx-tok-val">${esc(formatTokensCompact(ocxSummary.totalTokens))}</div>
                    <div class="muted num">${esc(formatTokensCompact(ocxSummary.inputTokens))} in · ${esc(formatTokensCompact(ocxSummary.outputTokens))} out</div>
                  </div>
                  <div class="card kpi">
                    <div class="muted">${esc(t.ocxCacheHit)}</div>
                    <div class="kpi-val num" id="ocx-cache-val">${ocxSummary.cacheHitRatePct !== null ? `${ocxSummary.cacheHitRatePct}%` : "-"}</div>
                    <div class="muted num">${esc(formatTokensCompact(ocxSummary.cachedInputTokens))} cached</div>
                  </div>
                  <div class="card kpi">
                    <div class="muted">${esc(t.ocxTtftCost)}</div>
                    <div class="kpi-val num" id="ocx-ttft-val">${ocxSummary.avgTtftMs !== null ? `${ocxSummary.avgTtftMs}ms` : ocxSummary.estimatedCostUsd !== null ? `~$${ocxSummary.estimatedCostUsd.toFixed(2)}` : "-"}</div>
                    <div class="muted num">${ocxSummary.avgDurationMs !== null ? `avg ${esc(formatDurationMs(ocxSummary.avgDurationMs))}` : ocxSummary.estimatedCostUsd !== null ? `~$${ocxSummary.estimatedCostUsd.toFixed(2)}` : ""}</div>
                  </div>
                </div>
                <div class="model-list">
                  ${ocxSummary.models
                    .slice(0, 6)
                    .map(
                      (m) => `<div class="model-row">
                        <div class="model-left">
                          <span class="fam-badge">${esc(m.provider)}</span>
                          <span class="model-name">${esc(m.model)}</span>
                        </div>
                        <div class="model-right num muted">
                          <span>${esc(formatTokensCompact(m.totalTokens))} tok · ${m.requests} req</span>
                          ${m.cacheHitRatePct !== null ? `<span>· ${m.cacheHitRatePct}% cache</span>` : ""}
                          ${m.throughputTps !== null ? `<span>· ${m.throughputTps} tok/s</span>` : ""}
                          ${m.estimatedCostUsd !== null ? `<span>· ~$${m.estimatedCostUsd.toFixed(2)}</span>` : ""}
                        </div>
                      </div>`,
                    )
                    .join("")}
                </div>`
              : ""
          }
          ${
            state.opencodexModels.length > 0
              ? `<div>
                  <div class="muted" style="margin-bottom:6px">${esc(t.ocxModelsTitle)} (${state.opencodexModels.length})</div>
                  <div class="ocx-chips">
                    ${state.opencodexModels
                      .slice(0, 16)
                      .map((m) => `<span class="ocx-model-chip">${esc(m.id)}</span>`)
                      .join("")}
                    ${state.opencodexModels.length > 16 ? `<span class="ocx-model-chip">+${state.opencodexModels.length - 16}</span>` : ""}
                  </div>
                </div>`
              : ""
          }
        </div>`
      : "";

  root.innerHTML = `
    ${statusBanner}
    <div class="filter-bar">
      <div class="chip-group" role="group" aria-label="Time Range">${presetsHtml}</div>
      <div class="chip-group" role="group" aria-label="Providers">${familiesHtml}</div>
      <div class="filter-right">
        ${
          selectedProjectName
            ? `<button type="button" class="chip active" id="clear-project-filter">${esc(fmt(t.clearProjectFilter, { name: selectedProjectName }))}</button>`
            : ""
        }
        <label class="toggle-anon">
          <input type="checkbox" id="anonymize-toggle" ${state.anonymize ? "checked" : ""} />
          <span>${esc(t.hideNames)}</span>
        </label>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="card kpi">
        <div class="muted">${esc(t.kpiWall)}</div>
        <div class="kpi-val num" id="kpi-wall">${esc(formatDurationMs(displayReport.totals.wallClockMs))}</div>
        <div class="muted num">${esc(fmt(t.kpiWallSub, { projects: displayReport.totals.projectCount }))}</div>
      </div>
      <div class="card kpi">
        <div class="muted">${esc(t.kpiActive)}</div>
        <div class="kpi-val num" id="kpi-active">${esc(formatDurationMs(displayReport.totals.activeTurnMs))}</div>
        <div class="muted num">${esc(fmt(t.kpiActiveSub, { turns: displayReport.totals.turnCount, mult }))}</div>
      </div>
      <div class="card kpi">
        <div class="muted">${esc(t.kpiReliability)}</div>
        <div class="kpi-val num" id="kpi-rate">${successRate}%</div>
        <div class="muted num">${esc(fmt(t.kpiReliabilitySub, { avg: formatDurationMs(displayReport.totals.avgTurnMs), wasted: formatDurationMs(displayReport.totals.wastedTurnMs) }))}</div>
      </div>
      <div class="card kpi">
        <div class="muted">${esc(t.kpiScope)}</div>
        <div class="kpi-val" id="kpi-source">${esc(
          state.mode === "sample"
            ? t.kpiSourceSample
            : state.mode === "live"
              ? state.liveOrigin === "vscode"
                ? t.kpiSourceVscode
                : t.kpiSourceCli
              : t.kpiSourceLocal,
        )}</div>
        <div class="muted num">${esc(fmt(t.kpiScopeSub, { days: displayReport.byDay.length }))}</div>
      </div>
    </div>

    ${codingCardHtml}

    ${tokenCostCardHtml}

    <div class="card">
      <div class="card-head">
        <h2>${esc(t.chartTitle)}</h2>
        <div class="legend">
          <span><i class="swatch wall"></i>${esc(t.chartLegendWall)}</span>
          <span><i class="swatch active"></i>${esc(t.chartLegendActive)}</span>
          ${hasCoding ? `<span><i class="swatch coding"></i>${esc(t.chartLegendCoding)}</span>` : ""}
        </div>
      </div>
      ${chartHtml}
    </div>

    ${ocxCardHtml}

    <div class="two-col">
      <div class="card">
        <div class="card-head">
          <h2>${esc(t.projectsTitle)}</h2>
          <span class="muted">${esc(t.projectsHint)}</span>
        </div>
        <div class="proj-list">${projectsHtml}</div>
      </div>
      <div class="card">
        <div class="card-head">
          <h2>${esc(t.modelsTitle)}</h2>
        </div>
        <div class="model-list">${modelsHtml}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>${esc(t.digestTitle)}</h2>
        <div class="action-row">
          <button type="button" class="btn btn-primary" id="btn-copy-digest">${esc(t.btnCopyDigest)}</button>
          <button type="button" class="btn" id="btn-share-card">${esc(t.btnShareCard)}</button>
          <button type="button" class="btn" id="btn-export-md">${esc(t.btnExportMd)}</button>
          <button type="button" class="btn" id="btn-export-csv-sum">${esc(t.btnExportCsvSum)}</button>
          <button type="button" class="btn" id="btn-export-csv-raw">${esc(t.btnExportCsvRaw)}</button>
          <button type="button" class="btn" id="btn-export-json">${esc(t.btnExportJson)}</button>
        </div>
      </div>
      <pre class="digest-preview" id="digest-preview">${esc(digest)}</pre>
    </div>
  `;
}

function wireEvents() {
  const dropZone = document.getElementById("drop-zone");
  const folderInput = document.getElementById("folder-input");
  const filesInput = document.getElementById("files-input");
  const langSelect = document.getElementById("lang-select");
  const dashboard = document.getElementById("dashboard");

  document.getElementById("btn-pick-folder")?.addEventListener("click", () => folderInput?.click());
  document.getElementById("btn-pick-files")?.addEventListener("click", () => filesInput?.click());
  document.getElementById("btn-sample")?.addEventListener("click", () => loadSample());
  document.getElementById("btn-clear")?.addEventListener("click", () => clearRecords());
  document.getElementById("btn-live-refresh")?.addEventListener("click", () => void refreshLiveSnapshot());
  document.getElementById("btn-toggle-drop")?.addEventListener("click", () => {
    state.liveExtraOpen = !state.liveExtraOpen;
    updateStaticShellText();
  });
  document.getElementById("live-autopoll")?.addEventListener("change", (e) => {
    state.liveAutoPoll = Boolean(e.target.checked);
  });

  langSelect?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (val in I18N) {
      state.locale = val;
      render();
    }
  });

  folderInput?.addEventListener("change", (e) => {
    const list = Array.from(e.target.files ?? []).map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
    }));
    e.target.value = "";
    void ingestFiles(list);
  });

  filesInput?.addEventListener("change", (e) => {
    const list = Array.from(e.target.files ?? []).map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
    }));
    e.target.value = "";
    void ingestFiles(list);
  });

  if (dropZone) {
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("dragover");
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
    dropZone.addEventListener("drop", async (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragover");
      const items = Array.from(e.dataTransfer?.items ?? []);
      const entries = items
        .map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))
        .filter(Boolean);
      if (entries.length > 0) {
        const collected = await collectEntriesFiles(entries);
        void ingestFiles(collected);
      } else {
        const fallbackFiles = Array.from(e.dataTransfer?.files ?? []).map((file) => ({
          file,
          path: file.webkitRelativePath || file.name,
        }));
        void ingestFiles(fallbackFiles);
      }
    });
  }

  document.getElementById("btn-ocx-fetch")?.addEventListener("click", async () => {
    const t = I18N[state.locale];
    const rawUrl = document.getElementById("ocx-url")?.value ?? "";
    const apiKey = (document.getElementById("ocx-key")?.value ?? "").trim();
    const range = document.getElementById("ocx-range")?.value ?? "7d";
    let normalized;
    try {
      normalized = normalizeOpenCodexUrl(rawUrl);
    } catch (err) {
      state.opencodexStatus = { kind: "err", text: err instanceof Error ? err.message : String(err) };
      render();
      return;
    }
    const headers = { Accept: "application/json" };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
      headers["x-opencodex-api-key"] = apiKey;
    }
    try {
      const mRes = await fetch(`${normalized.v1}/models`, { headers, redirect: "error" });
      if (mRes.type === "opaqueredirect" || (mRes.status >= 300 && mRes.status < 400)) {
        throw new Error(`Redirect rejected (HTTP ${mRes.status})`);
      }
      if (!mRes.ok) throw new Error(`HTTP ${mRes.status}`);
      const mData = await mRes.json().catch(() => ({}));
      const models = parseOpenCodexModelsResponse(mData);

      let usageSummary = null;
      for (const ep of [`${normalized.v1}/usage?range=${encodeURIComponent(range)}`, `${normalized.root}/api/usage?range=${encodeURIComponent(range)}`]) {
        try {
          const uRes = await fetch(ep, { headers, redirect: "error" });
          if (uRes.type === "opaqueredirect" || (uRes.status >= 300 && uRes.status < 400)) break;
          if (!uRes.ok) continue;
          const uData = await uRes.json().catch(() => null);
          const parsed = parseOpenCodexUsageReportJson(uData, "gateway-api");
          if (parsed) {
            usageSummary = parsed;
            break;
          }
        } catch (uErr) {
          if (/redirect/i.test(String(uErr))) break;
          // Try next endpoint
        }
      }

      state.opencodexModels = models;
      if (usageSummary) state.opencodexReport = usageSummary;
      state.opencodexStatus = { kind: "ok", text: fmt(t.ocxConnectedOk, { models: models.length }) };
      render();
    } catch {
      state.opencodexStatus = { kind: "err", text: t.ocxCorsHint };
      render();
    }
  });

  document.getElementById("btn-ocx-paste")?.addEventListener("click", () => {
    const t = I18N[state.locale];
    const text = (document.getElementById("ocx-paste")?.value ?? "").trim();
    if (!text) return;
    const res = parseAnyJsonl(text, { fileKey: "pasted-opencodex" });
    if (res.format === "opencodex-report" && res.opencodexSummary) {
      state.opencodexReport = res.opencodexSummary;
      state.opencodexStatus = { kind: "ok", text: t.ocxPasteOk };
      render();
      return;
    }
    if (res.format === "opencodex-models" && res.opencodexModels) {
      state.opencodexModels = res.opencodexModels;
      state.opencodexStatus = { kind: "ok", text: t.ocxPasteOk };
      render();
      return;
    }
    if (res.records.length > 0 || (res.opencodexEntries && res.opencodexEntries.length > 0)) {
      const wasLocal = state.mode === "local";
      const dedup = new Map(wasLocal ? state.records.map((r) => [r.id, r]) : []);
      for (const r of res.records) dedup.set(r.id, r);
      const ocxDedup = new Map(wasLocal ? state.opencodexEntries.map((e) => [e.id, e]) : []);
      for (const e of res.opencodexEntries ?? []) ocxDedup.set(e.id, e);
      state.mode = "local";
      state.records = [...dedup.values()];
      state.opencodexEntries = [...ocxDedup.values()];
      state.filesScanned = (wasLocal ? state.filesScanned : 0) + 1;
      state.opencodexStatus = { kind: "ok", text: t.ocxPasteOk };
      render();
      return;
    }
    state.opencodexStatus = { kind: "err", text: t.ocxPasteErr };
    render();
  });

  document.querySelectorAll("[data-copy-cmd]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cmd = btn.getAttribute("data-copy-cmd") || "";
      try {
        await navigator.clipboard.writeText(cmd);
        const old = btn.textContent;
        btn.textContent = I18N[state.locale].copied;
        setTimeout(() => {
          btn.textContent = old;
        }, 1400);
      } catch {
        // Ignore clipboard errors in restricted browsers
      }
    });
  });

  dashboard?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.preset) {
      state.preset = btn.dataset.preset;
      render();
      return;
    }
    if (btn.dataset.family) {
      state.family = btn.dataset.family;
      render();
      return;
    }
    if (btn.dataset.projectId) {
      state.projectId = state.projectId === btn.dataset.projectId ? null : btn.dataset.projectId;
      render();
      return;
    }
    if (btn.id === "clear-project-filter") {
      state.projectId = null;
      render();
      return;
    }

    const { rawReport, displayReport } = getEffectiveReport();
    const matched = state.records.filter((r) => {
      if (state.family !== "all" && r.family !== state.family) return false;
      if (state.projectId && r.projectId !== state.projectId) return false;
      return true;
    });

    if (btn.id === "btn-copy-digest") {
      const langs = displayReport.byLanguage ?? [];
  const topLang = langs[0] ?? null;
  const totalWork = displayReport.totals.totalWorkMs ?? displayReport.totals.wallClockMs;
  const codingMs = displayReport.totals.codingMs ?? 0;
  const codingSharePct = totalWork > 0 ? Math.min(100, Math.round((codingMs / totalWork) * 100)) : 0;
  const overlapMs = Math.max(0, codingMs + displayReport.totals.wallClockMs - totalWork);
  const codingCardHtml =
    codingMs > 0
      ? `<div class="card" id="coding-activity-card">
          <div class="card-head">
            <h2>${esc(t.codingCardTitle)}</h2>
            <span class="fam-badge">${esc(t.codingCardBadge)}</span>
          </div>
          <div class="kpi-grid">
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCoding)}</div>
              <div class="kpi-val num" id="kpi-coding">${esc(formatDurationMs(codingMs))}</div>
              <div class="muted num">${esc(fmt(t.kpiCodingSub, { events: displayReport.totals.codingEventCount ?? 0 }))}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiTotalWork)}</div>
              <div class="kpi-val num" id="kpi-total-work">${esc(formatDurationMs(totalWork))}</div>
              <div class="muted">${esc(t.kpiTotalWorkSub)}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiTopLang)}</div>
              <div class="kpi-val" id="kpi-top-lang">${esc(topLang ? topLang.language : "-")}</div>
              <div class="muted num">${esc(topLang ? `${formatDurationMs(topLang.codingMs)} · ${fmt(t.kpiTopLangSub, { count: langs.length })}` : "")}</div>
            </div>
            <div class="card kpi">
              <div class="muted">${esc(t.kpiCodingShare)}</div>
              <div class="kpi-val num" id="kpi-coding-share">${codingSharePct}%</div>
              <div class="muted num">${esc(fmt(t.kpiCodingShareSub, { overlap: formatDurationMs(overlapMs) }))}</div>
            </div>
          </div>
          ${
            langs.length > 0
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:12px" id="coding-language-chips">
                  ${langs
                    .slice(0, 8)
                    .map((l) => `<span class="fam-badge">${esc(l.language)} · ${esc(formatDurationMs(l.codingMs))}</span>`)
                    .join("")}
                </div>`
              : ""
          }
        </div>`
      : "";

  const digest = formatStandupDigest(displayReport);
      try {
        await navigator.clipboard.writeText(digest);
        const orig = btn.textContent;
        btn.textContent = I18N[state.locale].copied;
        setTimeout(() => {
          btn.textContent = orig;
        }, 1400);
      } catch {
        // Ignore clipboard failure
      }
    } else if (btn.id === "btn-share-card") {
      generateShareCardPng(displayReport);
    } else if (btn.id === "btn-export-md") {
      const res = formatTimeMarkdown(rawReport, { anonymizeProjects: state.anonymize });
      triggerDownload(`pulse-time-${state.preset}.md`, res.content, "text/markdown;charset=utf-8");
    } else if (btn.id === "btn-export-csv-sum") {
      const res = formatTimeCsv(rawReport, matched, "summary", { anonymizeProjects: state.anonymize });
      triggerDownload(`pulse-time-${state.preset}-summary.csv`, res.content, "text/csv;charset=utf-8");
    } else if (btn.id === "btn-export-csv-raw") {
      const res = formatTimeCsv(rawReport, matched, "raw", { anonymizeProjects: state.anonymize });
      triggerDownload(`pulse-time-${state.preset}-raw.csv`, res.content, "text/csv;charset=utf-8");
    } else if (btn.id === "btn-export-json") {
      const res = formatTimeJson(rawReport, matched, "summary", { anonymizeProjects: state.anonymize });
      triggerDownload(`pulse-time-${state.preset}.json`, res.content, "application/json;charset=utf-8");
    }
  });

  dashboard?.addEventListener("change", (e) => {
    if (e.target.id === "anonymize-toggle") {
      state.anonymize = Boolean(e.target.checked);
      render();
    }
  });
}

wireEvents();
if (LOCAL_ORIGIN) {
  render();
  void refreshLiveSnapshot();
  startLivePolling();
} else {
  loadSample();
}
