/* site tour: once per visit (a refresh does not replay it, a new tab or day does), skipped on shared links. skip closes it, next moves on, [data-tour] links replay it */
(function () {
  var SKIP_AUTO = function () { return new URLSearchParams(location.search).has('address'); };
  var STEPS = [
    { el: '.top .brand', t: 'welcome to bag exit',
      b: "your wallet shows a price for every coin. bag exit shows what you'd really get if you sold today. free, read-only, nothing to sign." },
    { el: '#f', t: 'scan any wallet',
      b: "paste a solana address and hit scan. you don't connect a wallet to look. or let us run a real sample wallet now, it takes about 30 seconds.",
      act: { label: 'run the sample for me', busy: 'scanning the sample wallet…',
        run: function () { document.getElementById('sample').click(); },
        done: function () { return !document.getElementById('out').hidden; } } },
    { el: ['#out', '.plain li:nth-child(2)'], pre: 'after you scan', t: 'your real number',
      b: "each coin shows its paper value next to what you'd actually get selling now. red means you'd lose 20% or more. share your exit card from here." },
    { el: ['#limitwrap', '.plain li:nth-child(3)'], t: 'lose less when you sell',
      b: 'tap plan on a coin to split the sale into small slices, then run it as a jupiter dca from your own wallet. you sign, cancel any time.' }
  ];
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var css =
    '.tr-root{position:fixed;inset:0;z-index:9999;font-family:var(--sans,system-ui,sans-serif)}' +
    '.tr-root.tr-dim{background:rgba(0,0,0,.55)}' +
    '.tr-spot{position:fixed;border-radius:10px;box-shadow:0 0 0 200vmax rgba(0,0,0,.55);outline:2px solid var(--hot);outline-offset:0;pointer-events:none;transition:top .25s var(--ease,ease),left .25s var(--ease,ease),width .25s var(--ease,ease),height .25s var(--ease,ease),opacity .2s}' +
    '.tr-card{position:fixed;width:min(360px,calc(100vw - 32px));box-sizing:border-box;background:var(--panel,var(--bg));color:var(--fg);border:1px solid var(--line2);border-radius:14px;padding:18px 20px 16px;box-shadow:0 18px 48px rgba(0,0,0,.28);transition:top .25s var(--ease,ease),left .25s var(--ease,ease)}' +
    '.tr-top{display:flex;justify-content:space-between;align-items:center;font:500 11px var(--mono,ui-monospace,monospace);color:var(--faint);letter-spacing:.04em;text-transform:none}' +
    '.tr-card button{font:500 13px var(--sans,system-ui,sans-serif);cursor:pointer;border-radius:8px;text-transform:none;letter-spacing:0}' +
    '.tr-skip{background:none;border:0;color:var(--dim);padding:7px 6px}.tr-skip:hover{color:var(--fg)}' +
    '.tr-pre{margin:12px 0 0;font:500 11px var(--mono,ui-monospace,monospace);color:var(--hot)}' +
    '.tr-t{margin:10px 0 6px;font:600 17px/1.3 var(--sans,system-ui,sans-serif);letter-spacing:-.02em;color:var(--fg);text-transform:none}' +
    '.tr-pre+.tr-t{margin-top:4px}' +
    '.tr-b{margin:0;font:400 14px/1.55 var(--sans,system-ui,sans-serif);color:var(--dim);text-transform:none;letter-spacing:0}' +
    '.tr-foot{display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:12px}' +
    '.tr-dots{display:flex;gap:5px}.tr-dots i{width:6px;height:6px;border-radius:50%;background:var(--line2)}.tr-dots i.on{background:var(--hot)}' +
    '.tr-btns{display:flex;gap:8px}' +
    '.tr-back{background:none;border:1px solid var(--line2);color:var(--fg);padding:7px 12px}' +
    '.tr-next{background:var(--fg);border:1px solid var(--fg);color:var(--bg);padding:7px 14px}' +
    '.tr-act{display:block;width:100%;margin-top:14px;background:var(--hot);border:1px solid var(--hot);color:#fff;padding:9px 14px}.tr-act:disabled{opacity:.7;cursor:progress}' +
    '.tr-card [hidden]{display:none}' +
    '.tr-card button:focus-visible{outline:2px solid var(--hot);outline-offset:2px}';

  var root, spot, card, i = 0, open = false, raf = 0, poll = 0, lastFocus, styled = false;

  function shown(el) {
    if (!el || el.closest('[hidden]')) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function find(s) {
    var list = [].concat(s.el);
    for (var k = 0; k < list.length; k++) {
      var e = typeof list[k] === 'function' ? list[k]() : document.querySelector(list[k]);
      if (shown(e)) return { e: e, fb: k > 0 };
    }
    return { e: null, fb: true };
  }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function build() {
    if (!styled) { var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); styled = true; }
    root = document.createElement('div');
    root.className = 'tr-root';
    root.innerHTML =
      '<div class="tr-spot"></div>' +
      '<div class="tr-card" role="dialog" aria-modal="true" aria-labelledby="tr-t" aria-describedby="tr-b">' +
      '<div class="tr-top"><span class="tr-n"></span></div>' +
      '<p class="tr-pre" hidden></p><h3 class="tr-t" id="tr-t"></h3><p class="tr-b" id="tr-b"></p>' +
      '<button type="button" class="tr-act" hidden></button>' +
      '<div class="tr-foot"><div class="tr-dots">' + STEPS.map(function () { return '<i></i>'; }).join('') + '</div>' +
      '<div class="tr-btns"><button type="button" class="tr-skip">skip</button><button type="button" class="tr-back">back</button><button type="button" class="tr-next">next</button></div></div>' +
      '</div>';
    document.body.appendChild(root);
    spot = root.querySelector('.tr-spot');
    card = root.querySelector('.tr-card');
    root.querySelector('.tr-skip').onclick = finish;
    root.querySelector('.tr-back').onclick = function () { if (i > 0) go(i - 1); };
    root.querySelector('.tr-next').onclick = function () { i < STEPS.length - 1 ? go(i + 1) : finish(); };
  }

  function go(n) {
    i = n;
    var s = STEPS[i], t = find(s), last = i === STEPS.length - 1;
    root.querySelector('.tr-n').textContent = (i + 1) + ' / ' + STEPS.length;
    var pre = root.querySelector('.tr-pre');
    pre.hidden = !(t.fb && s.pre);
    pre.textContent = s.pre || '';
    root.querySelector('.tr-t').textContent = s.t;
    root.querySelector('.tr-b').innerHTML = esc(s.b);
    root.querySelector('.tr-back').hidden = i === 0;
    var act = root.querySelector('.tr-act');
    clearInterval(poll);
    act.hidden = !(s.act && !(s.act.done && s.act.done()));
    act.disabled = false;
    act.textContent = s.act ? s.act.label : '';
    act.onclick = s.act ? function () { runAct(s.act); } : null;
    var nx = root.querySelector('.tr-next');
    nx.textContent = last ? 'done' : 'next';
    [].forEach.call(root.querySelectorAll('.tr-dots i'), function (d, k) { d.className = k === i ? 'on' : ''; });
    if (t.e) {
      var r = t.e.getBoundingClientRect(), vh = innerHeight;
      var top = r.height > vh * 0.5 || innerWidth < 640 ? 72 : Math.max(72, (vh - r.height) / 2 - 80);
      window.scrollTo({ top: Math.max(0, scrollY + r.top - top), behavior: reduce ? 'auto' : 'smooth' });
    }
    nx.focus({ preventScroll: true });
  }

  function runAct(a) {
    var act = root.querySelector('.tr-act'), at = i, t0 = Date.now();
    a.run();
    act.disabled = true;
    act.textContent = a.busy || 'working…';
    poll = setInterval(function () {
      if (!open || i !== at) return clearInterval(poll);
      if (a.done()) { clearInterval(poll); setTimeout(function () { if (open && i === at) go(i + 1); }, 600); }
      else if (Date.now() - t0 > 120000) { clearInterval(poll); act.disabled = false; act.textContent = a.label; }
    }, 500);
  }

  function place() {
    if (!open) return;
    var t = find(STEPS[i]), vw = innerWidth, vh = innerHeight;
    var cw = card.offsetWidth, ch = card.offsetHeight, pad = 8, gap = 14, top, left;
    if (!t.e) {
      spot.style.opacity = 0;
      root.classList.add('tr-dim');
      top = (vh - ch) / 2; left = (vw - cw) / 2;
    } else {
      var r = t.e.getBoundingClientRect();
      root.classList.remove('tr-dim');
      spot.style.opacity = 1;
      spot.style.top = (r.top - pad) + 'px';
      spot.style.left = (r.left - pad) + 'px';
      spot.style.width = (r.width + pad * 2) + 'px';
      spot.style.height = (r.height + pad * 2) + 'px';
      if (vw < 640) { top = vh - ch - 16; left = (vw - cw) / 2; }
      else {
        top = r.bottom + pad + gap;
        if (top + ch > vh - 16) top = r.top - pad - gap - ch;
        left = Math.min(Math.max(16, r.left), vw - cw - 16);
        if (top < 16) { top = vh - ch - 24; left = vw - cw - 24; }
      }
    }
    card.style.top = Math.round(top) + 'px';
    card.style.left = Math.round(left) + 'px';
    raf = requestAnimationFrame(place);
  }

  function key(e) {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); finish(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); root.querySelector('.tr-next').click(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (i > 0) go(i - 1); }
    else if (e.key === 'Tab') {
      var b = [].filter.call(card.querySelectorAll('button'), function (x) { return !x.hidden; });
      var k = b.indexOf(document.activeElement);
      e.preventDefault();
      b[(k + (e.shiftKey ? b.length - 1 : 1)) % b.length].focus();
    }
  }

  function start() {
    if (open) return;
    lastFocus = document.activeElement;
    build();
    open = true;
    document.addEventListener('keydown', key, true);
    go(0);
    raf = requestAnimationFrame(place);
  }
  function finish() {
    if (!open) return;
    open = false;
    cancelAnimationFrame(raf);
    clearInterval(poll);
    document.removeEventListener('keydown', key, true);
    root.remove();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  window.startTour = start;
  [].forEach.call(document.querySelectorAll('[data-tour]'), function (a) {
    a.addEventListener('click', function (e) { e.preventDefault(); start(); });
  });
  var today = new Date().toDateString(), lastDay = null;
  try { lastDay = sessionStorage.getItem('tour-shown'); } catch (e) {}
  if (lastDay !== today && !(typeof SKIP_AUTO === 'function' && SKIP_AUTO())) {
    try { sessionStorage.setItem('tour-shown', today); } catch (e) {}
    var kick = function () { setTimeout(start, 900); };
    document.readyState === 'complete' ? kick() : addEventListener('load', kick);
  }
})();
