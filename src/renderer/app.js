'use strict';

(function () {
  const $ = (id) => document.getElementById(id);

  const TAG_LABELS = {
    clarified_goal: '明确目标',
    specified_deliverable: '明确交付物',
    structured_constraints: '补充约束',
    acceptance_criteria: '验收标准',
    attached_context: '引用附件',
    expert_style: '专家风格',
    assumptions_marked: '标注假设'
  };

  const KIND_LABELS = {
    pdf: 'PDF', docx: 'DOC', xlsx: 'XLS', text: 'TXT', image: 'IMG',
    pptx: 'PPT', zip: 'ZIP', ole: 'OLE', unknown: 'FILE'
  };

  const state = {
    phase: 'idle', // idle | recording | transcribing | optimizing | reviewing | dispatching
    targets: [],
    targetId: '',
    settings: null,
    hasApiKey: false,
    shortcutStatus: { ok: false, accelerator: '', error: '' },
    catalog: [],
    catalogSource: 'local',
    transcript: '',
    optimized: '',
    optimization: null,
    manualEdited: false,
    stale: false,
    expert: null,
    expertLocked: null, // null=自动 | 'manual' | 'none'
    expertMatch: null,
    expertScore: null,
    expertReason: '',
    files: [],
    drafts: [],
    draftId: null,
    draftCreatedAt: 0,
    dlp: [],
    redacted: false,
    lastResult: null,
    optimizeToken: 0,
    autoOptimizeTimer: null,
    draftTimer: null,
    recorder: null,
    mediaStream: null,
    chunks: [],
    recordingMime: '',
    recordTimer: null,
    recordStartedAt: 0,
    discardRecording: false,
    clearKeyFlag: false
  };

  // ---------------- 工具 ----------------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtShortcut(accel) {
    return String(accel || '').split('+').map((p) => {
      const map = { Alt: '⌥', Option: '⌥', Command: '⌘', CommandOrControl: '⌘', Control: '⌃', Shift: '⇧', Space: 'Space' };
      return map[p] || p;
    }).join(' ');
  }

  function fmtBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function fmtClock(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function fmtDateTime(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}-${d.getDate()} ${fmtClock(ts)}`;
  }

  function fmtDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  function hashText(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
    return (h >>> 0).toString(16);
  }

  let toastTimer = null;
  function toast(msg, ms) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms || 2800);
  }

  function setAsrStatus(text, cls) {
    const el = $('asrStatus');
    el.textContent = text || '';
    el.className = 'status-inline' + (cls ? ' ' + cls : '');
  }

  function currentTarget() {
    return state.targets.find((t) => t.id === state.targetId) || null;
  }

  function parsedFiles() {
    return state.files.filter((f) => f.status === 'parsed' || f.status === 'metadata_only');
  }

  // ---------------- 渲染 ----------------

  function renderTargetSelect() {
    const sel = $('targetSelect');
    sel.innerHTML = state.targets.map((t) => {
      const suffix = t.installed ? `已安装 v${t.version || '?'}` : '未检测到';
      return `<option value="${esc(t.id)}">${esc(t.label)}（${esc(suffix)}）</option>`;
    }).join('');
    sel.value = state.targetId;
    const dot = $('targetDot');
    const t = currentTarget();
    dot.className = 'target-dot ' + (t && t.installed ? 'ok' : 'missing');
    dot.title = t && t.installed ? `已检测到 ${t.appPath}` : '未检测到该版本 WorkBuddy';
  }

  function renderShortcutLabels() {
    const label = fmtShortcut(state.settings ? state.settings.shortcut : 'Alt+Space');
    $('shortcutLabel').textContent = label;
    $('shortcutLabel2').textContent = label;
  }

  function renderRecord() {
    const btn = $('btnRecord');
    const title = $('recordTitle');
    const indicator = $('recIndicator');
    const timer = $('recordTimer');
    btn.classList.toggle('recording', state.phase === 'recording');
    btn.disabled = state.phase === 'transcribing' || state.phase === 'dispatching';
    indicator.hidden = state.phase !== 'recording';
    if (state.phase === 'recording') {
      title.textContent = '正在录音…再按一次快捷键停止';
    } else if (state.phase === 'transcribing') {
      title.textContent = '正在转写语音…';
    } else if (state.phase === 'optimizing') {
      title.textContent = '正在优化提示词…';
    } else if (state.phase === 'dispatching') {
      title.textContent = '正在预填到 WorkBuddy…';
    } else {
      title.textContent = '按下快捷键，随时开口说';
    }
    if (state.phase !== 'recording') {
      timer.textContent = fmtDuration(0);
    }
  }

  function renderTranscript() {
    const meta = $('transcriptMeta');
    meta.textContent = state.transcript ? `${state.transcript.length} 字 · 可直接编辑` : '可直接编辑，或手动输入文字';
    $('rawLen').textContent = `${state.transcript.length} 字`;
    const rawView = $('rawView');
    rawView.textContent = state.transcript || '—';
  }

  function renderOptimize() {
    const badge = $('optimizeBadge');
    const optState = $('optState');
    const optInput = $('optimizedInput');
    const opt = state.optimization;

    if (state.phase === 'optimizing') {
      badge.textContent = '优化中…';
      badge.className = 'badge';
    } else if (opt && opt.mode === 'llm') {
      badge.textContent = 'AI 优化';
      badge.className = 'badge ai';
    } else if (opt && opt.mode === 'template') {
      badge.textContent = '模板优化（安全兜底）';
      badge.className = 'badge template';
    } else {
      badge.textContent = '等待输入';
      badge.className = 'badge';
    }

    if (state.manualEdited) optState.textContent = '已人工编辑 · 不再自动覆盖';
    else if (opt && opt.mode === 'llm') optState.textContent = 'AI 生成';
    else if (opt && opt.mode === 'template') optState.textContent = '本地模板生成';

    if (optInput.value !== state.optimized) optInput.value = state.optimized;

    // 变化标签
    const tagsEl = $('changeTags');
    const tags = [];
    if (opt && Array.isArray(opt.change_tags)) {
      opt.change_tags.forEach((code) => { if (TAG_LABELS[code]) tags.push(`<span class="tag-chip">${esc(TAG_LABELS[code])}</span>`); });
    }
    if (state.manualEdited) tags.push('<span class="tag-chip" style="background:#e0f2fe;color:#075985">已人工编辑</span>');
    tagsEl.innerHTML = tags.join('');

    // 假设
    const asEl = $('assumptions');
    if (opt && Array.isArray(opt.assumptions_for_review) && opt.assumptions_for_review.length > 0) {
      asEl.innerHTML = `<div class="assumptions-title">AI 补充的假设（请核对）</div><ul>${opt.assumptions_for_review.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`;
    } else if (opt && opt.mode === 'template' && opt.fallbackReason) {
      asEl.innerHTML = `<div class="assumptions-title">兜底原因</div><div style="font-size:12px;color:var(--text-2)">${esc(opt.fallbackReason)}</div>`;
    } else {
      asEl.innerHTML = '';
    }

    $('staleBanner').hidden = !state.stale;
    const busy = state.phase === 'recording' || state.phase === 'transcribing' || state.phase === 'optimizing';
    $('btnReoptimize').disabled = !state.transcript.trim() || busy;
    $('btnReoptimize').textContent = state.phase === 'optimizing' ? '优化中…' : '重新优化';
  }

  function renderFiles() {
    const list = $('fileList');
    if (state.files.length === 0) { list.innerHTML = ''; return; }
    list.innerHTML = state.files.map((f) => {
      const icon = KIND_LABELS[f.kind] || (f.ext ? f.ext.toUpperCase().slice(0, 4) : 'FILE');
      let meta = '';
      let err = false;
      if (f.status === 'pending') meta = '解析中…';
      else if (f.status === 'rejected') { meta = f.reason || '已拒绝'; err = true; }
      else if (f.status === 'metadata_only') meta = f.note || '仅作为附件引用';
      else {
        const parts = ['已解析'];
        if (f.meta && f.meta.pages) parts.push(`${f.meta.pages} 页`);
        if (f.meta && f.meta.sheets) parts.push(`${f.meta.sheets} 个工作表`);
        if (typeof f.text === 'string' && f.text) parts.push(`${f.text.length} 字符`);
        meta = parts.join(' · ');
        if (f.note) meta += ` · ${f.note}`;
      }
      const size = f.size ? fmtBytes(f.size) : '';
      const dlp = (f.dlp || []).map((d) => `<span class="dlp-chip">⚠ 疑似${esc(d.label)} ×${d.count}</span>`).join('');
      const excerpt = f.status === 'parsed' && f.excerpt
        ? `<div class="file-excerpt">${esc(f.excerpt.slice(0, 150))}${f.text.length > 150 ? '…' : ''}</div>` : '';
      return `<div class="file-card ${f.status === 'rejected' ? 'rejected' : ''}">
        <div class="file-icon">${esc(icon)}</div>
        <div class="file-body">
          <div class="file-name">${esc(f.name)}</div>
          <div class="file-meta ${err ? 'err' : ''}">${esc(size)}${size ? ' · ' : ''}${esc(meta)}</div>
          ${dlp ? `<div class="file-dlp">${dlp}</div>` : ''}
          ${excerpt}
        </div>
        <button class="file-remove" data-remove-file="${esc(f.id)}" title="移除文件" aria-label="移除文件">✕</button>
      </div>`;
    }).join('');
  }

  function confLevel(score) {
    if (score >= 0.8) return 'high';
    if (score >= 0.5) return 'mid';
    return 'low';
  }

  function renderExpert() {
    const area = $('expertArea');
    const ex = state.expert;
    const match = state.expertMatch;

    if (ex) {
      const isTeam = ex.expertType === 'team';
      const typeLabel = isTeam ? `专家团 · ${ex.memberCount} 位成员` : '单专家';
      const score = typeof state.expertScore === 'number' ? state.expertScore : null;
      const confHtml = score !== null
        ? `<span class="conf ${confLevel(score)}"><span class="conf-bar"><i style="width:${Math.round(score * 100)}%"></i></span>匹配度 ${score.toFixed(2)}</span>`
        : '<span class="expert-type">手动选择</span>';
      const reason = state.expertReason ? `<div class="expert-reason">${esc(state.expertReason)}</div>` : '';
      area.innerHTML = `<div class="expert-card">
        <div class="expert-avatar">${esc((ex.displayName || '专').slice(0, 1))}</div>
        <div class="expert-main">
          <div class="expert-name-row">
            <span class="expert-name">${esc(ex.displayName)}</span>
            <span class="expert-type ${isTeam ? 'team' : ''}">${esc(typeLabel)}</span>
            ${confHtml}
            <span class="bind-note">需在 WorkBuddy 内手动选择</span>
          </div>
          ${ex.profession ? `<div class="expert-prof">${esc(ex.profession)}</div>` : ''}
          ${ex.description ? `<div class="expert-desc">${esc(ex.description)}</div>` : ''}
          ${reason}
          <div class="expert-actions">
            <button class="ghost-btn" data-action="remove-expert">移除专家（按通用助手）</button>
          </div>
        </div>
      </div>`;
      return;
    }

    if (match && match.decision === 'suggest' && match.candidates && match.candidates.length > 0) {
      const cands = match.candidates.map((c) => `<button class="cand-btn" data-action="pick-candidate" data-id="${esc(c.expert.id)}">
        <span><span class="cand-name">${esc(c.expert.displayName)}</span><br><span class="cand-sub">${esc(c.expert.profession || '')}${c.expert.expertType === 'team' ? ` · 专家团 ${c.expert.memberCount} 位成员` : ''}</span></span>
        <span class="cand-score">${Number(c.score).toFixed(2)}</span>
      </button>`).join('');
      area.innerHTML = `<div class="expert-empty">未自动绑定专家（最高匹配度 ${Number(match.topScore || 0).toFixed(2)} 低于 0.80 阈值）。可点击候选手动选择，或保持通用助手：</div><div class="cand-list">${cands}</div>`;
    } else if (match) {
      area.innerHTML = `<div class="expert-empty">未找到匹配度足够的专家（最高 ${Number(match.topScore || 0).toFixed(2)}），将按通用助手处理。也可以在右上角手动选择专家。</div>`;
    } else {
      area.innerHTML = '<div class="expert-empty">说话或输入底稿后，会自动从本机 WorkBuddy 专家目录中匹配推荐。</div>';
    }
  }

  function rebuildExpertSelect() {
    const sel = $('expertSelect');
    const opts = ['<option value="">手动选择专家…</option>'].concat(state.catalog.map((e) => {
      const suffix = e.expertType === 'team' ? ' · 专家团' : '';
      return `<option value="${esc(e.id)}">${esc(e.displayName)}${suffix}</option>`;
    }));
    sel.innerHTML = opts.join('');
    sel.value = '';
  }

  function renderDispatch() {
    const info = $('dispatchInfo');
    const btn = $('btnDispatch');
    const banner = $('resultBanner');
    const target = currentTarget();
    const targetLabel = target ? target.label : 'WorkBuddy';

    if (!state.transcript.trim() && !state.optimized.trim()) {
      info.innerHTML = `完成录音并生成优化稿后，可预填到 <strong>${esc(targetLabel)}</strong>。`;
    } else {
      const parts = [];
      parts.push(`目标：<strong>${esc(targetLabel)}</strong>${target && target.installed ? `（已安装 v${esc(target.version || '?')}）` : '（<span style="color:#be123c">未检测到，无法预填</span>）'}`);
      parts.push(`优化稿 ${state.optimized.length} 字`);
      parts.push(state.expert ? `推荐专家：${esc(state.expert.displayName)}（需在 WorkBuddy 内手动选择）` : '未绑定专家（通用助手）');
      const pf = parsedFiles();
      if (pf.length > 0) parts.push(`上下文文件 ${pf.length} 个`);
      if (state.manualEdited) parts.push('已人工编辑');
      info.innerHTML = parts.join(' · ') + (state.stale ? ' · <span style="color:var(--warn)">优化稿已过期，请重新优化</span>' : '');
    }

    const busy = state.phase === 'dispatching';
    btn.disabled = !canDispatch();
    btn.textContent = busy ? '正在预填…' : `预填到 ${target ? target.label : 'WorkBuddy'}（需手动发送）`;

    if (state.lastResult && (state.optimized || state.transcript)) {
      const r = state.lastResult;
      banner.hidden = false;
      banner.className = 'result-banner ' + (r.ok ? 'ok' : (r.method === 'clipboard_only' ? 'warn' : 'err'));
      banner.textContent = r.message || (r.ok ? '已预填，请在 WorkBuddy 中手动发送。' : '预填失败');
    } else {
      banner.hidden = true;
    }
  }

  function canDispatch() {
    const target = currentTarget();
    return Boolean(
      state.transcript.trim() &&
      state.optimized.trim() &&
      !state.stale &&
      state.phase === 'reviewing' &&
      target && target.installed
    );
  }

  function renderDrafts() {
    const list = $('draftList');
    $('draftCount').textContent = state.drafts.length ? `${state.drafts.length} 条` : '';
    if (state.drafts.length === 0) {
      list.innerHTML = '<div class="draft-empty">暂无草稿。完成一次优化后会自动保存。</div>';
      return;
    }
    list.innerHTML = state.drafts.map((d) => {
      const snippet = (d.transcript || d.optimized || '（空）').replace(/\s+/g, ' ').slice(0, 46);
      const meta = [];
      meta.push(fmtDateTime(d.updatedAt || d.createdAt || Date.now()));
      if (d.expert && d.expert.displayName) meta.push(d.expert.displayName);
      if (d.optimization) meta.push(d.optimization.mode === 'llm' ? 'AI' : '模板');
      if (d.lastResult && d.lastResult.ok) meta.push('已预填');
      return `<div class="draft-item ${d.id === state.draftId ? 'active' : ''}" data-draft-id="${esc(d.id)}">
        <div class="draft-top"><span>${esc(meta[0] || '')}</span><button class="draft-del" data-del-draft="${esc(d.id)}" title="删除草稿" aria-label="删除草稿">✕</button></div>
        <div class="draft-snippet">${esc(snippet)}</div>
        <div class="draft-meta">${esc(meta.slice(1).join(' · '))}</div>
      </div>`;
    }).join('');
  }

  function renderAll() {
    renderTargetSelect();
    renderShortcutLabels();
    renderRecord();
    renderTranscript();
    renderFiles();
    renderOptimize();
    renderExpert();
    renderDispatch();
    renderDrafts();
  }

  // ---------------- 录音 ----------------

  function updateRecordTimer() {
    if (state.phase !== 'recording') return;
    const elapsed = Date.now() - state.recordStartedAt;
    $('recordTimer').textContent = fmtDuration(elapsed);
    const maxMs = (state.settings && state.settings.maxRecordingSec ? state.settings.maxRecordingSec : 300) * 1000;
    if (elapsed >= maxMs) {
      toast(`已达到单次录音上限（${Math.round(maxMs / 1000)} 秒），自动停止`);
      stopRecording();
    }
  }

  async function startRecording() {
    if (state.phase === 'recording' || state.phase === 'transcribing' || state.phase === 'dispatching') return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      state.mediaStream = stream;
      let mime = '';
      if (typeof MediaRecorder !== 'undefined') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) mime = 'audio/webm;codecs=opus';
        else if (MediaRecorder.isTypeSupported('audio/mp4')) mime = 'audio/mp4';
      }
      state.recordingMime = mime;
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.recorder = rec;
      state.chunks = [];
      state.discardRecording = false;
      rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) state.chunks.push(e.data); };
      rec.onstop = () => { onRecordingStopped(); };
      rec.start(250);
      state.phase = 'recording';
      state.recordStartedAt = Date.now();
      window.voicedesk.notifyRecordingStarted({ startedAt: state.recordStartedAt });
      clearInterval(state.recordTimer);
      state.recordTimer = setInterval(updateRecordTimer, 200);
      renderRecord();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      window.voicedesk.notifyRecordingFailed({ error: msg });
      toast('无法开始录音：' + msg + '（请检查系统麦克风权限）', 4200);
      state.phase = 'reviewing';
      renderAll();
    }
  }

  function stopRecording(opts) {
    if (state.phase !== 'recording' || !state.recorder) return;
    state.discardRecording = Boolean(opts && opts.discard);
    clearInterval(state.recordTimer);
    state.recordTimer = null;
    try {
      if (state.recorder.state !== 'inactive') state.recorder.stop();
    } catch (_) { /* ignore */ }
  }

  async function onRecordingStopped() {
    const discard = state.discardRecording;
    state.discardRecording = false;
    try { if (state.mediaStream) state.mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ }
    state.mediaStream = null;
    const blob = new Blob(state.chunks, { type: state.recordingMime || 'audio/webm' });
    state.chunks = [];
    state.recorder = null;

    if (discard) {
      window.voicedesk.notifyRecordingCancelled();
      state.phase = state.transcript.trim() ? 'reviewing' : 'idle';
      setAsrStatus('已取消本次录音');
      renderAll();
      return;
    }

    if (blob.size < 800) {
      window.voicedesk.notifyRecordingCancelled();
      state.phase = 'reviewing';
      setAsrStatus('没有录到有效声音，请重试');
      renderAll();
      return;
    }

    const durationMs = Date.now() - state.recordStartedAt;
    state.phase = 'transcribing';
    setAsrStatus('正在转写…');
    renderRecord();
    renderOptimize();

    const buf = await blob.arrayBuffer();
    let res;
    try {
      res = await window.voicedesk.transcribe(buf, state.recordingMime || 'audio/webm');
    } catch (err) {
      res = { ok: false, code: 'IPC', error: err && err.message ? err.message : String(err) };
    }

    if (res && res.ok) {
      const text = String(res.text || '').trim();
      state.transcript = state.transcript.trim() ? state.transcript.replace(/\s+$/, '') + '\n' + text : text;
      $('transcriptInput').value = state.transcript;
      setAsrStatus(`转写完成（录音 ${(durationMs / 1000).toFixed(1)} 秒）`, 'ok');
      state.phase = 'reviewing';
      renderAll();
      await runOptimize();
    } else {
      state.phase = 'reviewing';
      if (res && res.code === 'NOT_CONFIGURED') {
        setAsrStatus('未配置语音转写服务：请到「设置」填写 Base URL / API Key / 转写模型，或直接手动输入文字', 'error');
      } else {
        setAsrStatus('转写失败：' + ((res && res.error) || '未知错误'), 'error');
      }
      renderAll();
    }
  }

  // ---------------- 优化 ----------------

  function scheduleAutoOptimize() {
    clearTimeout(state.autoOptimizeTimer);
    state.autoOptimizeTimer = setTimeout(() => {
      if (state.transcript.trim() && !state.manualEdited && state.phase !== 'recording' && state.phase !== 'transcribing') {
        runOptimize();
      }
    }, 1100);
  }

  function onSourceChanged() {
    const hasOpt = Boolean(state.optimized);
    if (hasOpt && state.transcript.trim()) {
      state.stale = true;
      if (!state.manualEdited) scheduleAutoOptimize();
    }
    renderTranscript();
    renderOptimize();
    renderDispatch();
  }

  async function runOptimize() {
    const raw = state.transcript.trim();
    if (!raw) { toast('请先说话或输入底稿'); return; }
    if (state.phase === 'recording' || state.phase === 'transcribing') return;
    clearTimeout(state.autoOptimizeTimer);
    const token = ++state.optimizeToken;
    state.phase = 'optimizing';
    renderRecord();
    renderOptimize();
    renderDispatch();

    // 1) 专家匹配（仅 WorkBuddy 目标；本工具只支持 WorkBuddy，因此始终执行）
    if (state.expertLocked === null) {
      try {
        const m = await window.voicedesk.expertsMatch({ text: raw });
        if (token !== state.optimizeToken) return;
        state.expertMatch = m;
        state.expertScore = typeof m.topScore === 'number' ? m.topScore : null;
        state.expertReason = m.topReason || '';
        if (m.decision === 'auto' && m.selected) {
          state.expert = m.selected;
        } else {
          state.expert = null;
        }
      } catch (_) {
        if (token !== state.optimizeToken) return;
        state.expertMatch = null;
      }
    }

    // 2) 提示词优化（LLM 优先，失败自动落本地模板）
    let res;
    try {
      res = await window.voicedesk.optimize({
        rawText: raw,
        files: parsedFiles().map((f) => ({ name: f.name, kind: f.kind, size: f.size, excerpt: f.excerpt, text: f.text })),
        expert: state.expert,
        targetId: state.targetId,
        scenes: (state.expertMatch && state.expertMatch.scenes) || []
      });
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    if (token !== state.optimizeToken) return;

    if (!res || !res.ok) {
      state.phase = 'reviewing';
      toast('优化失败：' + ((res && res.error) || '未知错误'));
      renderAll();
      return;
    }

    state.optimized = res.instruction_text;
    state.optimization = {
      mode: res.mode,
      change_tags: res.change_tags || [],
      assumptions_for_review: res.assumptions_for_review || [],
      fallbackReason: res.fallbackReason || '',
      optimizedAt: res.optimizedAt || Date.now(),
      rawHash: hashText(raw)
    };
    state.manualEdited = false;
    state.stale = false;
    state.redacted = false;
    state.lastResult = null;
    state.dlp = res.dlp || [];
    state.phase = 'reviewing';
    setAsrStatus(state.optimization.mode === 'llm' ? '提示词已由 AI 优化' : `提示词已由本地安全模板整理${res.fallbackReason ? '（' + res.fallbackReason + '）' : ''}`, state.optimization.mode === 'llm' ? 'ok' : '');
    renderAll();
    saveDraftNow();
  }

  // ---------------- 文件 ----------------

  async function addFiles(paths) {
    const valid = (paths || []).filter(Boolean).slice(0, 10);
    if (valid.length === 0) return;
    const placeholders = valid.map((p, i) => ({
      id: 'pending_' + Date.now() + '_' + i,
      name: String(p).split('/').pop(),
      size: 0,
      kind: 'unknown',
      ext: '',
      status: 'pending',
      text: '',
      excerpt: '',
      dlp: []
    }));
    state.files.push(...placeholders);
    renderFiles();
    toast(`正在解析 ${valid.length} 个文件…`);
    let records = [];
    try {
      records = await window.voicedesk.filesIngest(valid);
    } catch (err) {
      records = valid.map((p) => ({ id: 'err_' + Math.random().toString(36).slice(2), name: String(p).split('/').pop(), size: 0, kind: 'unknown', ext: '', status: 'rejected', reason: '解析请求失败：' + (err.message || err), text: '', excerpt: '', dlp: [] }));
    }
    const pendingIds = new Set(placeholders.map((p) => p.id));
    state.files = state.files.filter((f) => !pendingIds.has(f.id)).concat(records);
    renderFiles();
    const okCount = records.filter((r) => r.status === 'parsed').length;
    const rejCount = records.filter((r) => r.status === 'rejected').length;
    toast(`文件处理完成：${okCount} 个已解析${rejCount ? `，${rejCount} 个被拒绝（见卡片说明）` : ''}`);
    if (okCount > 0 || records.some((r) => r.status === 'metadata_only')) {
      if (state.optimized && state.transcript.trim()) {
        state.stale = true;
        if (!state.manualEdited) scheduleAutoOptimize(); else renderAll();
      }
    }
  }

  async function pickFiles() {
    const recs = await window.voicedesk.filesPick();
    if (!recs || recs.length === 0) return;
    state.files.push(...recs);
    renderFiles();
    const okCount = recs.filter((r) => r.status === 'parsed').length;
    toast(okCount ? `已添加 ${okCount} 个文件作为上下文` : '文件未通过检查，请查看卡片说明');
    if (recs.some((r) => r.status === 'parsed' || r.status === 'metadata_only')) {
      if (state.optimized && state.transcript.trim()) {
        state.stale = true;
        if (!state.manualEdited) scheduleAutoOptimize(); else renderAll();
      }
    }
  }

  // ---------------- 专家交互 ----------------

  function selectExpertById(id) {
    const ex = state.catalog.find((e) => e.id === id);
    if (!ex) return;
    state.expert = ex;
    state.expertLocked = 'manual';
    state.expertScore = null;
    state.expertReason = '手动选择';
    renderExpert();
    if (state.transcript.trim()) runOptimize();
  }

  function removeExpert() {
    state.expert = null;
    state.expertLocked = 'none';
    state.expertScore = null;
    state.expertReason = '';
    renderExpert();
    if (state.transcript.trim()) runOptimize();
  }

  // ---------------- 发送 ----------------

  function collectDlp() {
    const map = new Map();
    const add = (list) => (list || []).forEach((f) => {
      const cur = map.get(f.type) || { type: f.type, label: f.label, severity: f.severity, count: 0 };
      cur.count += f.count || 1;
      map.set(f.type, cur);
    });
    add(state.dlp);
    state.files.forEach((f) => add(f.dlp));
    return Array.from(map.values());
  }

  function closeConfirm() {
    $('confirmModal').hidden = true;
  }

  async function onDispatchClick() {
    if (!canDispatch()) return;
    const findings = collectDlp();
    if (findings.length > 0 && !state.redacted) {
      showDlpConfirm(findings);
    } else {
      showDispatchConfirm(false);
    }
  }

  function showDlpConfirm(findings) {
    $('confirmTitle').textContent = '发现疑似敏感信息';
    const items = findings.map((f) => `<li><strong>${esc(f.label)}</strong> × ${f.count}（${f.severity === 'high' ? '高风险' : f.severity === 'medium' ? '中风险' : '低风险'}）</li>`).join('');
    $('confirmBody').innerHTML = `<div class="confirm-block">
      <p class="warn-title">在底稿或附件中检测到以下疑似敏感信息，预填前请确认：</p>
      <ul>${items}</ul>
      <p>建议选择「本地脱敏后预填」：敏感片段会在本机被替换为占位符后再写入剪贴板。</p>
    </div>`;
    $('confirmFoot').innerHTML = `<button class="ghost-btn" id="cfCancel">取消</button><div class="spacer"></div>
      <button class="ghost-btn" id="cfRaw">原样预填</button>
      <button class="primary-btn" id="cfRedact">本地脱敏后预填</button>`;
    $('cfCancel').addEventListener('click', closeConfirm);
    $('cfRaw').addEventListener('click', () => { closeConfirm(); showDispatchConfirm(false); });
    $('cfRedact').addEventListener('click', () => { closeConfirm(); showDispatchConfirm(true); });
    $('confirmModal').hidden = false;
  }

  async function showDispatchConfirm(redacted) {
    const target = currentTarget();
    let preview = state.optimized;
    if (redacted) {
      try { preview = await window.voicedesk.redact(state.optimized); } catch (_) { /* 保持原文预览 */ }
    }
    const modeLabel = state.optimization && state.optimization.mode === 'llm' ? 'AI 优化' : '本地安全模板兜底';
    $('confirmTitle').textContent = `确认预填到 ${target ? target.label : 'WorkBuddy'}`;
    $('confirmBody').innerHTML = `<div class="confirm-block">
      <p>将把以下内容<strong>预填</strong>到 <strong>${esc(target ? target.label : 'WorkBuddy')}</strong> 的输入框。<strong>不会自动发送</strong>，需要你在 WorkBuddy 中检查后手动点击发送。</p>
      <ul>
        <li>优化稿：${state.optimized.length} 字${redacted ? '（已执行本地脱敏）' : ''}</li>
        <li>专家：${state.expert ? esc(state.expert.displayName) + '（请在 WorkBuddy 内手动选择该专家）' : '未绑定，按通用助手发送'}</li>
        <li>上下文文件：${parsedFiles().length} 个已解析文件</li>
        <li>优化方式：${esc(modeLabel)}</li>
      </ul>
      <div>最终文本预览（${redacted ? '脱敏后' : '当前优化稿'}）：</div>
      <div class="final-preview">${esc(preview.slice(0, 600))}${preview.length > 600 ? '…' : ''}</div>
    </div>`;
    $('confirmFoot').innerHTML = `<button class="ghost-btn" id="cfCancel">取消</button><div class="spacer"></div><button class="primary-btn" id="cfOk">确认预填（不自动发送）</button>`;
    $('cfCancel').addEventListener('click', closeConfirm);
    $('cfOk').addEventListener('click', () => { closeConfirm(); confirmDispatch({ redacted }); });
    $('confirmModal').hidden = false;
  }

  async function confirmDispatch(opts) {
    const target = currentTarget();
    if (!target || !target.installed) { toast('未检测到目标 WorkBuddy'); return; }
    state.phase = 'dispatching';
    state.redacted = Boolean(opts && opts.redacted);
    state.lastResult = null;
    renderRecord();
    renderDispatch();
    let res;
    try {
      res = await window.voicedesk.dispatchPrefill({ text: state.optimized, targetId: state.targetId, redacted: state.redacted });
    } catch (err) {
      res = { ok: false, method: 'failed', message: '预填失败：' + (err && err.message ? err.message : String(err)) };
    }
    state.phase = 'reviewing';
    state.lastResult = res;
    renderAll();
    saveDraftNow();
    if (res && res.ok) toast('已预填到 ' + target.label + '，请检查后手动发送');
  }

  // ---------------- 草稿 ----------------

  function currentDraft() {
    return {
      id: state.draftId || ('d_' + Date.now().toString(36)),
      createdAt: state.draftCreatedAt || Date.now(),
      updatedAt: Date.now(),
      transcript: state.transcript,
      optimized: state.optimized,
      optimization: state.optimization,
      manualEdited: state.manualEdited,
      expert: state.expert ? {
        id: state.expert.id, displayName: state.expert.displayName, profession: state.expert.profession || '',
        description: state.expert.description || '', expertType: state.expert.expertType, memberCount: state.expert.memberCount || 1,
        members: state.expert.members || [], categoryId: state.expert.categoryId || '', version: state.expert.version || '', source: state.expert.source || 'local'
      } : null,
      targetId: state.targetId,
      files: state.files.map((f) => ({
        id: f.id, name: f.name, ext: f.ext || '', kind: f.kind, size: f.size, status: f.status, text: f.text || '',
        excerpt: f.excerpt || '', dlp: f.dlp || [], note: f.note || '', reason: f.reason || '', meta: f.meta || null
      })),
      lastResult: state.lastResult ? { ok: state.lastResult.ok, method: state.lastResult.method, message: state.lastResult.message } : null
    };
  }

  function saveDraftNow() {
    if (!state.transcript.trim() && !state.optimized.trim()) return;
    if (!state.draftId) { state.draftId = 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6); state.draftCreatedAt = Date.now(); }
    const draft = currentDraft();
    window.voicedesk.draftsSave(draft).then((list) => {
      state.drafts = Array.isArray(list) ? list : state.drafts;
      renderDrafts();
    }).catch(() => { /* ignore */ });
  }

  function scheduleSaveDraft() {
    clearTimeout(state.draftTimer);
    state.draftTimer = setTimeout(saveDraftNow, 700);
  }

  function loadDraft(draft) {
    if (!draft) return;
    state.draftId = draft.id;
    state.draftCreatedAt = draft.createdAt || Date.now();
    state.transcript = draft.transcript || '';
    $('transcriptInput').value = state.transcript;
    state.optimized = draft.optimized || '';
    $('optimizedInput').value = state.optimized;
    state.optimization = draft.optimization || null;
    state.manualEdited = Boolean(draft.manualEdited);
    state.stale = false;
    state.expert = draft.expert || null;
    state.expertLocked = draft.expert ? 'manual' : null;
    state.expertScore = null;
    state.expertReason = draft.expert ? '已从草稿恢复' : '';
    state.expertMatch = null;
    state.files = Array.isArray(draft.files) ? draft.files.map((f) => Object.assign({}, f, { dlp: f.dlp || [] })) : [];
    state.lastResult = draft.lastResult || null;
    state.dlp = [];
    state.redacted = false;
    if (draft.targetId && state.targets.some((t) => t.id === draft.targetId)) {
      state.targetId = draft.targetId;
      window.voicedesk.settingsSet({ settings: { targetId: state.targetId } });
    }
    state.phase = 'reviewing';
    setAsrStatus('已恢复草稿');
    renderAll();
  }

  async function deleteDraft(id) {
    const list = await window.voicedesk.draftsDelete(id);
    state.drafts = Array.isArray(list) ? list : state.drafts;
    if (state.draftId === id) { state.draftId = null; state.draftCreatedAt = 0; }
    renderDrafts();
    toast('草稿已删除');
  }

  // ---------------- 设置 ----------------

  function applyInfo(info) {
    if (!info) return;
    state.settings = info.settings;
    state.hasApiKey = info.hasApiKey;
    state.shortcutStatus = info.shortcutStatus || state.shortcutStatus;
    state.targets = info.targets || state.targets;
    const installed = state.targets.filter((t) => t.installed);
    const wanted = state.settings.targetId;
    if (state.targets.some((t) => t.id === wanted && t.installed)) state.targetId = wanted;
    else if (installed.length > 0) state.targetId = installed[0].id;
    else state.targetId = wanted || (state.targets[0] && state.targets[0].id) || '';
  }

  async function loadCatalog() {
    try {
      const res = await window.voicedesk.expertsCatalog();
      state.catalog = res.experts || [];
      state.catalogSource = res.source || 'local';
      rebuildExpertSelect();
    } catch (_) { /* ignore */ }
  }

  function openSettings() {
    const s = state.settings || {};
    const ai = s.ai || {};
    $('inputShortcut').value = s.shortcut || '';
    $('inputBaseUrl').value = ai.baseUrl || '';
    $('inputAsrModel').value = ai.asrModel || '';
    $('inputAsrLang').value = ai.asrLanguage || 'zh';
    $('inputChatModel').value = ai.chatModel || '';
    $('inputMaxSec').value = s.maxRecordingSec || 300;
    $('inputApiKey').value = '';
    state.clearKeyFlag = false;
    const sh = $('shortcutHint');
    sh.textContent = state.shortcutStatus.ok ? `当前已生效：${fmtShortcut(state.shortcutStatus.accelerator)}` : (state.shortcutStatus.error || '');
    sh.className = 'form-hint' + (state.shortcutStatus.ok ? '' : ' err');
    $('keyState').textContent = state.hasApiKey ? 'API Key 已保存（系统钥匙串加密，不回显）' : '尚未设置 API Key';
    $('targetInfo').innerHTML = state.targets.map((t) => `<div class="target-line ${t.installed ? '' : 'missing'}"><span class="dot"></span><span>${esc(t.label)}</span><span class="ver">${t.installed ? '已安装 v' + esc(t.version || '?') + ' · ' + esc(t.bundleId) : '未检测到'}</span></div>`).join('');
    $('settingsModal').hidden = false;
  }

  function closeSettings() {
    $('settingsModal').hidden = true;
  }

  function captureShortcut(e) {
    e.preventDefault();
    const k = e.key;
    if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Dead'].includes(k)) return;
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      const sh = $('shortcutHint');
      sh.textContent = '请包含至少一个修饰键（⌘ / ⌃ / ⌥）';
      sh.className = 'form-hint err';
      return;
    }
    const parts = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    let key = k;
    if (key === ' ') key = 'Space';
    else if (key === 'ArrowUp') key = 'Up';
    else if (key === 'ArrowDown') key = 'Down';
    else if (key === 'ArrowLeft') key = 'Left';
    else if (key === 'ArrowRight') key = 'Right';
    else if (key.length === 1) key = key.toUpperCase();
    parts.push(key);
    $('inputShortcut').value = parts.join('+');
    const sh = $('shortcutHint');
    sh.textContent = '已录入，保存后生效（如与系统或其他应用冲突会提示）';
    sh.className = 'form-hint';
  }

  async function saveSettings() {
    const patch = {
      shortcut: ($('inputShortcut').value || '').trim() || (state.settings && state.settings.shortcut) || 'Alt+Space',
      ai: {
        baseUrl: $('inputBaseUrl').value.trim(),
        chatModel: $('inputChatModel').value.trim(),
        asrModel: $('inputAsrModel').value.trim(),
        asrLanguage: $('inputAsrLang').value.trim() || 'zh',
        timeoutMs: 5000
      },
      maxRecordingSec: Math.min(600, Math.max(30, parseInt($('inputMaxSec').value, 10) || 300))
    };
    const payload = { settings: patch };
    const key = $('inputApiKey').value.trim();
    if (key) payload.apiKey = key;
    if (state.clearKeyFlag) payload.clearApiKey = true;
    const info = await window.voicedesk.settingsSet(payload);
    applyInfo(info);
    closeSettings();
    renderAll();
    if (info.shortcutStatus && info.shortcutStatus.ok) toast('设置已保存');
    else toast('设置已保存，但' + ((info.shortcutStatus && info.shortcutStatus.error) || '快捷键未生效'));
    if (state.transcript.trim() && state.optimized && !state.manualEdited) runOptimize();
  }

  // ---------------- 事件绑定 ----------------

  function bindEvents() {
    $('btnRecord').addEventListener('click', () => {
      if (state.phase === 'recording') stopRecording(); else startRecording();
    });

    window.voicedesk.onRecordingStart(() => { startRecording(); });
    window.voicedesk.onRecordingStop(() => { stopRecording(); });
    window.voicedesk.onRecordingError((payload) => {
      toast('录音出错：' + ((payload && payload.error) || '未知错误'), 4200);
    });

    $('transcriptInput').addEventListener('input', (e) => {
      state.transcript = e.target.value;
      if (!state.transcript.trim()) {
        state.stale = false;
      }
      onSourceChanged();
      scheduleSaveDraft();
    });

    $('optimizedInput').addEventListener('input', (e) => {
      state.optimized = e.target.value;
      state.manualEdited = true;
      state.stale = false;
      state.redacted = false;
      state.lastResult = null;
      renderOptimize();
      renderDispatch();
      scheduleSaveDraft();
    });

    $('btnClearTranscript').addEventListener('click', () => {
      if (state.phase === 'recording' || state.phase === 'transcribing') return;
      state.transcript = '';
      state.optimized = '';
      state.optimization = null;
      state.manualEdited = false;
      state.stale = false;
      state.lastResult = null;
      state.dlp = [];
      state.draftId = null;
      state.draftCreatedAt = 0;
      $('transcriptInput').value = '';
      $('optimizedInput').value = '';
      setAsrStatus('');
      renderAll();
    });

    $('btnReoptimize').addEventListener('click', () => { runOptimize(); });

    $('btnPickFiles').addEventListener('click', (e) => { e.stopPropagation(); pickFiles(); });
    $('dropzone').addEventListener('click', (e) => {
      if (e.target && e.target.id === 'btnPickFiles') return;
      pickFiles();
    });

    $('fileList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-file]');
      if (!btn) return;
      const id = btn.getAttribute('data-remove-file');
      state.files = state.files.filter((f) => f.id !== id);
      renderFiles();
      if (state.optimized && state.transcript.trim()) {
        state.stale = true;
        if (!state.manualEdited) scheduleAutoOptimize(); else renderAll();
      }
    });

    $('expertSelect').addEventListener('change', (e) => {
      const id = e.target.value;
      e.target.value = '';
      if (id) selectExpertById(id);
    });

    $('expertArea').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (action === 'remove-expert') removeExpert();
      else if (action === 'pick-candidate') selectExpertById(btn.getAttribute('data-id'));
    });

    $('btnDispatch').addEventListener('click', () => { onDispatchClick(); });

    $('draftList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-draft]');
      if (del) {
        e.stopPropagation();
        deleteDraft(del.getAttribute('data-del-draft'));
        return;
      }
      const item = e.target.closest('[data-draft-id]');
      if (item) {
        const d = state.drafts.find((x) => x.id === item.getAttribute('data-draft-id'));
        if (d) loadDraft(d);
      }
    });

    $('targetSelect').addEventListener('change', async (e) => {
      const next = e.target.value;
      if (next === state.targetId) return;
      state.targetId = next;
      try { await window.voicedesk.settingsSet({ settings: { targetId: next } }); } catch (_) { /* ignore */ }
      renderAll();
      if (state.transcript.trim() && state.optimized) {
        state.stale = true;
        if (!state.manualEdited) runOptimize(); else renderAll();
      }
    });

    $('btnRefreshCatalog').addEventListener('click', async () => {
      try {
        const res = await window.voicedesk.catalogRefresh();
        await loadCatalog();
        toast(`已扫描到 ${res.count} 位专家（来源：${res.source === 'local' ? '本机 WorkBuddy 专家目录' : '内置通用专家表'}）`);
        renderExpert();
      } catch (err) {
        toast('刷新专家目录失败');
      }
    });

    $('btnSettings').addEventListener('click', openSettings);
    $('btnCloseSettings').addEventListener('click', closeSettings);
    $('btnCancelSettings').addEventListener('click', closeSettings);
    $('btnSaveSettings').addEventListener('click', saveSettings);
    $('btnClearKey').addEventListener('click', () => {
      state.clearKeyFlag = true;
      $('inputApiKey').value = '';
      $('keyState').textContent = '将在保存设置后清除已存密钥';
    });
    $('inputShortcut').addEventListener('keydown', captureShortcut);

    // 拖拽
    ['dragenter', 'dragover'].forEach((ev) => {
      document.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        document.body.classList.add('dragging');
      });
    });
    ['dragleave', 'dragend'].forEach((ev) => {
      document.addEventListener(ev, (e) => {
        if (e.target === document || e.target === document.documentElement || e.target === document.body) {
          document.body.classList.remove('dragging');
        }
      });
    });
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.body.classList.remove('dragging');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length === 0) { toast('未识别到文件，请拖入本地文件'); return; }
      const paths = files.map((f) => {
        try { return window.voicedesk.getPathForFile(f); } catch (_) { return ''; }
      }).filter(Boolean);
      if (paths.length === 0) { toast('未能获取文件路径，请从访达拖入本地文件'); return; }
      addFiles(paths);
    });

    // 键盘：Esc 取消录音 / 关闭弹窗
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('confirmModal').hidden) { closeConfirm(); return; }
      if (!$('settingsModal').hidden) { closeSettings(); return; }
      if (state.phase === 'recording') {
        e.preventDefault();
        stopRecording({ discard: true });
        toast('已取消本次录音');
      }
    });

    window.addEventListener('beforeunload', () => {
      try { clearInterval(state.recordTimer); } catch (_) { /* ignore */ }
    });
  }

  // ---------------- 启动 ----------------

  async function init() {
    document.body.classList.add('platform-' + (window.voicedesk.platform || 'darwin'));
    bindEvents();
    try {
      const info = await window.voicedesk.settingsGet();
      applyInfo(info);
    } catch (err) {
      toast('加载设置失败');
    }
    await loadCatalog();
    try {
      const list = await window.voicedesk.draftsList();
      state.drafts = Array.isArray(list) ? list : [];
    } catch (_) { /* ignore */ }
    state.phase = 'reviewing';
    renderAll();
  }

  init();
})();
