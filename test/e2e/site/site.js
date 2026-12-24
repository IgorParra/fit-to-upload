// Fake upload site. Modes: stated (accepts anything), message (shows an error), alert, http (server 413).
const q = new URLSearchParams(location.search);
const label = q.get('label');
if (label) document.getElementById('labelA').textContent = label;
if (q.get('two')) document.getElementById('fieldB').hidden = false;
window.__received = [];
window.__files = [];

function accept(input, file, size) {
  window.__received.push({ field: input.id, name: file.name, size: size ?? file.size, type: file.type });
  window.__files.push(file);
  const li = document.createElement('li');
  li.textContent = `Received ${file.name} (${((size ?? file.size) / 1e6).toFixed(2)} MB)`;
  document.getElementById('log').append(li);
}

function reject(input, errEl, text) {
  errEl.textContent = text;
  errEl.hidden = false;
  input.value = '';
  if (q.get('remove')) input.remove();
}

function handle(input, errEl, limit, mode, errorText) {
  input.addEventListener('change', async () => {
    errEl.hidden = true;
    for (const file of input.files) {
      if (mode === 'http') {
        const res = await fetch(`/upload?limit=${limit}`, { method: 'POST', body: file });
        if (res.status === 413) return reject(input, errEl, 'Upload failed. Please try again.');
        const body = await res.json();
        accept(input, file, body.size);
        continue;
      }
      if (mode !== 'stated' && file.size > limit) {
        const msg = errorText || `File too large. Maximum size is ${limit / 1e6} MB.`;
        if (mode === 'alert') {
          alert(msg);
          input.value = '';
        } else {
          reject(input, errEl, msg);
        }
        return;
      }
      accept(input, file);
    }
  });
}

handle(document.getElementById('photos'), document.getElementById('errA'), Number(q.get('limit') || 5e6), q.get('mode') || 'stated', q.get('error'));
handle(document.getElementById('docs'), document.getElementById('errB'), Number(q.get('limitB') || 1e12), q.get('modeB') || 'stated', null);
