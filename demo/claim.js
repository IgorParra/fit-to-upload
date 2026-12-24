// Fictional claim portal for the demo recordings. Query parameters choose how it behaves:
//   mode=refuse  refuses files over `limit` with an error message (default)
//   mode=stated  shows the limit next to the field and accepts anything
//   mode=http    uploads to the server, which answers 413 over `limit`
const q = new URLSearchParams(location.search);
const MODE = q.get('mode') || 'refuse';
const LIMIT = Number(q.get('limit') || 10e6);
const input = document.getElementById('evidence');
const box = document.getElementById('file');
const icon = document.getElementById('icon');
const fname = document.getElementById('fname');
const fsize = document.getElementById('fsize');
const fstate = document.getElementById('fstate');
const error = document.getElementById('error');
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

if (q.get('label')) document.getElementById('label').textContent = q.get('label');
if (q.get('lead')) document.getElementById('lead').textContent = q.get('lead');
if (q.get('hint')) {
  const hint = document.getElementById('hint');
  hint.textContent = q.get('hint');
  hint.hidden = false;
}
if (q.get('accept')) input.accept = q.get('accept');

function state(text, cls = '') {
  fstate.className = `state ${cls}`;
  fstate.textContent = text;
}

input.addEventListener('change', async () => {
  const file = input.files[0];
  if (!file) return;
  error.hidden = true;
  box.hidden = false;
  icon.textContent = file.type.startsWith('video/') ? 'VIDEO' : file.type === 'application/pdf' ? 'PDF' : 'IMAGE';
  fname.textContent = file.name;
  fsize.textContent = mb(file.size);
  state('Uploading…');
  await new Promise((r) => setTimeout(r, 700));
  if (MODE === 'http') {
    const res = await fetch(`/upload?limit=${LIMIT}`, { method: 'POST', body: file });
    if (res.status === 413) {
      state('Failed', 'bad');
      error.textContent = 'Upload failed. Please try again.';
      error.hidden = false;
      return;
    }
    return state('Uploaded ✓', 'ok');
  }
  if (MODE === 'refuse' && file.size > LIMIT) {
    state('Refused', 'bad');
    error.textContent = `File too large. The maximum size is ${LIMIT / 1e6} MB.`;
    error.hidden = false;
    input.value = '';
    return;
  }
  state('Uploaded ✓', 'ok');
});

// A visible cursor, so the recording shows where the clicks land.
const cursor = document.getElementById('cursor');
addEventListener('mousemove', (e) => {
  cursor.hidden = false;
  // Stay above the extension's panel, which is added to the page later.
  if (document.documentElement.lastElementChild !== cursor) document.documentElement.append(cursor);
  cursor.style.left = `${e.clientX}px`;
  cursor.style.top = `${e.clientY}px`;
}, true);
addEventListener('mousedown', () => cursor.classList.add('down'), true);
addEventListener('mouseup', () => cursor.classList.remove('down'), true);
