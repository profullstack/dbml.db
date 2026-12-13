export function bindSpacePan(canvas, move) {
  const document = canvas.ownerDocument;
  const window = document.defaultView;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const capture = { ...options, capture: true };
  const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  let space = false;
  let hovered = false;
  let point;
  let drag;
  let suppressClick = false;
  let x = 0;
  let y = 0;

  const canPan = () => Boolean(move || canvas.querySelector('svg'));

  function endPan() {
    point = undefined;
    canvas.classList.remove('space-panning');
  }

  function stop() {
    const pointerId = drag;
    space = false;
    hovered = false;
    endPan();
    drag = undefined;
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
  }

  canvas.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') hovered = true;
  }, options);

  canvas.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse') hovered = false;
  }, options);

  canvas.addEventListener('pointerdown', (event) => {
    suppressClick = false;
    if (!space || event.pointerType !== 'mouse' || event.button !== 0 || !canPan()) return;
    event.preventDefault();
    event.stopPropagation();
    drag = event.pointerId;
    point = { x: event.clientX, y: event.clientY };
    suppressClick = true;
    canvas.setPointerCapture(drag);
    canvas.classList.add('space-panning');
  }, capture);

  canvas.addEventListener('pointermove', (event) => {
    if (!point || event.pointerId !== drag || !(event.buttons & 1)) return;
    const previous = point;
    point = { x: event.clientX, y: event.clientY };
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    if (move) {
      move(dx, dy);
    } else {
      x += dx;
      y += dy;
      canvas.style.setProperty('--pan-x', x + 'px');
      canvas.style.setProperty('--pan-y', y + 'px');
    }
  }, options);

  canvas.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== drag) return;
    drag = undefined;
    endPan();
  }, options);

  canvas.addEventListener('click', (event) => {
    if (!suppressClick || !event.detail) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick = false;
  }, capture);

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Tab') stop();
    if (event.code !== 'Space' || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (target instanceof window.Element && target.closest(editable)) return;
    space = true;
    if (hovered && canPan()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, capture);

  window.addEventListener('keyup', (event) => {
    if (event.code !== 'Space') return;
    space = false;
    endPan();
  }, capture);
  window.addEventListener('blur', stop, options);
  document.addEventListener('visibilitychange', stop, options);

  return {
    reset() {
      stop();
      x = 0;
      y = 0;
      canvas.style.removeProperty('--pan-x');
      canvas.style.removeProperty('--pan-y');
    },
    dispose() {
      stop();
      listeners.abort();
    },
  };
}
