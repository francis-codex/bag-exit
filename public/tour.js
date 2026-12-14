/* first-visit tour: one card per part of the page. replay with any [data-tour] link or window.startTour() */
(function () {
  var KEY = 'bag-exit-tour-v1';
  var SKIP_AUTO = function () { return new URLSearchParams(location.search).has('address'); };
  var STEPS = [
    { el: '.top .brand', t: 'welcome to bag exit',
      b: "your wallet shows a price for every coin. bag exit shows what you'd really get if you sold today. free, read-only, nothing to sign. here's a quick run through." },
    { el: ['#f', 'main'], t: 'paste a wallet',
      b: "drop any solana address in here and hit scan. yours or anyone's. you don't connect a wallet to look." },
    { el: '#sample', t: 'no wallet handy?',
      b: 'try a sample wallet to see a full scan, start to finish, in about 30 seconds.' },
    { el: ['#headline', '#f'], pre: 'shows up after you scan', t: 'the real number',
      b: "the top line puts your paper value next to your exit value: the usdc you'd actually get selling everything now, and how much you'd lose doing it." },
    { el: ['#out .card', '#f'], pre: 'shows up after you scan', t: 'coin by coin',
      b: "every coin with its mark value, exit value and haircut. red means you'd lose 20% or more selling in one go. the grade (a to d) says how far to trust the number, and registry shows if the solana foundation lists the coin." },
    { el: ['#limitwrap', '#f'], pre: 'shows up after you scan', t: 'sell in slices',
      b: 'tap plan on a coin to split the sale into small slices. set how far each slice is allowed to move the price here. run plan sets up a jupiter dca from your own wallet: you sign, cancel any time.' },
    { el: ['#sharewrap', '#f'], pre: 'shows up after you scan', t: 'share your exit card',
      b: 'get a link with an image of your exit card and post it on x. the card shows your bags, not your cash.' },
    { el: ['#orders', '#f'], pre: 'shows up when a wallet has live plans', t: 'your active sell plans',
      b: 'any jupiter dca orders running from this wallet show here, each with a cancel button.' },
    { el: '#how', t: 'how to read your scan',
      b: "every term on the page, explained. light or dark mode sits top right, the source code is in the footer, and 'tour' up top plays this again." }
  ];
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var css =
    '.tr-root{position:fixed;inset:0;z-index:9999;font-family:var(--sans,system-ui,sans-serif)}' +
    '.tr-root.tr-dim{background:rgba(0,0,0,.55)}' +
    '.tr-spot{position:fixed;border-radius:10px;box-shadow:0 0 0 200vmax rgba(0,0,0,.55);outline:2px solid var(--hot);outline-offset:0;pointer-events:none;transition:top .25s var(--ease,ease),left .25s var(--ease,ease),width .25s var(--ease,ease),height .25s var(--ease,ease),opacity .2s}' +
    '.tr-card{position:fixed;width:min(360px,calc(100vw - 32px));box-sizing:border-box;background:var(--panel,var(--bg));color:var(--fg);border:1px solid var(--line2);border-radius:14px;padding:18px 20px 16px;box-shadow:0 18px 48px rgba(0,0,0,.28);transition:top .25s var(--ease,ease),left .25s var(--ease,ease)}' +
    '.tr-top{display:flex;justify-content:space-between;align-items:center;font:500 11px var(--mono,ui-monospace,monospace);color:var(--faint);letter-spacing:.04em;text-transform:none}' +
    '.tr-card button{font:500 13px var(--sans,system-ui,sans-serif);cursor:pointer;border-radius:8px;text-transform:none;letter-spacing:0}' +
    '.tr-skip{background:none;border:0;color:var(--dim);padding:4px 0}.tr-skip:hover{color:var(--fg)}' +
    '.tr-pre{margin:12px 0 0;font:500 11px var(--mono,ui-monospace,monospace);color:var(--hot)}' +
    '.tr-t{margin:10px 0 6px;font:600 17px/1.3 var(--sans,system-ui,sans-serif);letter-spacing:-.02em;color:var(--fg);text-transform:none}' +
    '.tr-pre+.tr-t{margin-top:4px}' +
    '.tr-b{margin:0;font:400 14px/1.55 var(--sans,system-ui,sans-serif);color:var(--dim);text-transform:none;letter-spacing:0}' +
    '.tr-foot{display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:12px}' +
    '.tr-dots{display:flex;gap:5px}.tr-dots i{width:6px;height:6px;border-radius:50%;background:var(--line2)}.tr-dots i.on{background:var(--hot)}' +
    '.tr-btns{display:flex;gap:8px}' +
    '.tr-back{background:none;border:1px solid var(--line2);color:var(--fg);padding:7px 12px}' +
    '.tr-next{background:var(--fg);border:1px solid var(--fg);color:var(--bg);padding:7px 14px}' +
    '.tr-card button:focus-visible{outline:2px solid var(--hot);outline-offset:2px}';

  var root, spot, card, i = 0, open = false, raf = 0, lastFocus, styled = false;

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
  function seen() { try { return !!localStorage.getItem(KEY); } catch (e) { return true; } }
  function mark() { try { localStorage.setItem(KEY, '1'); } catch (e) {} }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function build() {
    if (!styled) { var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); styled = true; }
    root = document.createElement('div');
    root.className = 'tr-root';
    root.innerHTML =
      '<div class="tr-spot"></div>' +
      '<div class="tr-card" role="dialog" aria-modal="true" aria-labelledby="tr-t" aria-describedby="tr-b">' +
      '<div class="tr-top"><span class="tr-n"></span><button type="button" class="tr-skip">skip tour</button></div>' +
      '<p class="tr-pre" hidden></p><h3 class="tr-t" id="tr-t"></h3><p class="tr-b" id="tr-b"></p>' +
      '<div class="tr-foot"><div class="tr-dots">' + STEPS.map(function () { return '<i></i>'; }).join('') + '</div>' +
      '<div class="tr-btns"><button type="button" class="tr-back">back</button><button type="button" class="tr-next">next</button></div></div>' +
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
    mark();
    cancelAnimationFrame(raf);
    document.removeEventListener('keydown', key, true);
    root.remove();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  window.startTour = start;
  [].forEach.call(document.querySelectorAll('[data-tour]'), function (a) {
    a.addEventListener('click', function (e) { e.preventDefault(); start(); });
  });
  if (!seen() && !(typeof SKIP_AUTO === 'function' && SKIP_AUTO())) {
    var kick = function () { setTimeout(function () { if (!seen()) start(); }, 900); };
    document.readyState === 'complete' ? kick() : addEventListener('load', kick);
  }
})();
