export function bindSpacePan(canvas, move) {
  const document = canvas.ownerDocument;
  const window = document.defaultView;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const capture = { ...options, capture: true };
  const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  let space = false;
  let point;
  let drag;
  let suppressClick = false;
  let x = 0;
  let y = 0;

  const canPan = () => Boolean(move || canvas.querySelector('svg'));

  function updateCursor() {
    canvas.classList.toggle('space-panning', space && Boolean(point) && canPan());
  }

  function stop() {
    const pointerId = drag;
    space = false;
    point = undefined;
    drag = undefined;
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
    updateCursor();
  }

  canvas.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'mouse') return;
    point = { x: event.clientX, y: event.clientY };
    updateCursor();
  }, options);

  canvas.addEventListener('pointerleave', () => {
    if (drag !== undefined) return;
    point = undefined;
    updateCursor();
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
    updateCursor();
  }, capture);

  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const previous = point;
    point = { x: event.clientX, y: event.clientY };
    if (!space || !previous || (event.buttons && drag !== event.pointerId) || !canPan()) return;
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
    if (event.pointerId === drag) drag = undefined;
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
    if (point && canPan()) {
      event.preventDefault();
      event.stopPropagation();
    }
    updateCursor();
  }, capture);

  window.addEventListener('keyup', (event) => {
    if (event.code !== 'Space') return;
    space = false;
    updateCursor();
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
