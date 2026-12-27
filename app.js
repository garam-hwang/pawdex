/* Pawdex demo app — zero backend, everything runs in this browser tab. */
(function () {
  'use strict';

  var CARE_RM_PER_DAY = 3.0;   // assumption: RM 3.00 per animal-day of basic shelter care
  var BASKET_SIZE = 5;
  var RESCUER_CAP = 2;
  var LS_KEY = 'pawdex-demo-v1';
  var MONTH_LABEL = 'December 2026';

  var DATA = null;   // { model, modelBytes, animals, catalog, methodology, photos }
  var model = null;
  var petById = {};
  var pool = [];     // animals sorted by predicted risk (desc)

  var state = { budget: 100, rollover: true, graduated: [], events: [], built: false, sponsor: 'PDX-0071', fresh: [] };

  // source-feature -> human driver group
  var DRIVER_GROUPS = {
    age: ['Age', 'log_age', 'age_unknown'],
    photos: ['PhotoAmt', 'log_photo', 'has_photo'],
    video: ['VideoAmt', 'has_video'],
    fee: ['Fee', 'log_fee', 'fee_paid'],
    quantity: ['Quantity'],
    description: ['desc_len', 'desc_words', 'has_desc'],
    name: ['has_name', 'name_len'],
    sentiment: ['sent_score', 'sent_mag', 'sent_n', 'sent_mean_score', 'sent_min_score', 'sent_frac_neg', 'sent_frac_pos', 'sent_n_entities', 'sent_sum_mag', 'sent_lang_other'],
    photoMeta: ['meta_n_photos', 'meta_n_labels', 'meta_top1_score', 'meta_cat_frac', 'meta_dog_frac', 'meta_lum', 'meta_dark_frac', 'meta_cage_frac'],
    coat: ['n_colors', 'is_dark_coat'],
    rescuer: ['log_rescuer'],
    species: ['Type'], gender: ['Gender'], size: ['MaturitySize'], fur: ['FurLength'],
    vaccinated: ['Vaccinated'], dewormed: ['Dewormed'], sterilized: ['Sterilized'],
    health: ['Health'], state: ['State'], color: ['Color1'], breed: ['Breed1']
  };
  var SOURCE_TO_GROUP = {};
  Object.keys(DRIVER_GROUPS).forEach(function (g) {
    DRIVER_GROUPS[g].forEach(function (f) { SOURCE_TO_GROUP[f] = g; });
  });

  // ------------------------------------------------------------------ utils
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(p, d) { return (p * 100).toFixed(d == null ? 1 : d) + '%'; }
  function avg(arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : 0; }
  function sum(arr) { return arr.reduce(function (a, b) { return a + b; }, 0); }
  function uniq(arr) { var s = {}, o = []; arr.forEach(function (x) { if (!s[x]) { s[x] = 1; o.push(x); } }); return o; }
  function num(v, d) { return Number(v).toFixed(d == null ? 1 : d); }
  function escMult(n) { // 4197 -> 4,197
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function kB(bytes) { return bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : Math.round(bytes / 1024) + ' KB'; }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3600);
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      var s = JSON.parse(raw);
      if (typeof s.budget === 'number') state.budget = Math.min(500, Math.max(20, s.budget));
      if (typeof s.rollover === 'boolean') state.rollover = s.rollover;
      if (Array.isArray(s.graduated)) state.graduated = s.graduated.filter(function (id) { return petById[id]; });
      if (Array.isArray(s.events)) state.events = s.events.filter(function (e) { return e && petById[e.outId]; });
      state.built = !!s.built;
      if (s.sponsor) state.sponsor = String(s.sponsor).slice(0, 12);
    } catch (err) { /* private mode or corrupt state: start fresh */ }
  }
  function saveState() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        budget: state.budget, rollover: state.rollover, graduated: state.graduated,
        events: state.events, built: state.built, sponsor: state.sponsor
      }));
    } catch (err) { /* ignore */ }
  }

  // ------------------------------------------------------------------ model-driven helpers
  function riskBand(p) {
    if (p >= 0.75) return { cls: 'high', label: 'Very high risk' };
    if (p >= 0.5) return { cls: 'high', label: 'High risk' };
    if (p >= 0.3) return { cls: 'mid', label: 'Elevated risk' };
    if (p >= 0.12) return { cls: 'low', label: 'Moderate risk' };
    return { cls: 'low', label: 'Lower risk' };
  }

  // ---- wait-time distribution (anchored discrete-time hazard; sits in model.json -> survival)
  function waitDist(a) {
    var s = a.surv;
    if (!s) return null;
    return { p: s.p, medianLabel: s.intervals[s.median].label, middle50: bandRangeText(s.q25, s.q75),
             outer90: bandRangeText(s.q05, s.q95), median: s.median, q25: s.q25, q75: s.q75 };
  }
  function bandRangeText(lo, hi) {
    var iv = DATA.model.survival.intervals;
    if (lo === hi) return iv[lo].label;
    var a = iv[lo].lo;
    if (hi === 4) return a + '\u2013' + '100+ days';
    return a + '\u2013' + iv[hi].hi + ' days';
  }
  // integer percentages that add up to exactly 100 (largest remainder)
  function pctShares(p) {
    var raw = p.map(function (x) { return x * 100; });
    var fl = raw.map(Math.floor);
    var rem = raw.map(function (x, i) { return x - fl[i]; });
    var need = 100 - fl.reduce(function (a, b) { return a + b; }, 0);
    var idx = rem.map(function (r, i) { return i; }).sort(function (i, j) { return rem[j] - rem[i]; });
    for (var k = 0; k < need; k++) fl[idx[k % idx.length]] += 1;
    return fl;
  }
  function wdBarHtml(wd) {
    var iv = DATA.model.survival.intervals;
    var sh = pctShares(wd.p);
    var seg = iv.map(function (it, k) {
      return '<i class="wd-seg s' + k + '" style="width:' + Math.max(0, wd.p[k] * 100).toFixed(1) + '%" title="' + esc(it.label) + ': ' + sh[k] + '%"></i>';
    }).join('');
    var legend = iv.map(function (it, k) {
      return '<span' + (k === 4 ? ' class="hi"' : '') + '>' + esc(it.short) + ' <b>' + sh[k] + '%</b></span>';
    }).join('');
    var aria = iv.map(function (it, k) { return it.label + ' ' + sh[k] + '%'; }).join(', ');
    return '<div class="wd-bar" role="img" aria-label="Predicted wait-time distribution: ' + esc(aria) + '">' + seg + '</div>' +
           '<p class="wd-legend" aria-hidden="true">' + legend + '</p>';
  }

  function driverLabel(key, a) {
    switch (key) {
      case 'age': return a.ageMonths === 0 ? 'Age not stated' : a.ageLabel + ' old';
      case 'photos': return a.photos === 0 ? 'No photos yet' : a.photos === 1 ? 'Only 1 photo so far' : a.photos + ' photos so far';
      case 'video': return a.videos > 0 ? 'Comes with a video' : 'No video';
      case 'fee': return a.feeRm > 0 ? 'RM ' + a.feeRm + ' adoption fee' : 'Free adoption (RM 0)';
      case 'quantity': return a.quantity > 1 ? 'Listed with ' + a.quantity + ' animals' : 'Listed on its own';
      case 'description': return a.descriptionChars === 0 ? 'No written description' : (a.descriptionChars < 160 ? 'Short description (' + a.descriptionChars + ' chars)' : 'Detailed description (' + a.descriptionChars + ' chars)');
      case 'name': return a.name ? 'Has a name' : 'Still has no name';
      case 'sentiment': return a.hasSentiment ? 'Tone of the listing text (NLP)' : 'No listing-text sentiment';
      case 'photoMeta': return a.photos === 0 ? 'No photo analysis available' : 'What the photos show (Vision tags)';
      case 'coat': return a.color + ' coat';
      case 'rescuer': return a.rescuerListings === 1 ? 'Solo rescuer \u2014 1 listing' : 'Rescuer lists ' + a.rescuerListings + ' animals';
      case 'species': return 'Species: ' + a.species;
      case 'gender': return a.gender;
      case 'size': return a.maturity + ' build';
      case 'fur': return a.fur + ' fur';
      case 'vaccinated': return 'Vaccinated: ' + a.vaccinated;
      case 'dewormed': return 'Dewormed: ' + a.dewormed;
      case 'sterilized': return 'Sterilised: ' + a.sterilized;
      case 'health': return a.health === 'Healthy' ? 'Listed as healthy' : 'Health: ' + a.health;
      case 'state': return 'In ' + a.state;
      case 'color': return a.color + ' coat colour';
      case 'breed': return a.breed;
    }
    return key;
  }

  function topDrivers(a) {
    var agg = {}, order = [];
    (a.why.all || []).forEach(function (t) {
      var g = SOURCE_TO_GROUP[t.source] || t.source;
      if (agg[g] === undefined) { agg[g] = 0; order.push(g); }
      agg[g] += t.contribution;
    });
    var list = order.map(function (g) { return { key: g, contrib: agg[g], label: driverLabel(g, a) }; });
    list.sort(function (x, y) { return y.contrib - x.contrib; });
    var pos = list.filter(function (d) { return d.contrib > 0.02; }).slice(0, 3);
    if (pos.length < 2) pos = list.filter(function (d) { return d.contrib > 0; }).slice(0, 3);
    return pos;
  }

  // ------------------------------------------------------------------ basket rule
  function excludedSet() {
    var s = {};
    state.graduated.forEach(function (id) { s[id] = true; });
    return s;
  }
  function greedyBasket(excl) {
    var picked = [], counts = {};
    for (var i = 0; i < pool.length; i++) {
      var a = pool[i];
      if (excl[a.id]) continue;
      if ((counts[a.rescuer] || 0) >= RESCUER_CAP) continue;
      picked.push(a);
      counts[a.rescuer] = (counts[a.rescuer] || 0) + 1;
      if (picked.length >= BASKET_SIZE) break;
    }
    return picked;
  }
  function capSkippedIds(excl) {
    // higher-risk listings skipped purely because their rescuer already had 2 animals
    var picked = [], counts = {}, skipped = [];
    for (var i = 0; i < pool.length && picked.length < BASKET_SIZE; i++) {
      var a = pool[i];
      if (excl[a.id]) continue;
      if ((counts[a.rescuer] || 0) >= RESCUER_CAP) { skipped.push(a); continue; }
      picked.push(a); counts[a.rescuer] = (counts[a.rescuer] || 0) + 1;
    }
    // also count skipped listings that rank above the lowest pick
    var floor = picked.length ? picked[picked.length - 1].p : 0;
    return skipped.filter(function (a) { return a.p >= floor; });
  }

  // ------------------------------------------------------------------ hero
  function renderHero() {
    var m = DATA.methodology.problem;
    var p2 = m.long_wait_rate;
    $('statRate').textContent = pct(p2, 2);
    $('ledeRate').textContent = pct(p2, 1);
    $('ledeCount').textContent = escMult(m.long_wait_count);
    var pol = {};
    DATA.methodology.backtest.policies.forEach(function (p) { pol[p.key] = p; });
    $('statLift').textContent = '\u00d7' + num(pol.model_top20_cap2.lift, 2);
    $('statAuc').textContent = num(DATA.model.metrics.auc, 3);
  }

  // ------------------------------------------------------------------ basket rendering
  function shareRm() { return state.budget / BASKET_SIZE; }
  function shareDays() { return shareRm() / CARE_RM_PER_DAY; }

  function placeholderHtml(a) {
    var acc = (DATA.photos[a.id] && DATA.photos[a.id].accent) || '#EFE4D6';
    return '<div class="ph" style="background:' + acc + '">' +
      '<svg viewBox="0 0 64 64" width="42" height="42" aria-hidden="true"><g fill="#8C6F5B"><ellipse cx="32" cy="41" rx="11" ry="8"/><ellipse cx="19" cy="30" rx="5" ry="6.5"/><ellipse cx="45" cy="30" rx="5" ry="6.5"/><ellipse cx="26" cy="21" rx="4.6" ry="6"/><ellipse cx="38" cy="21" rx="4.6" ry="6"/></g></svg>' +
      '<span>No photo in this listing</span></div>';
  }

  function cardHtml(a, idx, isNew) {
    var p = a.p;
    var band = riskBand(p);
    var drivers = topDrivers(a);
    var wd = waitDist(a);
    var nameHtml = a.name ? esc(a.name) : 'Unnamed';
    var nameAttr = esc(a.name || 'Unnamed');
    var acc = (DATA.photos[a.id] && DATA.photos[a.id].accent) || '#EFE4D6';
    var photo = a.photo
      ? '<img src="' + esc(a.photo) + '" alt="' + nameAttr + ' \u2014 ' + esc(a.species) + ', ' + esc(a.breed) + '" width="480" height="480">'
      : placeholderHtml(a);
    var factorRows = drivers.map(function (d) {
      return '<li title="Log-odds contribution to the 100-day+ risk score"><span class="f-label">' + esc(d.label) + '</span><span class="f-val">+' + d.contrib.toFixed(2) + '</span></li>';
    }).join('');
    var facts = [
      esc(a.species) + ' \u00b7 ' + esc(a.breed),
      esc(a.ageLabel),
      esc(a.gender),
      a.photos === 0 ? 'No photos' : (a.photos + (a.photos === 1 ? ' photo' : ' photos')),
      esc(a.rescuer) + ' \u00b7 ' + a.rescuerListings + (a.rescuerListings === 1 ? ' listing' : ' listings')
    ];
    var simDisabled = state.rollover ? '' : ' disabled title="Turn on auto-rollover to simulate a swap"';
    return '' +
      '<article class="pet-card' + (isNew ? ' is-new' : '') + '" data-pet="' + esc(a.id) + '" style="--accent:' + acc + '">' +
        '<div class="pet-photo">' + photo +
          '<span class="risk-pill ' + band.cls + '">' + band.label + ' \u00b7 ' + pct(p, 0) + '</span>' +
          '<span class="slot" title="Priority slot in your basket">#' + (idx + 1) + '</span>' +
          (isNew ? '<span class="new-flag">New in basket</span>' : '') +
        '</div>' +
        '<div class="pet-body">' +
          '<div class="pet-head">' +
            '<h3 class="pet-name' + (a.name ? '' : ' unnamed') + '" title="' + nameAttr + '">' + nameHtml + '</h3>' +
            '<p class="pet-sub" title="' + facts.join(' \u00b7 ') + '">' + facts[0] + ' \u00b7 ' + facts[1] + ' \u00b7 ' + facts[2] + '</p>' +
          '</div>' +
          '<ul class="pet-facts" aria-label="Listing facts">' +
            '<li>' + facts[3] + '</li><li>' + facts[4] + '</li>' + (a.videos > 0 ? '<li>' + a.videos + (a.videos === 1 ? ' video' : ' videos') + '</li>' : '') +
          '</ul>' +
          '<div class="why">' +
            '<p class="why-title">Why the model picked ' + nameAttr + '</p>' +
            '<ul class="factors">' + factorRows + '</ul>' +
          '</div>' +
          '<div class="risk-block">' +
            '<div class="risk-meter" role="img" aria-label="Predicted risk ' + pct(p, 0) + '"><div class="fill" style="width:' + Math.max(3, Math.round(p * 100)) + '%"></div></div>' +
            '<p class="risk-text"><b>' + pct(p, 0) + '</b> predicted chance of waiting 100+ days</p>' +
          '</div>' +
          '<div class="waitdist">' +
            '<p class="wait"><b>' + esc(wd.medianLabel) + '</b> most likely wait<span class="hint">middle 50%: ' + esc(wd.middle50) + ' \u00b7 90%: ' + esc(wd.outer90) + '</span></p>' +
            wdBarHtml(wd) +
          '</div>' +
          '<div class="share">' +
            '<div><span class="share-amount">RM ' + num(shareRm(), 0) + '</span><span class="share-unit">/ month</span></div>' +
            '<span class="share-days">\u2248 ' + num(shareDays(), 1) + ' care-days</span>' +
          '</div>' +
          '<button class="btn simulate" type="button" data-simulate="' + esc(a.id) + '"' + simDisabled + '>Simulate adoption</button>' +
        '</div>' +
      '</article>';
  }

  function renderBasket() {
    var basket = greedyBasket(excludedSet());
    var rescuers = uniq(basket.map(function (a) { return a.rescuer; }));
    $('basketEyebrow').textContent = 'Your basket \u00b7 ' + MONTH_LABEL;
    $('basketTitle').textContent = 'RM ' + state.budget + ' / month \u00b7 ' + basket.length + (basket.length === 1 ? ' animal' : ' animals') + ' \u00b7 ' + rescuers.length + (rescuers.length === 1 ? ' rescuer' : ' rescuers');
    $('basketSub').innerHTML = 'RM ' + num(shareRm(), 0) + ' per animal \u2248 ' + num(shareDays(), 1) + ' care-days each \u00b7 planning assumption RM ' + CARE_RM_PER_DAY.toFixed(2) + ' per animal-day';

    var note = $('rolloverNote');
    var skipped = capSkippedIds(excludedSet());
    if (state.rollover) {
      note.className = 'rollover-note';
      note.innerHTML = '<b>Auto-rollover is on.</b> When one of your animals is adopted, its share immediately moves to the next best-fit candidate \u2014 under the same \u22642-per-rescuer cap. Press \u201cSimulate adoption\u201d on any card to watch it happen.' +
        (skipped.length ? ' Fair-share cap: ' + skipped.length + ' higher-risk listing' + (skipped.length === 1 ? ' was' : 's were') + ' skipped because their rescuer already has 2 animals in your basket (' + skipped.map(function (a) { return esc(a.name || 'Unnamed'); }).join(', ') + ').' : '');
    } else {
      note.className = 'rollover-note off';
      note.innerHTML = '<b>Auto-rollover is off.</b> Adopted animals would leave an empty slot until next month\u2019s rebuild. Turn it on to let a share move to the next best-fit candidate automatically.';
    }

    var fresh = {};
    (state.fresh || []).forEach(function (id) { fresh[id] = true; });
    $('basketGrid').innerHTML = basket.map(function (a, i) { return cardHtml(a, i, !!fresh[a.id]); }).join('');
    state.fresh = [];

    renderCompare(basket);
    renderStatement(basket);
  }

  function renderCompare(basket) {
    var m = DATA.methodology;
    var base = m.problem.long_wait_rate;
    var modelAvg = avg(basket.map(function (a) { return a.p; }));
    var modelExp = sum(basket.map(function (a) { return a.p; }));
    var photoFirst = pool.slice().sort(function (x, y) { return (y.photos - x.photos) || (x.p - y.p) || (x.id < y.id ? -1 : 1); }).slice(0, BASKET_SIZE);
    var photoAvg = avg(photoFirst.map(function (a) { return a.p; }));
    var photoExp = sum(photoFirst.map(function (a) { return a.p; }));
    var maxV = Math.max(modelAvg, photoAvg, base, 0.05);
    var rows = [
      { cls: 'model', label: 'Your model basket', sub: basket.length + ' animals chosen by risk (cap 2 per rescuer)', v: modelAvg, exp: modelExp },
      { cls: 'photo', label: 'Photo-first top 5', sub: 'the most-photographed animals in the same pool', v: photoAvg, exp: photoExp },
      { cls: 'random', label: 'Random animal', sub: 'any of the 14,993 labelled listings (base rate)', v: base, exp: base * BASKET_SIZE }
    ];
    $('compareBars').innerHTML = rows.map(function (r) {
      return '<div class="cmp-row">' +
        '<div class="cmp-label">' + r.label + '<small>' + r.sub + '</small></div>' +
        '<div class="cmp-track"><div class="cmp-fill ' + r.cls + '" style="width:' + Math.max(2, (r.v / maxV) * 100).toFixed(1) + '%"></div></div>' +
        '<div class="cmp-val">' + pct(r.v, 1) + '<small>\u2248 ' + r.exp.toFixed(1) + ' of ' + BASKET_SIZE + ' expected to wait 100+ days</small></div>' +
      '</div>';
    }).join('');
    $('compareFoot').innerHTML = 'Bars 1\u20132 are scored live in your browser by the model on the ' + DATA.animals.length + '-animal demo pool. That pool is curated (it over-represents high-risk animals), so the live bars illustrate the rule \u2014 the evidence is the held-out backtest below. Each \u201cwhy\u201d chip on a card is that driver\u2019s log-odds contribution to the risk score.';

    var byKey = {};
    m.backtest.policies.forEach(function (p) { byKey[p.key] = p; });
    var ev = [
      { k: 'model_top20_cap2', cap: 'held-out actual long-wait rate \u2014 model top 20%, cap 2 (' + escMult(m.backtest.n_select) + ' animals)' },
      { k: 'random', cap: 'random selection \u2014 the base rate' },
      { k: 'photo_first_top20', cap: 'photo-first (most photos) \u2014 what popularity-based giving tends to pick' }
    ];
    $('evidenceStrip').innerHTML = '<div class="evidence" style="grid-column:1/-1;background:none;border:0;padding:0"><span style="font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)">Held-out evidence \u00b7 out-of-fold predictions on all 14,993 labelled animals, scored against what actually happened</span></div>' +
      ev.map(function (e) {
        var p = byKey[e.k];
        return '<div class="evidence"><b>' + pct(p.actual, 2) + ' \u00b7 \u00d7' + num(p.lift, 2) + '</b><span>' + e.cap + '</span></div>';
      }).join('');
  }

  // ------------------------------------------------------------------ statement
  function renderStatement(basket) {
    var rows = basket.map(function (a, i) {
      var wd = waitDist(a);
      return '<tr>' +
        '<td class="st-animal"><b>' + esc(a.name || 'Unnamed') + '</b><span>' + esc(a.species) + ' \u00b7 ' + esc(a.breed) + ' \u00b7 ' + esc(a.ageLabel) + ' \u00b7 #' + (i + 1) + '</span></td>' +
        '<td>' + esc(a.rescuer) + '<br><span style="font-size:11px;color:var(--muted)">' + a.rescuerListings + (a.rescuerListings === 1 ? ' listing' : ' listings') + '</span></td>' +
        '<td>' + pct(a.p, 0) + '</td>' +
        '<td>' + esc(wd.middle50) + '<br><span style="font-size:11px;color:var(--muted)">likely ' + esc(wd.medianLabel) + '</span></td>' +
        '<td class="num">RM ' + num(shareRm(), 0) + '</td>' +
        '<td><span class="status active">Active</span></td>' +
      '</tr>';
    });
    state.events.forEach(function (e) {
      var a = petById[e.outId];
      if (!a) return;
      var wd = waitDist(a);
      var label = e.inId ? ('Adopted \u2192 ' + esc(e.inName || 'Unnamed')) : 'Adopted';
      rows.push('<tr>' +
        '<td class="st-animal"><b>' + esc(a.name || 'Unnamed') + '</b><span>' + esc(a.species) + ' \u00b7 ' + esc(a.breed) + ' \u00b7 ' + esc(a.ageLabel) + '</span></td>' +
        '<td>' + esc(a.rescuer) + '<br><span style="font-size:11px;color:var(--muted)">' + a.rescuerListings + (a.rescuerListings === 1 ? ' listing' : ' listings') + '</span></td>' +
        '<td>' + pct(a.p, 0) + '</td>' +
        '<td>' + esc(wd.middle50) + '<br><span style="font-size:11px;color:var(--muted)">likely ' + esc(wd.medianLabel) + '</span></td>' +
        '<td class="num">\u2014</td>' +
        '<td><span class="status adopted">' + label + '</span></td>' +
      '</tr>');
    });

    var rescuers = uniq(basket.map(function (a) { return a.rescuer; }));
    var careDays = state.budget / CARE_RM_PER_DAY;
    var logHtml = state.events.length
      ? '<ul>' + state.events.map(function (e) {
          return '<li><strong>' + esc(e.outName || 'Unnamed') + '</strong> (' + esc(e.rescuer) + ') was adopted \u2192 share rolled over to <strong>' + (e.inId ? esc(e.inName || 'Unnamed') + ' (' + esc(e.inRescuer) + ')' : 'no remaining candidate') + '</strong>.</li>';
        }).join('') + '</ul>'
      : '<p class="none">No adoptions simulated yet. Toggle auto-rollover on and press \u201cSimulate adoption\u201d on a card to watch a share move.</p>';

    $('statementCard').innerHTML = '' +
      '<div class="st-top">' +
        '<div class="st-brand">' +
          '<svg viewBox="0 0 64 64" width="40" height="40" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#E2622F"/><g fill="#fff"><ellipse cx="32" cy="41" rx="11" ry="8"/><ellipse cx="19" cy="30" rx="5" ry="6.5"/><ellipse cx="45" cy="30" rx="5" ry="6.5"/><ellipse cx="26" cy="21" rx="4.6" ry="6"/><ellipse cx="38" cy="21" rx="4.6" ry="6"/></g></svg>' +
          '<div><b>Pawdex</b><span>Fair-share sponsorship \u00b7 PetFinder.my AI Fur Good demo</span></div>' +
        '</div>' +
        '<div class="st-title">Monthly Impact Statement<small>' + MONTH_LABEL + ' \u00b7 Supporter #' + esc(state.sponsor) + '</small></div>' +
        '<div class="stamp">Simulated<br>no real charge</div>' +
      '</div>' +
      '<div class="st-grid">' +
        '<div class="st-cell"><span>Monthly budget</span><b>RM ' + state.budget + '</b></div>' +
        '<div class="st-cell"><span>Animals in basket</span><b>' + basket.length + '</b></div>' +
        '<div class="st-cell"><span>Rescuers covered</span><b>' + rescuers.length + '</b></div>' +
        '<div class="st-cell"><span>Care-days funded</span><b>' + num(careDays, 1) + '</b></div>' +
        '<div class="st-cell"><span>Rollovers this month</span><b>' + state.events.length + '</b></div>' +
        '<div class="st-cell"><span>Care cost assumed</span><b>RM ' + CARE_RM_PER_DAY.toFixed(2) + '/day</b></div>' +
      '</div>' +
      '<table class="st-table">' +
        '<thead><tr><th>Animal</th><th>Rescuer</th><th>Long-wait risk</th><th>Wait (50% range)</th><th class="num">Share</th><th>Status</th></tr></thead>' +
        '<tbody>' + rows.join('') + '</tbody>' +
      '</table>' +
      '<div class="st-log"><h4>Rollover log</h4>' + logHtml + '</div>' +
      '<div class="st-foot">' +
        '<p>Risk = calibrated probability of waiting 100+ days (logistic model, group-CV AUC ' + num(DATA.model.metrics.auc, 3) + ', ECE ' + num(DATA.model.metrics.ece, 3) + '). \u201cWait\u201d = interval-censored distribution from an anchored discrete-time hazard model (same folds: 5-class log-loss ' + num(DATA.model.survival.metrics_oof.mc_logloss, 3) + ' vs ' + num(DATA.methodology.survival.comparison.filter(function (r) { return r.key === 'class_prior'; })[0].mc_logloss, 3) + ' class prior; 50% band-interval covers ' + pct(DATA.model.survival.metrics_oof.coverage.central50_coverage, 1) + ' of out-of-fold outcomes). 100+ days is a right-censored lower bound. Per-animal share \u2248 ' + num(shareDays(), 1) + ' care-days at the RM ' + CARE_RM_PER_DAY.toFixed(2) + '/day planning assumption. Payments and payouts are simulated \u2014 nothing was charged. Demo profiles &amp; photos: PetFinder.my Adoption Prediction starter data via Kaggle; not affiliated with PetFinder.my.</p>' +
      '</div>';
  }

  // ------------------------------------------------------------------ actions
  function renderAll() {
    var show = state.built;
    $('basketSection').hidden = !show;
    $('statementSection').hidden = !show;
    $('navBasket').className = show ? '' : 'nav-hidden';
    $('navStatement').className = show ? '' : 'nav-hidden';
    if (show) renderBasket();
  }

  function setBudget(v) {
    v = Math.min(500, Math.max(20, Math.round(v / 10) * 10));
    state.budget = v;
    $('budgetValue').textContent = String(v);
    var slider = $('budgetSlider');
    slider.value = String(v);
    var fillPct = ((v - 20) / (500 - 20)) * 100;
    slider.style.setProperty('--fill', fillPct.toFixed(1) + '%');
    Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (c) {
      var on = Number(c.getAttribute('data-amount')) === v;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    saveState();
  }

  function onBudgetChange(v) {
    setBudget(v);
    if (state.built) renderBasket();
  }

  function buildBasket() {
    state.built = true;
    saveState();
    renderAll();
    var el = $('basketSection');
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function simulateAdoption(petId) {
    if (!state.rollover) { toast('Auto-rollover is off \u2014 turn it on to swap in the next candidate.'); return; }
    var excl = excludedSet();
    var before = greedyBasket(excl).map(function (a) { return a.id; });
    if (before.indexOf(petId) < 0) return;
    state.graduated.push(petId);
    var after = greedyBasket(excludedSet());
    var afterIds = after.map(function (a) { return a.id; });
    var newcomers = afterIds.filter(function (id) { return before.indexOf(id) < 0; });
    var outA = petById[petId];
    var inA = newcomers.length ? petById[newcomers[0]] : null;
    state.events.push({
      outId: petId, outName: outA.name || 'Unnamed', rescuer: outA.rescuer,
      inId: inA ? inA.id : null, inName: inA ? (inA.name || 'Unnamed') : null, inRescuer: inA ? inA.rescuer : null
    });
    state.fresh = newcomers;
    saveState();
    renderAll();
    toast(inA
      ? (outA.name || 'Unnamed') + ' was adopted \u2014 share rolled over to ' + (inA.name || 'Unnamed') + ' (' + inA.rescuer + ').'
      : (outA.name || 'Unnamed') + ' was adopted \u2014 no candidates left in the demo pool.');
  }

  function resetDemo() {
    state.graduated = [];
    state.events = [];
    state.fresh = [];
    saveState();
    renderAll();
    toast('Demo reset \u2014 fresh basket built.');
  }

  // ------------------------------------------------------------------ drawer / methodology
  // The drawer is a modal dialog: while it is open the rest of the page is inert and Tab stays inside it;
  // while it is closed the drawer itself is inert so its buttons are never in the tab order.
  var drawerReturnFocus = null;

  function setBackgroundInert(on) {
    Array.prototype.forEach.call(document.querySelectorAll('.topbar, main, .site-footer'), function (el) {
      if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
  }
  function setDrawerExpanded(on) {
    ['openMethodology', 'openMethodologyFooter'].forEach(function (id) {
      var b = $(id);
      if (b) b.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
  }
  function drawerFocusables() {
    var sel = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    return Array.prototype.filter.call($('drawer').querySelectorAll(sel), function (el) {
      return !el.disabled && el.getClientRects().length > 0;
    });
  }
  function openDrawer(trigger) {
    var opener = (trigger && trigger.currentTarget) || (trigger && trigger.focus ? trigger : null) || document.activeElement;
    drawerReturnFocus = (opener && opener.focus && opener !== document.body) ? opener : null;
    renderMethodology();
    $('drawerBody').scrollTop = 0;
    $('drawerOverlay').hidden = false;
    var d = $('drawer');
    d.inert = false;
    d.removeAttribute('inert');
    d.setAttribute('aria-hidden', 'false');
    setBackgroundInert(true);
    setDrawerExpanded(true);
    document.body.classList.add('no-scroll');
    requestAnimationFrame(function () {
      $('drawerOverlay').classList.add('open');
      d.classList.add('open');
      $('closeDrawer').focus();
    });
  }
  function closeDrawer() {
    var d = $('drawer');
    if (d.getAttribute('aria-hidden') !== 'false') return;
    $('drawerOverlay').classList.remove('open');
    d.classList.remove('open');
    d.setAttribute('aria-hidden', 'true');
    d.inert = true;
    setBackgroundInert(false);
    setDrawerExpanded(false);
    document.body.classList.remove('no-scroll');
    setTimeout(function () { $('drawerOverlay').hidden = true; }, 260);
    var back = drawerReturnFocus;
    drawerReturnFocus = null;
    if (back && document.contains(back) && back.focus) back.focus();
  }

  function mtable(headers, rows) {
    return '<table class="mtable"><thead><tr>' + headers.map(function (h) {
      return '<th' + (h.num ? ' class="num"' : '') + '>' + h.t + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.map(function (r) {
      var cls = r.cls ? ' class="' + r.cls + '"' : '';
      return '<tr' + cls + '>' + r.cells.map(function (c) {
        if (typeof c === 'object' && c) return '<td' + (c.num ? ' class="num"' : '') + '>' + c.t + '</td>';
        return '<td>' + c + '</td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody></table>';
  }
  function mbar(label, value, max, pctText, cls) {
    return '<div class="mbar-row"><span>' + label + '</span><span class="mbar"><i class="' + (cls || '') + '" style="width:' + Math.max(2, (value / max) * 100).toFixed(1) + '%"></i></span><span class="mbar-val">' + pctText + '</span></div>';
  }

  function renderMethodology() {
    var m = DATA.methodology;
    var pr = m.problem;
    var dec = m.rescuer_decision;
    var withR = dec.comparison.profile_plus_rescuer;
    var withoutR = dec.comparison.profile_only;
    var modelMeta = DATA.model;
    var parity = modelMeta.parity || {};

    var sections = [];

    // 1 ---------------------------------------------------------- overview
    sections.push({ id: 'm-overview', nav: 'Overview', html:
      '<h3>What this demo does</h3>' +
      '<p>Pawdex is a <strong>fair-share sponsorship basket</strong>. The supporter chooses only a monthly amount. A logistic-regression score plus four small interval-hazard heads, evaluated in the browser from an <strong>' + kB(DATA.modelBytes) + ' JSON file</strong>, give every candidate animal its calibrated probability of waiting 100+ days <em>and</em> a five-band wait-time distribution (same day / 1–7 / 8–30 / 31–90 / 100+ days). The basket rule then takes the highest-risk animals, <strong>at most 2 per rescuer</strong>, until 5 slots are filled. When an animal is adopted, its share rolls over to the next best-fit candidate.</p>' +
      '<div class="callout teal"><strong>What is simulated:</strong> payments, sponsor matching and payouts. No supporter is charged and no money moves \u2014 the statement is labelled <em>Simulated</em>. Profiles and photos are a small subset of the PetFinder.my Adoption Prediction starter data shown for demonstration only.</div>' +
      '<div class="mgrid">' +
        '<div class="mstat"><b>' + escMult(pr.n_rows) + '</b><span>labelled listings analysed</span></div>' +
        '<div class="mstat"><b>' + escMult(pr.n_rescuers) + '</b><span>distinct rescuers (group-CV unit)</span></div>' +
        '<div class="mstat"><b>' + pct(pr.long_wait_rate, 2) + '</b><span>wait 100+ days (' + escMult(pr.long_wait_count) + ' animals)</span></div>' +
        '<div class="mstat"><b>144</b><span>transformed features \u00b7 ' + kB(DATA.modelBytes) + ' model.json</span></div>' +
      '</div>' +
      '<p class="m-foot">Model: ' + esc(modelMeta.name) + ' \u00b7 v' + esc(modelMeta.version) + ' \u00b7 trained ' + esc(modelMeta.created_on) + ' on ' + escMult(modelMeta.training.n_rows) + ' rows \u00b7 ' + escMult(modelMeta.training.n_rescuers) + ' rescuers.</p>'
    });

    // 2 ---------------------------------------------------------- data
    var classBars = pr.class_distribution.map(function (c) {
      return mbar(c.label + ' <small>(' + escMult(c.n) + ')</small>', c.pct, 32, c.pct.toFixed(2) + '%', c.speed === 4 ? '' : 'grey');
    }).join('');
    sections.push({ id: 'm-data', nav: 'The data', html:
      '<h3>The data: 100-day waits are the biggest group</h3>' +
      '<p>Target: <code>AdoptionSpeed == 4</code> \u2014 not adopted within 100 days. It is the largest single band (27.99%), so this is not a rare-event problem.</p>' +
      classBars +
      '<p style="margin-top:10px">A few raw associations that shaped the product (all from the 14,993 labelled animals):</p>' +
      '<ul>' +
        '<li><strong>Photos matter:</strong> no photos \u2192 ' + pct(pr.zero_photo_rate, 1) + ' long-wait vs 6\u201310 photos \u2192 ' + pct(pr.six_plus_photo_rate, 1) + '. Photo-first giving therefore picks animals that need help <em>least</em> (' + pct(0.1964, 2) + ' actual long-wait rate in the backtest).</li>' +
        '<li><strong>Solo rescuers carry the burden:</strong> rescuers with 1 listing \u2192 ' + pct(pr.rescuer_1_listing_rate, 1) + ' long-wait vs 101+ listings \u2192 ' + pct(pr.rescuer_101plus_rate, 1) + '. 67.6% of rescuers have only one listing.</li>' +
        '<li><strong>Species:</strong> dogs ' + pct(pr.dogs_long_rate, 1) + ' vs cats ' + pct(pr.cats_long_rate, 1) + '.</li>' +
      '</ul>' +
      '<p class="m-foot">The demo pool on this page is ' + DATA.animals.length + ' real animals chosen to cover high, mid and low risk, both species, clustered and solo rescuers, missing photos and unknown ages \u2014 all metrics on this page come from the full 14,993.</p>'
    });

    // 3 ---------------------------------------------------------- validation
    var lk = m.leakage;
    sections.push({ id: 'm-cv', nav: 'Validation', html:
      '<h3>Validation that does not flatter itself</h3>' +
      '<p>Animals from the same rescuer look alike (same area, same photos, same care). A plain random K-fold lets the model memorise rescuers: <strong>' + pct(lk.random_kfold_valid_rows_sharing_rescuer, 1) + '</strong> of validation rows shared a rescuer with the training fold. We therefore use <strong>StratifiedGroupKFold(5, seed 42) grouped by RescuerID</strong> everywhere \u2014 every number below is from a rescuer the model never saw in training.</p>' +
      mtable([{ t: 'Model' }, { t: 'Random K-fold AUC', num: 1 }, { t: 'Group K-fold AUC', num: 1 }, { t: 'Inflation', num: 1 }], [
        { cells: ['Logistic regression (full)', lk.logit_full_random_auc.toFixed(4), lk.logit_full_group_auc.toFixed(4), '+' + lk.logit_full_inflation.toFixed(4)] },
        { cells: ['LightGBM', lk.lgbm_random_auc.toFixed(4), lk.lgbm_group_auc.toFixed(4), '+' + lk.lgbm_inflation.toFixed(4)] }
      ]) +
      '<div class="callout">A random split would have reported LightGBM at ' + lk.lgbm_random_auc.toFixed(3) + '. Its honest grouped score is ' + lk.lgbm_group_auc.toFixed(3) + '. We report the grouped number everywhere \u2014 in the app, the notebook and the writeup.</div>'
    });

    // 4 ---------------------------------------------------------- model choice
    var ladderMap = {};
    m.model_ladder.forEach(function (r) { ladderMap[r.model] = r; });
    function ladderRow(label, r, cls) {
      return { cls: cls || '', cells: [label, r.auc.toFixed(4), r.pr_auc.toFixed(4), r.brier.toFixed(4), r.ece.toFixed(4), r.logloss.toFixed(4)] };
    }
    var shipped = { auc: DATA.model.metrics.auc, pr_auc: DATA.model.metrics.pr_auc, brier: DATA.model.metrics.brier, ece: DATA.model.metrics.ece, logloss: DATA.model.metrics.logloss };
    var ladderRows = [
      ladderRow('Majority class', ladderMap.majority, 'dim'),
      ladderRow('Logistic \u2014 core 5 features', ladderMap.logit_core5),
      ladderRow('Logistic \u2014 full profile (Phase 2)', ladderMap.logit_full),
      ladderRow('Logistic full + rescuer count <span class="tag">shipped</span>', shipped, 'hl'),
      ladderRow('HistGradientBoosting', ladderMap.hgb, 'dim'),
      ladderRow('LightGBM (tuned)', ladderMap.lgbm)
    ];
    var boot = m.bootstrap;
    var b1 = boot.lgbm_iso_vs_logit_full_iso || boot.lgbm_vs_logit_full;
    var diffR = dec.auc_diff_plus_minus_profile;
    var segW = withoutR.calibration_by_rescuer_size, segR = withR.calibration_by_rescuer_size;
    var segRows = ['1 listing', '2-5', '6-20', '21+'].map(function (k) {
      return { cells: [k === '1 listing' ? 'Rescuer lists 1 animal' : 'Rescuer lists ' + k, escMult(segW[k].n), pct(segW[k].actual, 1), pct(segW[k].pred, 1), pct(segR[k].pred, 1)] };
    });
    sections.push({ id: 'm-model', nav: 'Model choice', html:
      '<h3>Model choice: a simple model that ties the complex one</h3>' +
      '<p>All rows are out-of-fold on the same rescuer-grouped 5 folds. Our rule from day 1: a complex model is adopted only if it <em>significantly</em> beats the simple one. It did not.</p>' +
      mtable([{ t: 'Model' }, { t: 'ROC-AUC', num: 1 }, { t: 'PR-AUC', num: 1 }, { t: 'Brier', num: 1 }, { t: 'ECE \u2193', num: 1 }, { t: 'LogLoss', num: 1 }], ladderRows) +
      '<p>LightGBM vs logistic (grouped bootstrap, 1,000 resamples by rescuer): \u0394AUC <strong>' + (b1.diff_mean >= 0 ? '+' : '') + b1.diff_mean.toFixed(4) + '</strong>, 95% CI [' + b1.ci95[0].toFixed(4) + ', ' + b1.ci95[1].toFixed(4) + '], P(\u0394 \u2264 0) = ' + b1.p_diff_le_0.toFixed(2) + '. The confidence interval includes zero, so the tree model earns no complexity premium. The logistic model is 144 coefficients, exact, auditable \u2014 and the whole pipeline fits in a ' + kB(DATA.modelBytes) + ' JSON file that runs in this tab at zero cost.</p>' +
      '<h4>One added feature: log(rescuer listing count)</h4>' +
      '<p>Phase 2 found the profile-only model under-predicted animals from solo rescuers (actual ' + pct(segW['1 listing'].actual, 1) + ' vs predicted ' + pct(segW['1 listing'].pred, 1) + '). Adding <code>log1p(rescuer listings)</code> \u2014 a public attribute of the listing, not identity and not the outcome \u2014 fixes that:</p>' +
      '<div class="mgrid">' +
        '<div class="mstat"><b>' + withoutR.metrics.auc.toFixed(4) + ' \u2192 ' + withR.metrics.auc.toFixed(4) + '</b><span>ROC-AUC (grouped CV)</span></div>' +
        '<div class="mstat"><b>' + withoutR.metrics.brier.toFixed(4) + ' \u2192 ' + withR.metrics.brier.toFixed(4) + '</b><span>Brier (lower is better)</span></div>' +
        '<div class="mstat"><b>\u00d7' + num(withoutR.backtest.top20_cap2.lift_vs_base, 3) + ' \u2192 \u00d7' + num(withR.backtest.top20_cap2.lift_vs_base, 3) + '</b><span>backtest lift, top 20% cap 2</span></div>' +
        '<div class="mstat"><b>' + diffR.ci95[0].toFixed(4) + ' \u2026 +' + diffR.ci95[1].toFixed(4) + '</b><span>95% CI of the AUC gain (bootstrap)</span></div>' +
      '</div>' +
      mtable([{ t: 'Rescuer size' }, { t: 'n', num: 1 }, { t: 'Actual', num: 1 }, { t: 'Predicted \u2014 without', num: 1 }, { t: 'Predicted \u2014 with (shipped)', num: 1 }], segRows) +
      '<p>Every rescuer-size segment is now within 3.6pp of reality (it was \u221210.5pp / +7.2pp). Overall ECE moved from ' + withoutR.metrics.ece.toFixed(4) + ' to ' + withR.metrics.ece.toFixed(4) + ' \u2014 still far under our 0.05 gate. <strong>Decision: ship with the rescuer feature</strong>, because it is better calibrated where it matters and more honest about who carries the waiting.</p>' +
      '<div class="callout teal"><strong>Python \u2194 JavaScript parity:</strong> the exported JSON is re-evaluated by <code>model.js</code> and compared with scikit-learn on ' + (parity.n_cases || 256) + ' cases (' + (parity.n_real || 243) + ' real animals incl. missing values + ' + (parity.n_edge || 13) + ' synthetic edge cases). Max absolute probability difference: <strong>' + (parity.max_abs_diff != null ? Number(parity.max_abs_diff).toExponential(2) : '\u2014') + '</strong> for the 100+ score and <strong>' + (parity.survival_max_abs_diff != null ? Number(parity.survival_max_abs_diff).toExponential(2) : '\u2014') + '</strong> for the five-band distribution (tolerance 1\u00d710\u207b\u2076). <code>app/tests/parity_report.json</code></div>'
    });

    // 5 ---------------------------------------------------------- fairness & backtest
    var bt = m.backtest;
    var polRows = bt.policies.map(function (p) {
      var isShip = p.key === 'model_top20_cap2';
      return {
        cls: isShip ? 'hl' : (p.key === 'random' || p.key === 'photo_first_top20' ? 'dim' : ''),
        cells: [p.label, pct(p.actual, 2) + ' \u00b7 \u00d7' + p.lift.toFixed(2), p.rescuers ? escMult(p.rescuers) : '\u2014', p.top_share != null ? pct(p.top_share, 2) : '\u2014', p.gini != null ? p.gini.toFixed(3) : '\u2014']
      };
    });
    var liftBars = bt.lift_curve.slice(0, 6).map(function (z) {
      return mbar('Top ' + Math.round(z.top_share * 100) + '% <small>(' + escMult(z.k) + ')</small>', z.actual_long_stay_rate, 0.7, pct(z.actual_long_stay_rate, 1) + ' \u00b7 \u00d7' + z.lift.toFixed(2), z.top_share === 0.2 ? '' : 'teal');
    }).join('');
    sections.push({ id: 'm-backtest', nav: 'Fairness & backtest', html:
      '<h3>The fair-share rule, tested on held-out animals</h3>' +
      '<p>Each animal\u2019s out-of-fold prediction was used to run the allocation policy on all 14,993 animals, then scored against what actually happened. <strong>Cap 2 is the shipped rule</strong>: it keeps \u00d71.96 lift while spreading the top 20% over ' + escMult(bt.policies.filter(function (p) { return p.key === 'model_top20_cap2'; })[0].rescuers) + ' rescuers (Gini 0.141) instead of letting one shelter take 3.1% of the basket pool (Gini 0.359).</p>' +
      mtable([{ t: 'Policy (top 20% = ' + escMult(bt.n_select) + ' animals)' }, { t: 'Actual long-wait \u00b7 lift', num: 0 }, { t: 'Rescuers', num: 1 }, { t: 'Top rescuer share', num: 1 }, { t: 'Gini', num: 1 }], polRows) +
      '<h4>Model lift curve (no cap)</h4>' + liftBars +
      '<div class="callout">What this is: a check that the model <em>selects</em> animals who really do wait longest. What it is not: evidence that sponsorship shortens a wait \u2014 that would need a field study. We never claim the latter.</div>'
    });

    // 6 ---------------------------------------------------------- name gate
    var g4 = m.g4_name_gate;
    var gm = g4.models;
    var bucketRows = (g4.bucket || []).map(function (b) {
      return { cells: ['Rescuer listings ' + esc(b.rescuer_n), escMult(Number(b.n)), pct(Number(b.has_name_share), 1), pct(Number(b.long_stay), 1)] };
    });
    sections.push({ id: 'm-name', nav: 'Why not “gift a name”', html:
      '<h3>Why we did not build \u201cgift a name\u201d</h3>' +
      '<p>An appealing idea was to let donors buy a name for unnamed animals. We tested it before building anything. Raw numbers look promising: unnamed ' + pct(g4.raw_rates.unnamed.rate, 1) + ' (n=' + escMult(g4.raw_rates.unnamed.n) + ') vs named ' + pct(g4.raw_rates.named.rate, 1) + '.</p>' +
      '<p>But <em>who names a listing</em> is the confounder: large rescuers name almost everything and their animals wait far less.</p>' +
      mtable([{ t: 'Who names the listing?' }, { t: 'Animals', num: 1 }, { t: '% given a name', num: 1 }, { t: 'Long-wait rate', num: 1 }], bucketRows) +
      '<p>Adjusting for rescuer listing volume makes the effect disappear:</p>' +
      mtable([{ t: 'Adjustment' }, { t: 'Odds ratio (named vs unnamed)', num: 1 }, { t: '95% CI', num: 1 }, { t: 'p', num: 1 }], [
        { cells: ['None', gm.unadjusted.odds_ratio.toFixed(2), gm.unadjusted.ci95[0] + '\u2013' + gm.unadjusted.ci95[1], gm.unadjusted.p_value.toFixed(4)] },
        { cells: ['Full profile, without rescuer volume', gm.full_without_rescuer.odds_ratio.toFixed(2), gm.full_without_rescuer.ci95[0] + '\u2013' + gm.full_without_rescuer.ci95[1], gm.full_without_rescuer.p_value.toFixed(4)] },
        { cls: 'hl', cells: ['+ rescuer listing volume', gm.full_with_rescuer_volume.odds_ratio.toFixed(2), gm.full_with_rescuer_volume.ci95[0] + '\u2013' + gm.full_with_rescuer_volume.ci95[1], gm.full_with_rescuer_volume.p_value.toFixed(2)] },
        { cls: 'hl', cells: ['Within the same rescuer (fixed effects, n=' + escMult(gm.within_rescuer_fixed_effects.n) + ')', gm.within_rescuer_fixed_effects.odds_ratio.toFixed(2), gm.within_rescuer_fixed_effects.ci95[0] + '\u2013' + gm.within_rescuer_fixed_effects.ci95[1], gm.within_rescuer_fixed_effects.p_value.toFixed(2)] }
      ]) +
      '<div class="callout">Verdict: <strong>gift-a-name was rejected</strong> \u2014 with the same rescuer, named and unnamed animals wait the same (p=' + gm.within_rescuer_fixed_effects.p_value.toFixed(2) + '). Building a product on it would have sold donors a story the data does not support.</div>'
    });

    // 7 ---------------------------------------------------------- calibration & errors
    var relBars = m.reliability.map(function (b) {
      return { cells: [b.pred_bin.replace('-', '\u2013'), escMult(b.n), pct(b.pred, 1), pct(b.actual, 1), (b.actual - b.pred >= 0 ? '+' : '') + ((b.actual - b.pred) * 100).toFixed(1) + 'pp'] };
    });
    var errRows = m.error_segments.map(function (e) {
      return { cells: [e.segment, escMult(e.n), pct(e.actual, 1), pct(e.pred, 1), (e.gap_pp >= 0 ? '+' : '') + e.gap_pp.toFixed(1) + 'pp'] };
    });
    sections.push({ id: 'm-calibration', nav: 'Calibration & errors', html:
      '<h3>Calibration and honest error analysis</h3>' +
      '<p>Reliability of the shipped model on out-of-fold predictions (10 equal-width bins):</p>' +
      mtable([{ t: 'Predicted risk bin' }, { t: 'n', num: 1 }, { t: 'Mean predicted', num: 1 }, { t: 'Actual long-wait', num: 1 }, { t: 'Gap', num: 1 }], relBars) +
      '<h4>Where the model is wrong (by segment)</h4>' +
      mtable([{ t: 'Segment' }, { t: 'n', num: 1 }, { t: 'Actual', num: 1 }, { t: 'Predicted', num: 1 }, { t: 'Pred \u2212 actual', num: 1 }], errRows) +
      '<p class="m-foot">Highest-risk deciles are mildly under-confident on average but the very top bin (0.8+) was over-confident in the Phase 2 profile-only model (0.897 predicted vs 0.761 actual, n=180). Treat the score as a calibrated ranking signal, not a guarantee. What the model cannot see: a rescuer\u2019s capacity, season, location demand, real enquiry counts, and anything after day 100.</p>'
    });

    // 8 ---------------------------------------------------------- wait distribution (interval-censored survival)
    var sv = m.survival;
    function fnum(v, d) { return (v == null) ? '\u2014' : Number(v).toFixed(d); }
    var compRows = sv.comparison.map(function (r) {
      var cls = r.key === 'anchored_discrete_time_hazard' ? 'hl' : ((r.key === 'class_prior' || r.key === 'weibull_aft') ? 'dim' : '');
      return { cls: cls, cells: [r.label + (r.note ? '<br><span style="font-size:11px;color:var(--muted)">' + esc(r.note) + '</span>' : ''),
        fnum(r.p100_auc, 4), fnum(r.p100_brier, 4), fnum(r.mc_logloss, 4), fnum(r.rps, 4), fnum(r.qwk, 3), fnum(r.cov50, 3)] };
    });
    var intCalRows = sv.interval_calibration.map(function (c) {
      return { cls: c.k === 4 ? 'hl' : '', cells: [esc(sv.intervals[c.k].label) + ' <span class="tag">' + esc(sv.intervals[c.k].short) + '</span>', pct(c.pred, 2), pct(c.actual, 2), (c.gap_pp >= 0 ? '+' : '') + c.gap_pp.toFixed(2) + 'pp'] };
    });
    var thrNames = { 1: 'P(wait \u2265 1 day) \u2014 not same-day', 2: 'P(wait \u2265 8 days)', 3: 'P(wait \u2265 31 days)', 4: 'P(wait 100+ days) \u2014 primary score' };
    var thrRows = sv.threshold_calibration.map(function (c) {
      return { cls: c.k === 4 ? 'hl' : '', cells: [thrNames[c.k] || ('P(Y \u2265 ' + c.k + ')'), pct(c.pred, 2), pct(c.obs, 2), (c.gap_pp >= 0 ? '+' : '') + c.gap_pp.toFixed(2) + 'pp', Number(c.ece).toFixed(4), c.auc != null ? Number(c.auc).toFixed(4) : '\u2014'] };
    });
    var medRows = sv.median_band_by_band.map(function (b) {
      return { cells: [esc(sv.intervals[b.median_band].label), escMult(b.n), pct(b.hit_rate, 1), pct(b.p100_mean, 1)] };
    });
    var cov = sv.coverage;
    var bootDt = sv.bootstrap_auc_vs_binary.discrete_time_hazard_vs_binary_auc;
    var bootPo = sv.bootstrap_auc_vs_binary.proportional_odds_vs_binary_auc;
    var bootWb = sv.bootstrap_auc_vs_binary.weibull_aft_vs_binary_auc;
    sections.push({ id: 'm-wait', nav: 'Wait distribution', html:
      '<h3>From one risk score to a wait-time distribution</h3>' +
      '<p><code>AdoptionSpeed</code> is interval-censored: <strong>same day</strong>, <strong>1\u20137</strong>, <strong>8\u201330</strong>, <strong>31\u201390</strong> days, and <strong>100+</strong> days (right-censored \u2014 we only know the wait exceeded 100 days). The card\u2019s risk percentage stays the logistic <em>p(100+)</em> from Phase&nbsp;3. We tested four interval-censored survival models on the same rescuer-grouped folds to see whether any of them beat it on the 100+ head \u2014 none did (table below). So the primary score is unchanged and the survival model is used for what it does better: splitting the waiting time into the five bands.</p>' +
      '<p><strong>How the breakdown is built (anchored discrete-time hazard).</strong> Four logistic <em>hazard</em> heads share the same 144-dim design: h<sub>0</sub> = P(adopted same day), h<sub>1</sub> = P(1\u20137 days | not same-day), h<sub>2</sub> = P(8\u201330 days | \u2265 1 day), h<sub>3</sub> = P(31\u201390 days | \u2265 8 days). Their conditional split q<sub>j</sub> = h<sub>j</sub>\u00b7\u220f<sub>i&lt;j</sub>(1\u2212h<sub>i</sub>) is rescaled to the remaining 1 \u2212 p(100+) mass, and the 100+ band is set to the primary p(100+) exactly. The displayed risk and the 100+ segment therefore never disagree, and the five segments always sum to 1.</p>' +
      mtable([{ t: 'Model (same folds, out-of-fold)' }, { t: 'P(100+) AUC', num: 1 }, { t: 'P(100+) Brier', num: 1 }, { t: '5-class log-loss \u2193', num: 1 }, { t: 'RPS \u2193', num: 1 }, { t: 'QWK', num: 1 }, { t: '50% band coverage', num: 1 }], compRows) +
      '<p>Bootstrap of the 100+ AUC gap vs the primary head (1,000 resamples by rescuer): pure discrete-time hazard product <strong>' + bootDt.mean.toFixed(4) + '</strong> [' + bootDt.ci95[0].toFixed(4) + ', ' + bootDt.ci95[1].toFixed(4) + '], proportional odds <strong>' + bootPo.mean.toFixed(4) + '</strong> [' + bootPo.ci95[0].toFixed(4) + ', ' + bootPo.ci95[1].toFixed(4) + '], Weibull AFT <strong>' + bootWb.mean.toFixed(4) + '</strong> [' + bootWb.ci95[0].toFixed(4) + ', ' + bootWb.ci95[1].toFixed(4) + ']. A cumulative-threshold model is identical to the primary head by construction (its 4th threshold <em>is</em> the shipped model). The Weibull AFT cannot represent the day-0 heap and the 100-day mass \u2014 5-class log-loss ' + fnum(sv.comparison.filter(function (r) { return r.key === 'weibull_aft'; })[0].mc_logloss, 3) + ', worse than guessing the class prior.</p>' +
      '<h4>Interval calibration (out-of-fold, 14,993 animals)</h4>' +
      mtable([{ t: 'Wait band' }, { t: 'Mean predicted', num: 1 }, { t: 'Observed share', num: 1 }, { t: 'Gap', num: 1 }], intCalRows) +
      '<p>Mean predictions sit within ' + Math.max.apply(null, sv.interval_calibration.map(function (c) { return Math.abs(c.gap_pp); })).toFixed(2) + 'pp of the observed share for every band.</p>' +
      '<h4>Cumulative survival thresholds</h4>' +
      mtable([{ t: 'Threshold' }, { t: 'Predicted mean', num: 1 }, { t: 'Observed', num: 1 }, { t: 'Gap', num: 1 }, { t: 'ECE', num: 1 }, { t: 'AUC', num: 1 }], thrRows) +
      '<div class="mgrid">' +
        '<div class="mstat"><b>' + pct(cov.median_band_hit, 1) + '</b><span>median band is the observed outcome (mean mass in that band ' + pct(cov.median_band_pred_mass_mean, 1) + ')</span></div>' +
        '<div class="mstat"><b>' + pct(cov.central50_coverage, 1) + '</b><span>of outcomes fall inside the middle-50% band interval (width ' + Number(cov.mean_interval_width_bands_50).toFixed(1) + ' bands)</span></div>' +
        '<div class="mstat"><b>' + pct(cov.central90_coverage, 1) + '</b><span>inside the 90% band interval (width ' + Number(cov.mean_interval_width_bands_90).toFixed(1) + ' bands)</span></div>' +
        '<div class="mstat"><b>' + fnum(DATA.model.survival.metrics_oof.mc_logloss, 3) + '</b><span>5-class log-loss (class prior ' + fnum(sv.comparison.filter(function (r) { return r.key === 'class_prior'; })[0].mc_logloss, 3) + ')</span></div>' +
      '</div>' +
      '<p>By construction the middle-50% interval is the smallest union of consecutive bands covering at least 50% of the predicted mass; because the bands are wide, the realised coverage is above the nominal 50% / 90%.</p>' +
      mtable([{ t: 'Predicted median band' }, { t: 'Animals', num: 1 }, { t: 'Outcome in that band', num: 1 }, { t: 'Mean p(100+)', num: 1 }], medRows) +
      '<div class="callout">Read the <strong>middle-50% interval</strong>, not the median band alone: the 100+ head (AUC 0.7695) is much sharper than the 0\u201390 day split (threshold AUCs ' + fnum(sv.threshold_calibration[0].auc, 2) + '\u2013' + fnum(sv.threshold_calibration[2].auc, 2) + '). The breakdown describes the shape of the wait conditional on adoption within 90 days; it is not a day-accurate forecast, and \u201c100+\u201d is always a lower bound. The median-band hit rate (' + pct(cov.median_band_hit, 1) + ') is the honest measure of how uncertain the middle of the distribution is.</div>'
    });

    // 9 ---------------------------------------------------------- cost
    var c = m.cost;
    var loaded = (typeof performance !== 'undefined' && performance.getEntriesByType) ? performance.getEntriesByType('resource') : [];
    var resBytes = 0;
    loaded.forEach(function (r) { resBytes += (r.encodedBodySize || r.transferSize || 0); });
    var navEntry = (typeof performance !== 'undefined' && performance.getEntriesByType) ? performance.getEntriesByType('navigation')[0] : null;
    var docBytes = navEntry ? (navEntry.encodedBodySize || navEntry.transferSize || 0) : 0;
    var photoBytes = 0;
    Object.keys(DATA.photos).forEach(function (k) { photoBytes += DATA.photos[k].bytes || 0; });
    var scenRows = c.funding_scenarios_per_1000_mau.map(function (s) {
      return { cells: [pct(s.conversion, 0) + ' of 1,000 active users', 'RM ' + s.avg_monthly_rm, 'RM ' + escMult(s.monthly_rm), '$0', '0%'] };
    });
    sections.push({ id: 'm-cost', nav: 'Cost', html:
      '<h3>Operating cost: $0 per month</h3>' +
      mtable([{ t: 'Line item' }, { t: 'Monthly cost' }, { t: 'How' }], [
        { cells: ['Hosting', '$0', 'Static files on a free tier (GitHub Pages / Cloudflare Pages). No server, no database.'] },
        { cells: ['Model inference', '$0', 'Logistic model = ' + kB(DATA.modelBytes) + ' JSON evaluated in the visitor\u2019s browser. Zero server calls.'] },
        { cls: 'hl', cells: ['Total per 1,000 active users', '$0.00', 'Everything is client-side; photos are the only heavy asset.'] }
      ]) +
      '<div class="mgrid">' +
        '<div class="mstat"><b>' + kB(DATA.modelBytes) + '</b><span>model.json (all 144 coefficients + preprocessing)</span></div>' +
        '<div class="mstat"><b>' + kB(photoBytes) + '</b><span>' + Object.keys(DATA.photos).length + ' optimised WebP photos (480px, q70)</span></div>' +
        '<div class="mstat"><b>' + kB(resBytes + docBytes) + '</b><span>measured in this browser tab just now</span></div>' +
        '<div class="mstat"><b>' + DATA.animals.length + '</b><span>demo animals (profiles + scores)</span></div>' +
      '</div>' +
      '<h4>Expected monthly funding per 1,000 active users (illustrative scenarios)</h4>' +
      mtable([{ t: 'Scenario (assumption)' }, { t: 'Avg monthly gift', num: 1 }, { t: 'Monthly funding', num: 1 }, { t: 'Cost', num: 1 }, { t: 'Cost ratio', num: 1 }], scenRows) +
      '<p class="m-foot">Active user = a visitor who picks an amount and views a basket/statement. Conversion and gift-size figures are <strong>illustrative assumptions</strong>, not survey data. Care-days use the planning assumption of RM ' + c.care_per_animal_day_rm.toFixed(2) + ' per animal-day. All payments are simulated.</p>'
    });

    // 10 ---------------------------------------------------------- limits & credits
    var lim = m.limitations.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('');
    sections.push({ id: 'm-limits', nav: 'Limitations', html:
      '<h3>Honest limitations</h3><ul>' + lim + '</ul>' +
      '<div class="callout">Shipped in Phase 4: the wait range now comes from an interval-censored survival model (anchored discrete-time hazard, see <em>Wait distribution</em>). Next validation step: a small field study with one partner shelter to test whether sponsorship actually moves adoption time.</div>'
    });
    sections.push({ id: 'm-credits', nav: 'Credits', html:
      '<h3>Credits & compliance</h3>' +
      '<ul>' +
        '<li><strong>Data:</strong> PetFinder.my Adoption Prediction starter data via Kaggle (14,993 labelled listings; photos and metadata). Demo shows a small subset only; no dataset download or photo-share button exists on this page.</li>' +
        '<li><strong>No live scraping:</strong> PetFinder.my\u2019s live site is never queried. All numbers here come from a static snapshot shipped with this page.</li>' +
        '<li><strong>Not affiliated</strong> with PetFinder.my. No real brand logos or real sponsor names are used.</li>' +
        '<li><strong>No personal data:</strong> no login, no email, no analytics. State lives only in this browser\u2019s localStorage (anonymous supporter #' + esc(state.sponsor) + ').</li>' +
        '<li><strong>No external requests:</strong> no CDNs, no web fonts, no trackers \u2014 the page renders offline once loaded.</li>' +
        '<li><strong>Licence:</strong> code MIT, documentation CC BY 4.0; trained weights = model.json with full preprocessing, re-trainable.</li>' +
      '</ul>'
    });

    $('drawerNav').innerHTML = sections.map(function (s) {
      return '<button type="button" data-goto="' + s.id + '">' + s.nav + '</button>';
    }).join('');
    $('drawerBody').innerHTML = sections.map(function (s) {
      return '<section id="' + s.id + '">' + s.html + '</section>';
    }).join('');
    Array.prototype.forEach.call($('drawerNav').querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        var target = $(b.getAttribute('data-goto'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  // ------------------------------------------------------------------ wiring
  function bindEvents() {
    $('buildBtn').addEventListener('click', buildBasket);
    $('resetBtn').addEventListener('click', resetDemo);
    Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (c) {
      c.addEventListener('click', function () { onBudgetChange(Number(c.getAttribute('data-amount'))); });
    });
    $('budgetSlider').addEventListener('input', function (e) { onBudgetChange(Number(e.target.value)); });
    $('rolloverToggle').addEventListener('change', function (e) {
      state.rollover = !!e.target.checked;
      saveState();
      renderAll();
    });
    $('basketGrid').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-simulate]') : null;
      if (btn && !btn.disabled) simulateAdoption(btn.getAttribute('data-simulate'));
    });
    $('printBtn').addEventListener('click', function () { window.print(); });
    $('openMethodology').addEventListener('click', function (e) { openDrawer(e.currentTarget); });
    $('openMethodologyFooter').addEventListener('click', function (e) { openDrawer(e.currentTarget); });
    $('closeDrawer').addEventListener('click', closeDrawer);
    $('drawerOverlay').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (e) {
      var d = $('drawer');
      if (d.getAttribute('aria-hidden') !== 'false') return;
      if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
      if (e.key !== 'Tab') return;
      var f = drawerFocusables();
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1], idx = f.indexOf(document.activeElement);
      if (idx === -1) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (!e.shiftKey && idx === f.length - 1) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && idx === 0) { e.preventDefault(); last.focus(); }
    });
  }

  function loadAll() {
    function get(url) {
      return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + ' \u2192 ' + r.status); return r.text(); });
    }
    return Promise.all([get('data/model.json'), get('data/animals.json'), get('data/catalog.json'), get('data/methodology.json'), get('data/photos.json')])
      .then(function (t) {
        DATA = {
          model: JSON.parse(t[0]), modelBytes: new TextEncoder().encode(t[0]).length,
          animals: JSON.parse(t[1]).animals, catalog: JSON.parse(t[2]), methodology: JSON.parse(t[3]), photos: JSON.parse(t[4])
        };
      });
  }

  function init() {
    loadAll().then(function () {
      model = new window.PawdexModel.PawdexModel(DATA.model);
      DATA.animals.forEach(function (a) {
        a.p = model.predict(a.features);
        a.why = model.explain(a.features, { topK: 40 });
        a.surv = model.survival ? model.survival(a.features) : null;
        petById[a.id] = a;
      });
      pool = DATA.animals.slice().sort(function (x, y) { return (y.p - x.p) || (x.id < y.id ? -1 : 1); });

      loadState();
      $('rolloverToggle').checked = state.rollover;
      setBudget(state.budget);
      renderHero();
      bindEvents();
      renderMethodology();
      renderAll();
    }).catch(function (err) {
      console.error(err);
      var b = $('builder');
      if (b) {
        var p = document.createElement('p');
        p.className = 'tiny';
        p.style.color = '#C93E2E';
        p.textContent = 'Could not load the demo data (' + (err && err.message ? err.message : err) + '). Serve this folder over http(s) \u2014 e.g. python3 -m http.server.';
        b.appendChild(p);
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
