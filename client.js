window.__ModuleLoader__.load({
  id: 'dsh-context-compressor',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-context-compressor';
    const SETTINGS_PATH = 'api/dsh-context-compressor';
    const DEFAULT_BOUNDS = Object.freeze({ min: 10, max: 95, defaultValue: 15 });

    const zh = Object.freeze({
      nav: '上下文压缩',
      title: 'DSH 上下文压缩',
      badge: 'Host 全局',
      intro: '在 Host 层提前压缩上下文，不依赖专用预设；设置和统计与 DSH Go 原生面板共享。',
      refresh: '刷新',
      retry: '重试',
      loading: '正在读取状态…',
      loadFailed: '读取设置失败，请稍后重试。',
      working: '正在处理…',
      saved: '设置已保存',
      saveFailed: '保存失败，请刷新确认当前值。',
      staleData: '读取设置失败，当前显示上次结果；刷新成功前不能修改。',
      controlTitle: '压缩控制',
      enableLabel: '启用省流模式',
      enableDesc: '只控制提前和空闲自动压缩。关闭后这些触发停止；宿主自身的自动压缩、Host 层的工具输出压缩和 PTC 折叠保持原配置。',
      thresholdLabel: '提前压缩阈值',
      thresholdDesc: '占模型上下文窗口的百分比（{min}–{max}）。达到该值且早于宿主自动压缩阈值时，插件会提前触发压缩；调高不会推迟宿主原有的自动压缩。默认 {defaultValue}%。',
      thresholdApply: '应用',
      thresholdRestore: '恢复 {value}%',
      thresholdInvalid: '请输入 {min}–{max} 的整数。',
      thresholdFoot: '修改后点「应用」，或按回车保存。',
      statsTitle: '累计统计',
      savedLabel: '累计减少 tokens',
      summariesLabel: '摘要次数',
      prunesLabel: '工具输出预剪次数',
      lastLabel: '最近动作',
      lastSummary: '提前压缩',
      lastPrune: '工具输出预剪',
      noActions: '暂无引擎动作记录',
      statsNote: '统计来自本机引擎的 token 计量；本页只展示汇总数字。本机统计文件记录计数、时间、最近动作和会话 ID，不保存摘要正文；这些数字不等同于服务商账单。',
      unknownTime: '未知时间',
      manualHint: '手动压缩当前会话，请使用 DSH 自带的 /compact 命令。',
      footerNote: '设置全局生效；开关修改后立即保存，阈值需点「应用」或按回车保存。',
    });

    const en = Object.freeze({
      nav: 'Context compression',
      title: 'DSH Context Compressor',
      badge: 'Host-wide',
      intro: 'Compresses context early at the Host layer without a special preset. Settings and statistics are shared with the DSH Go native panel.',
      refresh: 'Refresh',
      retry: 'Retry',
      loading: 'Loading status…',
      loadFailed: 'Could not load settings. Try again.',
      working: 'Working…',
      saved: 'Settings saved',
      saveFailed: 'Could not save settings. Refresh to confirm the current value.',
      staleData: 'Could not refresh settings. Showing the last result; editing is disabled until a refresh succeeds.',
      controlTitle: 'Compression controls',
      enableLabel: 'Enable compression mode',
      enableDesc: 'Controls early and idle auto-compaction only. When off, those triggers stop. The host\'s own auto-compaction plus Host-level tool-output reduction and PTC folding keep their configuration.',
      thresholdLabel: 'Early-compression threshold',
      thresholdDesc: 'Percentage of the model context window ({min}–{max}). The plugin runs early once pressure reaches this value and before the host\'s own auto-compaction threshold; raising it never delays the host\'s automatic compaction. Default: {defaultValue}%.',
      thresholdApply: 'Apply',
      thresholdRestore: 'Reset to {value}%',
      thresholdInvalid: 'Enter a whole number from {min} to {max}.',
      thresholdFoot: 'Use Apply or press Enter to save.',
      statsTitle: 'Cumulative statistics',
      savedLabel: 'Tokens reduced',
      summariesLabel: 'Summaries',
      prunesLabel: 'Tool-output prunes',
      lastLabel: 'Last action',
      lastSummary: 'Early compression',
      lastPrune: 'Tool-output prune',
      noActions: 'No engine actions yet',
      statsNote: 'Counts come from local engine token measurements, and this page shows only aggregate numbers. The local stats file records counts, times, recent actions, and session IDs, but never summary text. These figures are not provider billing.',
      unknownTime: 'Unknown time',
      manualHint: 'To compact the current session manually, use the built-in /compact command in DSH.',
      footerNote: 'Settings apply globally. Switch changes save immediately; threshold changes use Apply or Enter.',
    });

    const STYLE = `
.dcc-section,
.dcc-section * {
  box-sizing: border-box;
}
.dcc-section {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 22px;
}
.dcc-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.dcc-headerText {
  flex: 1 1 240px;
  min-width: 0;
}
.dcc-titleRow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dcc-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 18px;
  line-height: 28px;
  font-weight: 500;
}
.dcc-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  font-weight: 500;
  white-space: nowrap;
}
.dcc-intro {
  max-width: 70ch;
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 22px;
}
.dcc-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dcc-groupTitle {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
}
.dcc-card {
  padding: 0 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
}
.dcc-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 0;
  flex-wrap: wrap;
}
.dcc-rowSwitch {
  flex-wrap: nowrap;
}
.dcc-rowThreshold {
  padding-bottom: 8px;
}
.dcc-rowText {
  flex: 1 1 220px;
  min-width: 0;
}
.dcc-label {
  display: block;
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}
label.dcc-label {
  cursor: pointer;
}
.dcc-desc {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.dcc-divider {
  height: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dcc-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.dcc-button:disabled,
.dcc-link:disabled,
.dcc-switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.dcc-button:focus-visible,
.dcc-switch:focus-visible,
.dcc-link:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dcc-buttonPrimary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.dcc-buttonPrimary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}
.dcc-buttonGhost {
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
.dcc-buttonGhost:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dcc-switch {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-start;
  width: 36px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  cursor: pointer;
  transition: background-color 120ms ease;
}
.dcc-switch[aria-checked='true'] {
  background: var(--dsw-alias-brand-primary);
}
.dcc-switchThumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-switch-thumb);
  transition: transform 120ms ease, background-color 120ms ease;
}
.dcc-switch[aria-checked='true'] .dcc-switchThumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(16px);
}
.dcc-thresholdControls {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dcc-numberWrap {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.dcc-numberWrap:focus-within {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dcc-numberWrapInvalid {
  border-color: var(--dsw-alias-state-error-primary);
}
.dcc-numberWrapDisabled {
  opacity: 0.55;
}
.dcc-input {
  width: 48px;
  height: 22px;
  margin: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  appearance: textfield;
  -moz-appearance: textfield;
}
.dcc-input::-webkit-outer-spin-button,
.dcc-input::-webkit-inner-spin-button {
  margin: 0;
  -webkit-appearance: none;
}
.dcc-input:disabled {
  cursor: not-allowed;
}
.dcc-percent {
  margin-left: 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.dcc-thresholdFoot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 16px;
  flex-wrap: wrap;
}
.dcc-hint {
  flex: 1 1 200px;
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 20px;
}
.dcc-hintError {
  color: var(--dsw-alias-state-error-primary);
}
.dcc-link {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  text-decoration: underline;
  text-underline-offset: 2px;
  white-space: nowrap;
  cursor: pointer;
}
.dcc-link:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.dcc-feedback {
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.dcc-feedbackOk {
  color: var(--dsw-alias-state-success-primary);
}
.dcc-feedbackError {
  color: var(--dsw-alias-state-error-primary);
}
.dcc-stateCard {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  flex-wrap: wrap;
}
.dcc-statsGrid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 16px 0;
}
.dcc-metric {
  min-width: 0;
  padding: 0 12px;
}
.dcc-metric:first-child {
  padding-left: 0;
}
.dcc-metric + .dcc-metric {
  border-left: 0.5px solid var(--dsw-alias-border-l2);
}
.dcc-metricValue {
  color: var(--dsw-alias-label-primary);
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dcc-metricLabel {
  margin-top: 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dcc-last {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 14px 0;
  flex-wrap: wrap;
}
.dcc-lastLabel {
  flex: 0 0 84px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.dcc-lastBody {
  flex: 1 1 220px;
  min-width: 0;
}
.dcc-lastMain {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.dcc-lastDetail {
  margin-top: 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.dcc-statsNote {
  margin: 0;
  padding: 12px 0 16px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 20px;
}
.dcc-notes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dcc-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 20px;
}
@media (max-width: 560px) {
  .dcc-statsGrid {
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .dcc-metric {
    padding: 0;
  }
  .dcc-metric + .dcc-metric {
    border-left: 0;
    border-top: 0.5px solid var(--dsw-alias-border-l2);
    padding-top: 12px;
  }
  .dcc-lastLabel {
    flex-basis: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dcc-switch,
  .dcc-switchThumb {
    transition: none;
  }
}
`;

    function formatScaled(value) {
      const rounded = Math.round(value * 10) / 10;
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    }

    function formatTokens(value) {
      if (!Number.isFinite(value) || value <= 0) return '0';
      const units = [
        { size: 1e9, suffix: 'B' },
        { size: 1e6, suffix: 'M' },
        { size: 1e3, suffix: 'K' },
      ];
      for (let index = 0; index < units.length; index += 1) {
        const unit = units[index];
        if (value < unit.size) continue;
        const scaled = Math.round((value / unit.size) * 10) / 10;
        if (scaled >= 1000 && index > 0) {
          const bigger = units[index - 1];
          return `${formatScaled(value / bigger.size)}${bigger.suffix}`;
        }
        return `${formatScaled(scaled)}${unit.suffix}`;
      }
      return String(Math.round(value));
    }

    function formatTimestamp(value) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      const pad = (part) => String(part).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function normalizeState(value) {
      if (!value || typeof value !== 'object') throw new Error('invalid_response');
      const settings = value.settings;
      if (
        !settings ||
        typeof settings.enabled !== 'boolean' ||
        typeof settings.threshold !== 'number' ||
        !Number.isFinite(settings.threshold)
      ) {
        throw new Error('invalid_response');
      }
      const b = value.bounds;
      const bounds =
        b &&
        typeof b === 'object' &&
        Number.isInteger(b.min) &&
        Number.isInteger(b.max) &&
        Number.isInteger(b.defaultValue) &&
        b.min <= b.max
          ? { min: b.min, max: b.max, defaultValue: b.defaultValue }
          : DEFAULT_BOUNDS;
      return {
        settings: { enabled: settings.enabled, threshold: settings.threshold },
        stats: value.stats && typeof value.stats === 'object' ? value.stats : null,
        bounds,
      };
    }

    async function requestSettings(method, payload, signal) {
      const headers = { accept: 'application/json' };
      const init = {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        signal,
      };
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(payload);
      }
      const response = await fetch(SETTINGS_PATH, init);
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok) {
        const code = body && typeof body.error === 'string' ? body.error : null;
        const error = new Error(code || `HTTP ${response.status}`);
        error.code = code;
        error.status = response.status;
        throw error;
      }
      return normalizeState(body);
    }

    function CompressorIcon({ size = 16, active = false }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: active ? 2 : 1.75,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M13 2 4.5 13.5H11l-1 8.5L19.5 10H13z' }),
      );
    }

    function CompressorSection({ t }) {
      const baseId = React.useId();
      const enableDescId = `${baseId}-enable-desc`;
      const thresholdInputId = `${baseId}-threshold`;
      const thresholdDescId = `${baseId}-threshold-desc`;
      const thresholdMessageId = `${baseId}-threshold-message`;

      const aliveRef = React.useRef(true);
      const controllerRef = React.useRef(null);
      const noticeTimerRef = React.useRef(null);

      const [data, setData] = React.useState(null);
      const [status, setStatus] = React.useState('loading');
      const [draft, setDraft] = React.useState('');
      const [pending, setPending] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const [failure, setFailure] = React.useState(null);

      const isCurrent = (controller) =>
        aliveRef.current && controllerRef.current === controller;

      function showNotice(key) {
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        setNotice(key);
        noticeTimerRef.current = setTimeout(() => {
          noticeTimerRef.current = null;
          if (aliveRef.current) setNotice(null);
        }, 2500);
      }

      async function load({ initial = false } = {}) {
        if (controllerRef.current) controllerRef.current.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        const preserveDraft = !initial && draftDiffers;
        if (initial) setStatus('loading');
        else setPending(true);
        setFailure(null);
        setNotice(null);
        try {
          const next = await requestSettings('GET', undefined, controller.signal);
          if (!isCurrent(controller)) return;
          setData(next);
          if (!preserveDraft) setDraft(String(next.settings.threshold));
          setStatus('ready');
          setFailure(null);
        } catch (error) {
          if (!isCurrent(controller) || error?.name === 'AbortError') return;
          if (initial) setStatus('error');
          else setFailure(data ? 'staleData' : 'loadFailed');
        } finally {
          if (isCurrent(controller)) {
            controllerRef.current = null;
            if (!initial) setPending(false);
          }
        }
      }

      async function mutate(payload) {
        if (pending) return;
        if (controllerRef.current) controllerRef.current.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        const preserveDraft = payload.action === 'setEnabled' && draftDiffers;
        setPending(true);
        setFailure(null);
        setNotice(null);
        try {
          const next = await requestSettings('POST', payload, controller.signal);
          if (!isCurrent(controller)) return;
          setData(next);
          if (!preserveDraft) setDraft(String(next.settings.threshold));
          setStatus('ready');
          showNotice('saved');
        } catch (error) {
          if (!isCurrent(controller) || error?.name === 'AbortError') return;
          setFailure('saveFailed');
        } finally {
          if (isCurrent(controller)) {
            controllerRef.current = null;
            setPending(false);
          }
        }
      }

      React.useEffect(() => {
        aliveRef.current = true;
        void load({ initial: true });
        return () => {
          aliveRef.current = false;
          if (controllerRef.current) controllerRef.current.abort();
          controllerRef.current = null;
          if (noticeTimerRef.current !== null) {
            clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = null;
          }
        };
        // The initial load only uses stable setters and refs.
      }, []);

      const bounds = data?.bounds ?? DEFAULT_BOUNDS;
      const enabled = data?.settings.enabled === true;
      const threshold = data?.settings.threshold;
      const stale = failure === 'staleData';
      const editingDisabled = pending || stale;
      const draftDiffers = typeof threshold === 'number' && draft !== String(threshold);
      const stats = data?.stats ?? null;
      const totals = stats && typeof stats.totals === 'object' ? stats.totals : {};
      const saved = Number(totals.savedTokens) || 0;
      const summaries = Number(totals.summaryEvents) || 0;
      const prunes = Number(totals.pruneEvents) || 0;

      const last = stats && stats.last && typeof stats.last === 'object' ? stats.last : null;
      const lastKind =
        last?.kind === 'summary' ? t('lastSummary') : last?.kind === 'prune' ? t('lastPrune') : null;
      const lastParts = [];
      if (lastKind) lastParts.push(lastKind);
      if (last) {
        lastParts.push(
          Number.isFinite(last.at) ? formatTimestamp(last.at) || t('unknownTime') : t('unknownTime'),
        );
        if (Number.isFinite(last.savedTokens) && last.savedTokens > 0) {
          lastParts.push(`−${formatTokens(last.savedTokens)} tokens`);
        }
      }
      const lastText = lastKind ? lastParts.join(' · ') : t('noActions');
      let lastDetail = null;
      if (last && Number.isFinite(last.beforeTokens) && Number.isFinite(last.afterTokens)) {
        lastDetail = `${formatTokens(last.beforeTokens)} → ${formatTokens(last.afterTokens)}`;
        if (Number.isFinite(last.savedPercent)) {
          lastDetail += ` · −${Math.max(0, last.savedPercent).toFixed(1)}%`;
        }
      }

      const hasDraft = draft.trim() !== '';
      const parsedThreshold = Number(draft);
      const thresholdValid =
        hasDraft &&
        Number.isInteger(parsedThreshold) &&
        parsedThreshold >= bounds.min &&
        parsedThreshold <= bounds.max;
      const thresholdInvalid = hasDraft && !thresholdValid;
      const thresholdDirty = thresholdValid && draftDiffers;

      function applyThreshold() {
        if (!data || pending || !thresholdValid || !thresholdDirty) return;
        void mutate({ action: 'setThreshold', threshold: parsedThreshold });
      }

      function metric(label, value, raw) {
        return h(
          'div',
          { className: 'dcc-metric' },
          h('div', { className: 'dcc-metricValue', title: raw }, value),
          h('div', { className: 'dcc-metricLabel' }, label),
        );
      }

      const inputWrapClass = [
        'dcc-numberWrap',
        thresholdInvalid ? 'dcc-numberWrapInvalid' : '',
        editingDisabled ? 'dcc-numberWrapDisabled' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const controlSection = h(
        'section',
        { className: 'dcc-group' },
        h('h3', { className: 'dcc-groupTitle' }, t('controlTitle')),
        h(
          'div',
          { className: 'dcc-card' },
          h(
            'div',
            { className: 'dcc-row dcc-rowSwitch' },
            h(
              'div',
              { className: 'dcc-rowText' },
              h('div', { className: 'dcc-label' }, t('enableLabel')),
              h('div', { className: 'dcc-desc', id: enableDescId }, t('enableDesc')),
            ),
            h(
              'button',
              {
                type: 'button',
                role: 'switch',
                className: 'dcc-switch',
                'aria-checked': enabled,
                'aria-label': t('enableLabel'),
                'aria-describedby': enableDescId,
                disabled: editingDisabled,
                onClick: () => {
                  void mutate({ action: 'setEnabled', enabled: !enabled });
                },
              },
              h('span', { className: 'dcc-switchThumb' }),
            ),
          ),
          h('div', { className: 'dcc-divider' }),
          h(
            'div',
            { className: 'dcc-row dcc-rowThreshold' },
            h(
              'div',
              { className: 'dcc-rowText' },
              h(
                'label',
                { className: 'dcc-label', htmlFor: thresholdInputId },
                t('thresholdLabel'),
              ),
              h(
                'p',
                { className: 'dcc-desc', id: thresholdDescId },
                t('thresholdDesc', {
                  min: bounds.min,
                  max: bounds.max,
                  defaultValue: bounds.defaultValue,
                }),
              ),
            ),
            h(
              'div',
              { className: 'dcc-thresholdControls' },
              h(
                'div',
                { className: inputWrapClass },
                h('input', {
                  id: thresholdInputId,
                  className: 'dcc-input',
                  type: 'number',
                  inputMode: 'numeric',
                  min: bounds.min,
                  max: bounds.max,
                  step: 1,
                  value: draft,
                  disabled: editingDisabled,
                  'aria-invalid': thresholdInvalid,
                  'aria-describedby': `${thresholdDescId} ${thresholdMessageId}`,
                  onChange: (event) => {
                    setDraft(event.target.value);
                  },
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    applyThreshold();
                  },
                }),
                h('span', { className: 'dcc-percent', 'aria-hidden': 'true' }, '%'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dcc-button dcc-buttonPrimary',
                  disabled: editingDisabled || !thresholdDirty,
                  onClick: applyThreshold,
                },
                t('thresholdApply'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'dcc-thresholdFoot' },
            h(
              'span',
              {
                id: thresholdMessageId,
                className: thresholdInvalid ? 'dcc-hint dcc-hintError' : 'dcc-hint',
                role: thresholdInvalid ? 'alert' : undefined,
              },
              thresholdInvalid
                ? t('thresholdInvalid', { min: bounds.min, max: bounds.max })
                : t('thresholdFoot'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dcc-link',
                disabled: editingDisabled || threshold === bounds.defaultValue,
                onClick: () => {
                  void mutate({ action: 'resetThreshold' });
                },
              },
              t('thresholdRestore', { value: bounds.defaultValue }),
            ),
          ),
        ),
        pending
          ? h('div', { className: 'dcc-feedback', role: 'status' }, t('working'))
          : null,
        !pending && !failure && notice
          ? h('div', { className: 'dcc-feedback dcc-feedbackOk', role: 'status' }, t(notice))
          : null,
        !pending && failure
          ? h(
              'div',
              { className: 'dcc-feedback dcc-feedbackError', role: 'alert' },
              t(failure),
            )
          : null,
      );

      const statsSection = h(
        'section',
        { className: 'dcc-group' },
        h('h3', { className: 'dcc-groupTitle' }, t('statsTitle')),
        h(
          'div',
          { className: 'dcc-card' },
          h(
            'div',
            { className: 'dcc-statsGrid' },
            metric(t('savedLabel'), saved > 0 ? `−${formatTokens(saved)}` : '0', String(saved)),
            metric(t('summariesLabel'), String(summaries), String(summaries)),
            metric(t('prunesLabel'), String(prunes), String(prunes)),
          ),
          h('div', { className: 'dcc-divider' }),
          h(
            'div',
            { className: 'dcc-last' },
            h('div', { className: 'dcc-lastLabel' }, t('lastLabel')),
            h(
              'div',
              { className: 'dcc-lastBody' },
              h('div', { className: 'dcc-lastMain' }, lastText),
              lastDetail ? h('div', { className: 'dcc-lastDetail' }, lastDetail) : null,
            ),
          ),
          h('div', { className: 'dcc-divider' }),
          h('p', { className: 'dcc-statsNote' }, t('statsNote')),
        ),
      );

      let body;
      if (status === 'loading') {
        body = h('div', { className: 'dcc-stateCard', role: 'status' }, t('loading'));
      } else if (status === 'error' || !data) {
        body = h(
          'div',
          { className: 'dcc-stateCard', role: 'alert' },
          h('span', null, t('loadFailed')),
          h(
            'button',
            {
              type: 'button',
              className: 'dcc-button dcc-buttonPrimary',
              onClick: () => {
                void load({ initial: true });
              },
            },
            t('retry'),
          ),
        );
      } else {
        body = h(
          React.Fragment,
          null,
          controlSection,
          statsSection,
          h(
            'div',
            { className: 'dcc-notes' },
            h('p', { className: 'dcc-note' }, t('manualHint')),
            h('p', { className: 'dcc-note' }, t('footerNote')),
          ),
        );
      }

      return h(
        'div',
        {
          className: 'dcc-section',
          'aria-busy': status === 'loading' || pending,
        },
        h('style', null, STYLE),
        h(
          'div',
          { className: 'dcc-header' },
          h(
            'div',
            { className: 'dcc-headerText' },
            h(
              'div',
              { className: 'dcc-titleRow' },
              h('h2', { className: 'dcc-title' }, t('title')),
              h('span', { className: 'dcc-badge' }, t('badge')),
            ),
            h('p', { className: 'dcc-intro' }, t('intro')),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dcc-button dcc-buttonGhost',
              disabled: pending || status !== 'ready' || !data,
              onClick: () => {
                void load({ initial: false });
              },
            },
            t('refresh'),
          ),
        ),
        body,
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'dsh-context-compressor: Web dictionaries',
        );
        const t = ctx.locale.bind(NS);
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'context-compressor',
              order: 60,
              label: () => t('nav'),
              locale: NS,
            },
            CompressorSection,
          ),
        );
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: 'context-compressor',
              order: 60,
            },
            CompressorIcon,
          ),
        );
      },
    };
  },
});
