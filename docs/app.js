// Gecko Daily — renders the static snapshot (data.json) only.
// No API calls from the browser, no trading signals, no backtests.
// Watchlist lives in localStorage on this device.
(function () {
  'use strict';

  var WATCH_KEY = 'gecko-daily-watchlist';
  var data = null;
  var view = 'today';
  var detailAddr = null;

  function loadWatchlist() {
    try {
      var raw = localStorage.getItem(WATCH_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function saveWatchlist(list) {
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify(list));
    } catch (e) {
      /* storage unavailable — watchlist just won't persist */
    }
  }

  function isWatched(addr) {
    return loadWatchlist().indexOf(addr) !== -1;
  }

  function toggleWatch(addr) {
    var list = loadWatchlist();
    var i = list.indexOf(addr);
    if (i === -1) list.push(addr);
    else list.splice(i, 1);
    saveWatchlist(list);
    render();
  }

  function fmtPrice(v) {
    if (v === null || v === undefined) return '—';
    var n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1) return '$' + n.toFixed(2);
    if (n >= 0.01) return '$' + n.toFixed(4);
    return '$' + n.toPrecision(2);
  }

  function fmtUsd(v) {
    if (v === null || v === undefined) return '—';
    var n = Number(v);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000000) return '$' + (n / 1000000).toFixed(n >= 10000000 ? 0 : 1) + 'M';
    if (n >= 1000) return '$' + (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'K';
    return '$' + n.toFixed(0);
  }

  function fmtPct(v) {
    if (v === null || v === undefined) return '—';
    var n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(Math.abs(n) >= 100 ? 0 : 1) + '%';
  }

  function fmtInt(v) {
    if (v === null || v === undefined) return '—';
    return Number(v).toLocaleString('en-US');
  }

  function shortAddr(addr) {
    if (!addr) return '';
    return addr.slice(0, 4) + '…' + addr.slice(-4);
  }

  function chgClass(v) {
    if (v === null || v === undefined) return 'flat';
    return v > 0.5 ? 'up' : v < -0.5 ? 'down' : 'flat';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function riskBadge(risk) {
    var level = (risk && risk.level) || 'Medium';
    return '<span class="risk ' + level.toLowerCase() + '">' + esc(level) + ' risk</span>';
  }

  function safetyBadge(safety) {
    if (!safety || !safety.verdict) return '';
    var v = safety.verdict;
    var cls = v === 'Safe' ? 'safe' : v === 'Be careful' ? 'careful' : v === 'Risky' ? 'risky' : 'unknown';
    var mark = v === 'Safe' ? '✓ ' : v === 'Risky' ? '! ' : v === 'Be careful' ? '! ' : '? ';
    return '<span class="safety ' + cls + '">' + mark + 'Safety: ' + esc(v) + '</span>';
  }

  function watchButton(pick) {
    var watched = isWatched(pick.tokenAddress);
    return (
      '<button class="btn ghost' + (watched ? ' watching' : '') + '" data-watch="' + esc(pick.tokenAddress) + '">' +
      (watched ? '★ Watching' : '☆ Watch') +
      '</button>'
    );
  }

  function cardHtml(pick) {
    return (
      '<article class="card">' +
      '<div class="card-top"><span class="rank">#' + pick.rank + '</span><h2>' + esc(pick.name) +
      ' <span class="token-addr">' + esc(shortAddr(pick.tokenAddress)) + '</span></h2></div>' +
      '<div class="price-row"><span class="price">' + fmtPrice(pick.priceUsd) + '</span>' +
      '<span class="chg ' + chgClass(pick.change24) + '">' + fmtPct(pick.change24) + ' today</span>' +
      riskBadge(pick.risk) + safetyBadge(pick.safety) + '</div>' +
      '<p class="why">' + esc(pick.why) + '</p>' +
      '<p class="what">' + esc(pick.what) + '</p>' +
      '<div class="mini-stats"><span>Traded today <b>' + fmtUsd(pick.volume24) + '</b></span>' +
      '<span><b>' + fmtInt(pick.traders24) + '</b> people trading</span>' +
      '<span>Pool <b>' + fmtUsd(pick.liquidityUsd) + '</b></span></div>' +
      '<div class="card-actions">' +
      '<button class="btn" data-detail="' + esc(pick.tokenAddress) + '">Details</button>' +
      watchButton(pick) +
      '</div></article>'
    );
  }

  function sparkSvg(spark) {
    if (!spark || !spark.points || spark.points.length < 2) return '';
    var pts = spark.points;
    var min = Math.min.apply(null, pts);
    var max = Math.max.apply(null, pts);
    var range = max - min || 1;
    var w = 520;
    var h = 90;
    var pad = 4;
    var coords = pts.map(function (v, i) {
      var x = pad + (i * (w - pad * 2)) / (pts.length - 1);
      var y = pad + (1 - (v - min) / range) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    var last = pts[pts.length - 1];
    var first = pts[0];
    var color = last >= first ? '#2f7d32' : '#a93226';
    return (
      '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Price chart">' +
      '<polyline points="' + coords.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>' +
      '</svg>'
    );
  }

  function safetyHtml(safety) {
    if (!safety || !safety.verdict || !safety.checks) {
      return '<p class="plain-note">Safety checks weren\u2019t run for this snapshot.</p>';
    }
    var v = safety.verdict;
    var cls = v === 'Safe' ? 'safe' : v === 'Be careful' ? 'careful' : v === 'Risky' ? 'risky' : 'unknown';
    var rows = safety.checks
      .map(function (c) {
        var mark = c.status === 'ok' ? '✓' : c.status === 'risk' ? '!' : c.status === 'warn' ? '!' : '?';
        return (
          '<div class="safety-check ' + c.status + '"><span class="safety-mark">' + mark + '</span>' +
          '<span><b>' + esc(c.label) + '</b><span class="safety-text">' + esc(c.text) + '</span></span></div>'
        );
      })
      .join('');
    return (
      '<div class="safety-box ' + cls + '"><b>' + esc(v) + '</b><p>' + esc(safety.reason) + '</p></div>' + rows
    );
  }

  function detailHtml(pick) {
    var holders = pick.holders;
    var holderRows = '';
    if (holders && holders.wallets && holders.wallets.length) {
      holderRows = holders.wallets
        .map(function (w) {
          return (
            '<div class="holder-row"><code>' + esc(shortAddr(w.address)) + '</code><span><b>' +
            Number(w.pct).toFixed(2) + '%</b> of supply</span></div>'
          );
        })
        .join('');
    } else {
      holderRows = '<p class="plain-note">Holder data was unavailable when this snapshot was made.</p>';
    }
    var spark = sparkSvg(pick.spark);
    var sparkLabel = pick.spark
      ? 'Price, last ' + pick.spark.hours + ' hours (hourly closes).'
      : 'Price chart unavailable for this snapshot.';
    return (
      '<div class="detail-card">' +
      '<h2>' + esc(pick.name) + ' <span class="token-addr">' + esc(shortAddr(pick.tokenAddress)) + '</span></h2>' +
      '<div class="price-row"><span class="price">' + fmtPrice(pick.priceUsd) + '</span>' +
      '<span class="chg ' + chgClass(pick.change24) + '">' + fmtPct(pick.change24) + ' today</span>' +
      riskBadge(pick.risk) + safetyBadge(pick.safety) + '</div>' +
      '<h3>What is it?</h3><p>' + esc(pick.what) + '</p>' +
      '<p class="plain-note">Gecko Daily has no official description for this token. Be careful with claims you see on social media.</p>' +
      '<h3>Why is it moving?</h3><p>' + esc(pick.why) + '</p>' +
      '<h3>Price recently</h3><div class="spark-wrap">' + spark + '</div>' +
      '<p class="spark-label">' + esc(sparkLabel) + '</p>' +
      '<h3>The numbers, in plain words</h3>' +
      '<table class="stat-table"><tbody>' +
      '<tr><td>Price<span class="explain">What one token costs, in dollars.</span></td><td><b>' + fmtPrice(pick.priceUsd) + '</b></td></tr>' +
      '<tr><td>Change today<span class="explain">How much the price moved in the last 24 hours.</span></td><td><b>' + fmtPct(pick.change24) + '</b></td></tr>' +
      '<tr><td>Traded today<span class="explain">How much money changed hands. More trading usually means more attention.</span></td><td><b>' + fmtUsd(pick.volume24) + '</b></td></tr>' +
      '<tr><td>People trading<span class="explain">How many different wallets traded it today.</span></td><td><b>' + fmtInt(pick.traders24) + '</b></td></tr>' +
      '<tr><td>Money in the pool<span class="explain">Cash sitting in the trading pool. Less money here means the price can jump around more.</span></td><td><b>' + fmtUsd(pick.liquidityUsd) + '</b></td></tr>' +
      '<tr><td>Total value<span class="explain">What all the tokens together would be worth at today&rsquo;s price.</span></td><td><b>' + fmtUsd(pick.fdvUsd) + '</b></td></tr>' +
      '<tr><td>Biggest wallets<span class="explain">Share held by the ten biggest wallets, not counting the pool itself. If a few wallets hold a lot, one sale can move the price.</span></td><td><b>' + (holders ? holders.sharePct.toFixed(1) + '%' : '—') + '</b></td></tr>' +
      '</tbody></table>' +
      '<h3>Biggest wallets</h3>' + holderRows +
      '<h3>Risk, in plain words</h3>' +
      '<div class="risk-box ' + (pick.risk.level || 'Medium').toLowerCase() + '"><b>' + esc(pick.risk.level) + ' risk</b><p>' + esc(pick.risk.reason) + '</p></div>' +
      '<p class="plain-note">Risk here means: how wildly the price can swing, and how easily one wallet can move it. It is not a prediction.</p>' +
      '<h3>Is this token safe?</h3>' + safetyHtml(pick.safety) +
      '<p class="plain-note">Safety here means: can the creator change the rules (print more tokens, freeze accounts), and how concentrated the supply is. It is not a guarantee — a token can still lose all its value.</p>' +
      '<div class="card-actions">' + watchButton(pick) + '</div>' +
      '</div>'
    );
  }

  function show(viewName) {
    view = viewName;
    document.getElementById('view-today').hidden = viewName !== 'today';
    document.getElementById('view-watchlist').hidden = viewName !== 'watchlist';
    document.getElementById('view-detail').hidden = viewName !== 'detail';
    document.getElementById('tab-today').classList.toggle('active', viewName === 'today');
    document.getElementById('tab-watchlist').classList.toggle('active', viewName === 'watchlist');
    window.scrollTo(0, 0);
  }

  function render() {
    if (!data) return;
    var watched = loadWatchlist();
    document.getElementById('watch-count').textContent = watched.length;
    var gen = new Date(data.meta.generatedAt);
    var dateStr = gen.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    var timeStr = gen.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
    document.getElementById('snapshot-line').textContent =
      "Today's picks · " + dateStr + ' · Data as of ' + timeStr + ' UTC · Market data by CoinGecko';
    document.getElementById('today-intro').textContent =
      'These ' + data.picks.length + ' tokens had the most trading activity on Solana today. ' +
      'This is not a recommendation — just what\u2019s busy.';
    document.getElementById('pick-list').innerHTML = data.picks.map(cardHtml).join('');

    var watchedPicks = data.picks.filter(function (p) { return watched.indexOf(p.tokenAddress) !== -1; });
    document.getElementById('watch-list').innerHTML = watchedPicks.map(cardHtml).join('');
    document.getElementById('watch-empty').hidden = watchedPicks.length > 0;

    if (view === 'detail' && detailAddr) {
      var pick = null;
      for (var i = 0; i < data.picks.length; i++) {
        if (data.picks[i].tokenAddress === detailAddr) pick = data.picks[i];
      }
      if (pick) document.getElementById('detail-body').innerHTML = detailHtml(pick);
      else show('today');
    }
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-detail]');
    if (t) {
      detailAddr = t.getAttribute('data-detail');
      show('detail');
      render();
      return;
    }
    var w = e.target.closest('[data-watch]');
    if (w) {
      toggleWatch(w.getAttribute('data-watch'));
      return;
    }
    var tab = e.target.closest('[data-view]');
    if (tab) {
      show(tab.getAttribute('data-view'));
      render();
    }
  });

  document.getElementById('back-btn').addEventListener('click', function () {
    show('today');
    render();
  });

  fetch('data.json')
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (json) {
      data = json;
      render();
    })
    .catch(function () {
      document.getElementById('load-error').hidden = false;
      document.getElementById('snapshot-line').textContent = 'Today\u2019s picks are unavailable right now.';
    });
})();
