// Inspect an already open ERP tab through a caller-selected loopback debugger.
// Browser-side code only reads the currently rendered document.
export async function inspectErpBrowser(port, sourceKeys) {
  const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
    signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw Error('Browser discovery HTTP ' + response.status);
  const targets = await response.json();
  const pages = targets.filter(target => target.type === 'page' &&
    /^https:\/\/www\.huodingdong\.com\/member\/product\/tiktok\/publish(?:[?#]|$)/.test(target.url));
  if (pages.length !== 1) return { status: pages.length ? 'erp_page_ambiguous' : 'erp_page_missing', pages: pages.length };
  const url = new URL(pages[0].webSocketDebuggerUrl);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' || Number(url.port) !== port) {
    throw Error('ERP target does not advertise a matching loopback debugger');
  }
  const expression = '(' + readDraftPage.toString() + ')(' + JSON.stringify(sourceKeys) + ')';
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => finish(Error('ERP browser read timed out')), 4000);
    function finish(error, value) {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error); else resolve(value);
    }
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true }
    })), { once: true });
    socket.addEventListener('error', () => finish(Error('ERP debugger WebSocket unavailable')), { once: true });
    socket.addEventListener('close', () => finish(Error('ERP debugger closed before readback')), { once: true });
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        if (message.error || message.result?.exceptionDetails || !message.result?.result?.value) {
          throw Error('ERP draft page readback failed');
        }
        finish(null, message.result.result.value);
      } catch (error) { finish(error); }
    });
  });
}

function readDraftPage(sourceKeys) {
  if (location.origin !== 'https://www.huodingdong.com' ||
      location.pathname !== '/member/product/tiktok/publish') return { status: 'erp_page_changed' };
  const root = document.querySelector('.virtual-table-container');
  if (!root || root.querySelector('.t-loading__overlay')) return { status: 'draft_table_not_ready' };
  const selectedTab = [...document.querySelectorAll('input[type=radio]:checked')]
    .some(input => /草稿箱|草箱稿/.test(input.closest('label')?.innerText ?? ''));
  if (!selectedTab) return { status: 'draft_tab_not_selected' };
  const box = root.getBoundingClientRect();
  const rows = [...root.querySelectorAll('.virtual-table-tr--line')].filter(row => {
    const rect = row.getBoundingClientRect();
    return rect.height > 0 && rect.top < box.bottom && rect.bottom > box.top &&
      getComputedStyle(row).visibility === 'visible';
  });
  const visible = sourceKeys.filter(key => {
    const [platform, id] = key.split(':');
    return rows.some(row => row.innerText.includes('AutoRide.-MY') &&
      [...row.querySelectorAll('a[href]')].some(link => {
        const source = new URL(link.href);
        return platform === 'pdd'
          ? /(^|\.)yangkeduo\.com$/.test(source.hostname) && source.searchParams.get('goods_id') === id
          : source.hostname === 'detail.1688.com' && source.pathname === '/offer/' + id + '.html';
      }));
  });
  return { status: 'draft_page_read', visible_my_source_keys: visible,
    not_observed_in_visible_rows: sourceKeys.filter(key => !visible.includes(key)) };
}
