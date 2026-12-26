'use strict';

(function () {
  const dot = document.getElementById('recDot');
  const label = document.getElementById('capsuleLabel');
  const timer = document.getElementById('capsuleTimer');
  const stopBtn = document.getElementById('capsuleStop');

  let startedAt = 0;
  let active = false;
  let tick = null;

  function fmt(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(total / 60)).padStart(2, '0');
    const s = String(total % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function render() {
    if (!active) return;
    timer.textContent = fmt(Date.now() - startedAt);
  }

  window.voicedesk.onCapsuleState((state) => {
    active = Boolean(state && state.active);
    if (active) {
      startedAt = state.startedAt || Date.now();
      label.textContent = 'REC 录音中';
      dot.style.background = '#f43f5e';
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      if (!tick) tick = setInterval(render, 250);
      render();
    } else {
      if (tick) { clearInterval(tick); tick = null; }
    }
  });

  stopBtn.addEventListener('click', () => {
    stopBtn.disabled = true;
    window.voicedesk.capsuleStop();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && active) window.voicedesk.capsuleStop();
  });
})();
