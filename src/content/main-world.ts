// Runs in the page's own JavaScript world (manifest "world": "MAIN") so it can see alert()
// calls and HTTP 413 responses. It only reports those two signals to the isolated content
// script through window.postMessage; it reads no page data and sends nothing off the page.

(() => {
  const MARK = '__fitToUpload';
  const post = (type: 'alert' | 'http413', text = '') => {
    try {
      window.postMessage({ [MARK]: true, type, text: text.slice(0, 600) }, '*');
    } catch {
      // Never break the page.
    }
  };

  const nativeAlert = window.alert;
  window.alert = function alert(message?: unknown): void {
    post('alert', String(message ?? ''));
    return nativeAlert.call(window, message as string);
  };

  const nativeFetch = window.fetch;
  window.fetch = async function fetch(...args: Parameters<typeof window.fetch>): Promise<Response> {
    const response = await nativeFetch.apply(window, args);
    if (response.status === 413) post('http413');
    return response;
  };

  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function send(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    this.addEventListener(
      'loadend',
      () => {
        if (this.status === 413) post('http413');
      },
      { once: true },
    );
    return nativeSend.call(this, body);
  };
})();
