const params = new URLSearchParams(location.search);
const photo = document.getElementById('photo');
const canvas = document.getElementById('canvas');
const nameLabel = document.getElementById('name');
const errorLabel = document.getElementById('error');
const previousButton = document.getElementById('previous');
const nextButton = document.getElementById('next');
const fitLabel = document.querySelector('#fit .tool-label');
let revision, browsing = false;
let pan = null;
function stopPan() {
  const previous = pan;
  pan = null;
  canvas.classList.remove('panning');
  if (previous && canvas.hasPointerCapture(previous.id)) canvas.releasePointerCapture(previous.id);
}
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary || !canvas.classList.contains('actual') || photo.hidden) return;
  if (canvas.scrollWidth <= canvas.clientWidth && canvas.scrollHeight <= canvas.clientHeight) return;
  event.preventDefault();
  pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop };
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add('panning');
});
canvas.addEventListener('pointermove', event => {
  if (!pan || pan.id !== event.pointerId) return;
  canvas.scrollLeft = pan.left + pan.x - event.clientX;
  canvas.scrollTop = pan.top + pan.y - event.clientY;
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, event => { if (pan && pan.id === event.pointerId) stopPan(); });
}
window.addEventListener('blur', stopPan);
let imageZoom = null;
const fitButton = document.getElementById('fit');
function setImageZoom(scale) {
  imageZoom = Math.max(0.05, Math.min(8, scale));
  canvas.classList.add('actual');
  photo.style.width = `${photo.naturalWidth * imageZoom}px`;
  photo.style.height = `${photo.naturalHeight * imageZoom}px`;
  fitLabel.textContent = `${Math.round(imageZoom * 100)}%`;
}
function resetFit() {
  stopPan();
  imageZoom = null;
  canvas.classList.remove('actual');
  photo.style.width = '';
  photo.style.height = '';
  canvas.scrollLeft = 0;
  canvas.scrollTop = 0;
  fitLabel.textContent = 'Ajustar';
}
fitButton.addEventListener('click', () => {
  if (imageZoom !== null) resetFit();
  else if (!photo.hidden && photo.naturalWidth) setImageZoom(1);
});
canvas.addEventListener('wheel', event => {
  if (!event.ctrlKey) return;
  event.preventDefault(); event.stopPropagation();
  if (!photo.naturalWidth || photo.hidden || !event.deltaY) return;
  stopPan();
  const rect = photo.getBoundingClientRect();
  const scale = imageZoom ?? rect.width / photo.naturalWidth;
  const imageX = (event.clientX - rect.left) / scale;
  const imageY = (event.clientY - rect.top) / scale;
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
  setImageZoom(scale * Math.exp(-Math.max(-240, Math.min(240, delta)) * 0.002));
  const next = photo.getBoundingClientRect();
  canvas.scrollLeft += next.left + imageX * imageZoom - event.clientX;
  canvas.scrollTop += next.top + imageY * imageZoom - event.clientY;
}, { passive: false });
function setArrows(hasNeighbors) {
  previousButton.hidden = nextButton.hidden = !hasNeighbors;
}

async function showImage(view) {
  revision = view.revision;
  resetFit();
  const name = view.name || 'Imagen';
  nameLabel.textContent = name;
  nameLabel.title = name;
  document.title = `${name} · Comparar · DocsHub`;
  photo.alt = name;
  photo.hidden = true;
  errorLabel.hidden = true;
  setArrows(view.hasNeighbors);
  photo.src = view.image;
  try {
    await photo.decode();
  } catch {
    if (view.revision === revision) {
      errorLabel.hidden = false;
      window.imageCompare.imageSize(revision, 0, 0);
    }
    return;
  }
  if (view.revision !== revision) return;
  photo.style.setProperty('--photo-aspect', photo.naturalWidth / photo.naturalHeight);
  photo.hidden = false;
  window.imageCompare.imageSize(revision, photo.naturalWidth, photo.naturalHeight);
}

async function browse(direction) {
  if (browsing || nextButton.hidden) return;
  browsing = true;
  try {
    const view = await window.imageCompare.step(direction);
    if (view?.image) void showImage(view);
    else if (view) setArrows(view.hasNeighbors);
  } finally {
    browsing = false;
  }
}

previousButton.addEventListener('click', () => void browse(-1));
nextButton.addEventListener('click', () => void browse(1));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (groupPointer !== null) stopGroupMove(true);
    else window.close();
  } else if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !nextButton.hidden && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    void browse(event.key === 'ArrowLeft' ? -1 : 1);
  }
});

document.getElementById('close-all').addEventListener('click', () => window.imageCompare.closeAll());

const moveAll = document.getElementById('move-all');
let groupPointer = null;
function stopGroupMove(cancel = false) {
  if (groupPointer === null) return;
  const id = groupPointer; groupPointer = null;
  moveAll.classList.remove('group-moving');
  window.imageCompare.endGroupDrag(cancel);
  if (moveAll.hasPointerCapture(id)) moveAll.releasePointerCapture(id);
}
moveAll.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault(); stopPan();
  groupPointer = event.pointerId;
  moveAll.setPointerCapture(event.pointerId);
  moveAll.classList.add('group-moving');
  window.imageCompare.beginGroupDrag();
});
moveAll.addEventListener('pointerup', () => stopGroupMove());
moveAll.addEventListener('pointercancel', () => stopGroupMove(true));
moveAll.addEventListener('lostpointercapture', () => stopGroupMove());
window.addEventListener('blur', () => stopGroupMove());
window.addEventListener('pagehide', () => stopGroupMove(true));

void showImage({
  image: params.get('image'),
  name: params.get('name'),
  revision: Number(params.get('revision')),
  hasNeighbors: params.get('hasNeighbors') === 'true'
});
