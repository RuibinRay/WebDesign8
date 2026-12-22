/*
 * HORÆ: scroll films. A film here is one or more Kling shots chained end to start (js/shots.js, `films`),
 * played on a canvas by a position the page sets, so the same clock that turns the drawn hands can play it.
 *
 *   var f = HZ_FILM.make(host, ['day-am', 'day-pm', 'day-eve'], { onTier: fn })
 *   f.tier                 'frames' | 'stills' | 'board'
 *   f.set(pos)             pos runs from 0 (the first still) to the number of shots (the last still)
 *   f.state()              { tier, pos, frame, loaded } for tests
 *
 * Three tiers, so the scene is designed whatever exists:
 *   frames   assets/film/<name>/d|m/0001.webp…  (listed in ready.js by optimize.mjs): unpacked ahead of the
 *            playhead, each frame blended into the next, coarse frames first so scrubbing works early
 *   stills   every start and end still exists: they crossfade by position, with a slow push-in
 *   board    nothing yet: the host stays empty and the drawn scene underneath is the storyboard
 *
 * On a portrait phone the 'm' set is used: optimize.mjs crops it from the film at the shot's `focus`.
 */
(function (root) {
  var S = root.HORAE_SHOTS, READY = root.HORAE_READY || {}, MEDIA = root.HZ_MEDIA;
  var FILMS = READY.film || {};
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var smooth = function (t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  var phone = function () { return root.matchMedia('(max-width: 760px) and (orientation: portrait)').matches; };
  var shot = function (name) { return S.films.filter(function (f) { return f.name === name; })[0]; };

  function make(host, names, opt) {
    opt = opt || {};
    var segs = names.map(shot);
    var stills = [segs[0].start].concat(segs.map(function (s) { return s.end; }));
    var focus = segs[0].focus == null ? 0.5 : segs[0].focus;
    /* fit 'contain': the whole frame shows (an object centred on a plain backdrop, like the box); phones then
       use the full frames, not the portrait crop, which would cut the object */
    var contain = opt.fit === 'contain';
    var set = !contain && phone() && segs.every(function (s) { return !FILMS[s.name] || FILMS[s.name].m; }) ? 'm' : 'd';
    var counts = segs.map(function (s) { return FILMS[s.name] ? FILMS[s.name][set] || 0 : 0; });
    var stillsReady = stills.every(function (id) { return MEDIA.ready(id); });
    /* frames when every shot has its film, or some do and the stills can stand in for the rest */
    var tier = counts.every(Boolean) || (counts.some(Boolean) && stillsReady) ? 'frames' : stillsReady ? 'stills' : 'board';
    host.classList.add('film', 'film--' + tier);
    if (contain) host.classList.add('film--contain');
    var api = { tier: tier, set: function () {}, state: function () { return { tier: tier }; } };
    if (opt.onTier) opt.onTier(tier);
    if (tier === 'board') return api;

    var pos = 0;

    /* ── stills: stacked images, crossfaded by position ── */
    if (tier === 'stills') {
      var imgs = stills.map(function (id, k) {
        var i = document.createElement('img');
        i.className = 'film__still';
        i.src = 'assets/img/' + id + '.webp';
        i.srcset = 'assets/img/' + id + '-sm.webp 900w, assets/img/' + id + '.webp 2000w';
        i.sizes = '100vw';
        i.alt = '';
        i.decoding = 'async';
        i.style.objectPosition = (focus * 100).toFixed(0) + '% 50%';
        i.style.opacity = k ? 0 : 1;
        host.appendChild(i);
        return i;
      });
      api.set = function (p) {
        pos = clamp(p, 0, segs.length);
        var calm = root.HZ_UI && root.HZ_UI.reduce();
        imgs.forEach(function (im, k) {
          /* still k fades in over shot k-1, on top of the earlier ones (later stills come later in the DOM) */
          var o = k === 0 ? 1 : smooth(pos - (k - 1));
          im.style.opacity = o.toFixed(3);
          im.style.transform = calm ? '' : 'scale(' + (1.02 + 0.04 * (pos / segs.length)).toFixed(4) + ')';
        });
      };
      api.state = function () { return { tier: tier, pos: +pos.toFixed(4), stills: stills }; };
      return api;
    }

    /* ── frames: one canvas, every shot's frames ──
       Each frame is kept as its compressed file and unpacked into a bitmap before it is needed, off the main
       thread. (Drawing a WebP straight from an <img> unpacks it on the spot: 17 ms for a day frame and 32–44 ms
       for a 2560 px one, measured, against about 2 ms for a ready bitmap. That was the judder.) Only the frames
       around the playhead stay unpacked, more of them ahead of the scroll than behind it.
       Between two frames the later one is laid over the earlier by how far the film has got, so a slow scroll
       moves continuously instead of stepping. */
    var canvas = document.createElement('canvas');
    canvas.className = 'film__canvas';
    host.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    var frames = segs.map(function () { return []; }), loaded = 0, started = false, drawn = '';
    var stand = {}; /* stills standing in for a missing film: id → Image */
    var src = function (k, i) { return 'assets/film/' + segs[k].name + '/' + set + '/' + String(i + 1).padStart(4, '0') + '.webp'; };
    var AHEAD = phone() ? 9 : 10, BEHIND = 4, KEEP = phone() ? 14 : 22;
    var canBitmap = !!(root.createImageBitmap && root.fetch) && location.protocol !== 'file:';
    var bits = {}, decoding = 0, dir = 1; /* bits: 'k:i' → ImageBitmap (or an <img> where bitmaps are not possible) */

    /* Two phases. load(): every 16th frame of every shot (enough to scrub, about a tenth of the weight).
       more(): the rest, coarse to fine, and within each pass nearest to where the film is now first.
       A page calls more() when the visitor starts to play the film (or on an idle desktop); a film made
       with { eager: true } (the default) asks for everything at once, as before. */
    var order = [], next = 0, active = 0, fine = false;
    var queue = function (k, i) { if (counts[k] && i >= 0 && i < counts[k] && !frames[k][i]) { frames[k][i] = 'q'; order.push([k, i]); } };
    function more() {
      if (fine) return;
      fine = true;
      if (!started) load();
      var here = pos;
      /* a phone stops at every second frame of a 24-a-second film: the blend covers the gap, the download halves */
      [8, 4, 2, 1].forEach(function (step) {
        var pass = [];
        segs.forEach(function (s, k) { if (step === 1 && phone() && counts[k] > 90) return; for (var i = 0; i < counts[k]; i += step) if (!frames[k][i]) pass.push([k, i, Math.abs(k + i / Math.max(1, counts[k] - 1) - here)]); });
        pass.sort(function (a, b) { return a[2] - b[2]; }).forEach(function (q) { queue(q[0], q[1]); });
      });
      pump();
    }
    function load() {
      if (started) return;
      started = true;
      segs.forEach(function (s, k) {
        for (var i = 0; i < counts[k]; i += 16) queue(k, i);
        queue(k, counts[k] - 1);
      });
      segs.forEach(function (sg, k) {
        if (counts[k]) return;
        [sg.start, sg.end].forEach(function (id) {
          if (stand[id]) return;
          var im = new Image();
          im.decoding = 'async';
          im.onload = function () { stand[id] = im; draw(true); };
          im.src = 'assets/img/' + id + (phone() ? '-sm' : '') + '.webp';
          stand[id] = null;
        });
      });
      pump();
      if (opt.eager !== false && opt.phased !== true) more();
    }
    function pump() {
      while (active < 6 && next < order.length) {
        active++;
        (function (k, i) {
          var done = function (file) { if (file) { frames[k][i] = file; loaded++; } active--; pump(); if (file) { unpack(); if (!canBitmap) draw(false); } };
          if (canBitmap) fetch(src(k, i)).then(function (r) { return r.ok ? r.blob() : null; }).then(done, function () { done(null); });
          else { var im = new Image(); im.decoding = 'async'; im.onload = function () { bits[k + ':' + i] = im; done(im); }; im.onerror = function () { done(null); }; im.src = src(k, i); }
        })(order[next][0], order[next][1]);
        next++;
      }
    }
    var has = function (k, i) { var f = frames[k] && frames[k][i]; return !!f && f !== 'q'; };
    function nearest(k, i, ok) {
      for (var d = 0; d < counts[k]; d++) {
        if (ok(k, i - d)) return i - d;
        if (ok(k, i + d)) return i + d;
      }
      return -1;
    }
    var hasBit = function (k, i) { return !!bits[k + ':' + i]; };
    /* where the film is, as a shot and a fractional frame */
    function head() {
      var k = Math.min(segs.length - 1, Math.floor(pos)), t = pos >= segs.length ? 1 : pos - k;
      return { k: k, t: t, f: t * Math.max(0, counts[k] - 1) };
    }
    /* the frames to have unpacked, most wanted first: under the playhead, ahead of it, then just behind it */
    function wanted() {
      var h = head(), base = Math.floor(h.f + 1e-6), list = [], add = function (j) {
        var k = h.k;
        while (j < 0 && k > 0 && counts[k - 1]) { k--; j += counts[k]; }
        while (j >= counts[k] && k < segs.length - 1 && counts[k + 1]) { j -= counts[k]; k++; }
        if (j >= 0 && j < counts[k] && has(k, j)) list.push([k, j]);
      };
      if (!counts[h.k]) return list;
      if (!has(h.k, base)) { var n = nearest(h.k, base, has); if (n > -1) list.push([h.k, n]); }
      add(base); add(base + 1);
      for (var a = 1; a <= AHEAD; a++) { add(base + (dir > 0 ? 1 + a : -a)); if (a <= BEHIND) add(base + (dir > 0 ? -a : 1 + a)); }
      return list;
    }
    function unpack() {
      if (!canBitmap) return;
      var list = wanted();
      for (var n = 0; n < list.length && decoding < 3; n++) {
        (function (k, i) {
          var key = k + ':' + i;
          if (bits[key] !== undefined) return;
          bits[key] = null; decoding++;
          root.createImageBitmap(frames[k][i]).then(function (b) { bits[key] = b; }, function () { delete bits[key]; frames[k][i] = null; })
            .then(function () { decoding--; trim(); draw(false); unpack(); });
        })(list[n][0], list[n][1]);
      }
    }
    /* let go of the bitmaps furthest from the playhead */
    function trim() {
      var keys = Object.keys(bits).filter(function (q) { return bits[q]; });
      if (keys.length <= KEEP) return;
      var h = head(), here = h.k * 1000 + h.f, far = function (q) { var s = q.split(':'); return Math.abs(+s[0] * 1000 + +s[1] - here); };
      keys.sort(function (a, b) { return far(b) - far(a); }).slice(0, keys.length - KEEP).forEach(function (q) { if (bits[q].close) bits[q].close(); delete bits[q]; });
    }
    var W = 0, H = 0;
    function size() {
      /* the box before any camera move (transform); opt.zoom: how close the camera will come, so the film stays sharp */
      var w = host.offsetWidth, h = host.offsetHeight, dpr = Math.min(root.devicePixelRatio || 1, 2);
      if (opt.zoom && w) dpr = Math.max(dpr, Math.min(dpr * opt.zoom, 1920 / w));
      W = Math.max(1, Math.round(w * dpr)); H = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; drawn = ''; }
    }
    var cur = { k: 0, i: 0, mix: 0 };
    function paint(im, alpha) {
      var iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
      var sc = (contain ? Math.min : Math.max)(W / iw, H / ih), w = iw * sc, h = ih * sc;
      ctx.globalAlpha = alpha;
      ctx.drawImage(im, (W - w) * focus, (H - h) / 2, w, h);
      ctx.globalAlpha = 1;
    }
    function draw(force) {
      var h = head(), k = h.k;
      if (!counts[k]) {
        /* no film for this shot yet: its two stills crossfade */
        var A = stand[segs[k].start], B = stand[segs[k].end];
        if (!A || !B) return;
        var tk = k + ':s' + Math.round(h.t * 200);
        if (tk === drawn && !force) return;
        if (contain) ctx.clearRect(0, 0, W, H);
        paint(A, 1); paint(B, smooth(h.t));
        drawn = tk; cur = { k: k, i: -1, mix: 0 };
        host.classList.add('has-frame');
        return;
      }
      var base = Math.min(counts[k] - 1, Math.floor(h.f + 1e-6)), i = nearest(k, base, hasBit);
      if (i < 0) return;
      /* the last 6% at either end of the step counts as arrived, so a film at rest is one clean frame */
      var up = i === base && hasBit(k, base + 1) ? base + 1 : (i === base || i === base - 1) && hasBit(k, i + 2) ? i + 2 : -1;
      var mix = up > -1 ? clamp(((h.f - i) / (up - i) - 0.06) / 0.88, 0, 1) : 0;
      var key = k + ':' + i + ':' + Math.round(mix * 40);
      if (key === drawn && !force) return;
      if (contain) ctx.clearRect(0, 0, W, H);
      paint(bits[k + ':' + i], 1);
      if (mix > 0.012) paint(bits[k + ':' + up], mix);
      drawn = key; cur = { k: k, i: i, mix: mix };
      host.classList.add('has-frame');
    }
    api.set = function (p) {
      p = clamp(p, 0, segs.length);
      if (p !== pos) dir = p > pos ? 1 : -1;
      pos = p;
      draw(false);
      unpack();
    };
    api.load = load;
    api.more = more;
    api.resize = function () { size(); draw(true); };
    api.state = function () {
      return { tier: tier, pos: +pos.toFixed(4), shot: segs[cur.k].name, frame: cur.i + 1, mix: +cur.mix.toFixed(2), of: counts[cur.k], loaded: loaded, set: set,
        unpacked: Object.keys(bits).filter(function (q) { return bits[q]; }).length };
    };
    size();
    /* the frame's own box, not the window: a film made inside a hidden section has no size until the section shows */
    if (root.ResizeObserver) new ResizeObserver(function () { size(); draw(true); }).observe(host);
    else root.addEventListener('resize', function () { size(); draw(true); });
    if (opt.eager !== false) load();
    return api;
  }

  /* where a clock hour falls in a chain of day shots (each knows its `from` and `to` hour) */
  function hourPos(names, hh) {
    var segs = names.map(shot), first = segs[0].from, last = segs[segs.length - 1].to;
    var h = hh < 4.5 ? hh + 24 : hh;                       /* past midnight is still the night */
    if (h <= first) return 0;
    if (h >= last) return segs.length;
    for (var k = 0; k < segs.length; k++) if (h <= segs[k].to) return k + (h - segs[k].from) / (segs[k].to - segs[k].from);
    return segs.length;
  }

  root.HZ_FILM = { make: make, hourPos: hourPos, shot: shot };
})(window);
