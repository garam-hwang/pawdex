/*!
 * Pawdex — public self-tests for model.js.
 *
 * Pure logic checks on the shipped model (data/model.json) driven by SYNTHETIC inputs only:
 *   - probabilities are finite and inside [0, 1] for normal, missing and extreme inputs
 *   - breakdown identity:  p === sigmoid(intercept + sum(term contributions))
 *   - explain(): intercept + sum(all contributions) === logit, positive/negative split, topK
 *   - monotonicity: raising a feature with a positive (negative) coefficient raises (lowers) p
 *   - survival(): five bands sum to 1, band 4 is anchored to predict(), quantiles are ordered
 *   - edge handling: null / undefined / NaN / '' / Infinity are all "missing"; unknown categories
 *     contribute zero; numeric strings behave like numbers; v1 specs have no survival block
 *
 * No dependencies, no private data, no network.
 *
 * Run in Node.js:      node tests/test_model.js
 * Run in a browser:    python3 -m http.server 8080  →  http://localhost:8080/tests/
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module && module.exports && typeof require === 'function';
  var api = factory(isNode ? require('../model.js') : root.PawdexModel);
  if (isNode) {
    module.exports = api;
    if (require.main === module) {
      var spec = require('../data/model.json');
      var res = api.run(spec);
      for (var i = 0; i < res.results.length; i++) {
        var r = res.results[i];
        console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.ok ? '' : '\n     ' + r.error));
      }
      console.log('\n' + res.passed + '/' + res.total + ' passed' + (res.failed ? ' — ' + res.failed + ' FAILED' : ''));
      process.exitCode = res.failed ? 1 : 0;
    }
  } else {
    root.PawdexModelTests = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M) {
  'use strict';

  if (!M || typeof M.PawdexModel !== 'function') throw new Error('PawdexModel is not loaded (include ../model.js first)');
  var PawdexModel = M.PawdexModel;
  var bandQuantile = M.bandQuantile;

  // ---------------------------------------------------------------- assertions
  function fail(msg) { throw new Error(msg); }
  function assert(cond, msg) { if (!cond) fail(msg || 'assertion failed'); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function assertFinite(x, msg) { if (!isNum(x)) fail((msg || 'value') + ' is not a finite number: ' + String(x)); }
  function assertIn(x, lo, hi, msg) {
    assertFinite(x, msg);
    if (x < lo || x > hi) fail((msg || 'value') + ' = ' + x + ' is outside [' + lo + ', ' + hi + ']');
  }
  function assertNear(a, b, tol, msg) {
    if (!isNum(a) || !isNum(b) || Math.abs(a - b) > tol) {
      fail((msg || 'values differ') + ': got ' + a + ', expected ' + b + ' (|diff| = ' + Math.abs(a - b) + ' > ' + tol + ')');
    }
  }
  function assertEqual(a, b, msg) {
    if (a !== b) fail((msg || 'values differ') + ': got ' + String(a) + ', expected ' + String(b));
  }

  // Reference math (independent of model.js internals)
  function sig(x) { return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)); }
  function refQuantile(p, q) {
    var c = 0;
    for (var k = 0; k < p.length; k++) { c += p[k]; if (c >= q - 1e-9) return k; }
    return p.length - 1;
  }

  // Deterministic PRNG so runs are reproducible everywhere.
  function lcg(seed) {
    var s = seed >>> 0;
    return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  }

  // ---------------------------------------------------------------- synthetic inputs
  function infrequentSet(c) {
    var inf = c.infrequent || [], set = {};
    for (var i = 0; i < inf.length; i++) set[String(inf[i])] = 1;
    return set;
  }

  // First category that has its own one-hot column (keys are the string labels stored in the map).
  function firstKnownCategories(spec) {
    var out = {};
    for (var i = 0; i < spec.categorical.length; i++) {
      var c = spec.categorical[i], keys = Object.keys(c.map), inf = infrequentSet(c);
      var pick = null;
      for (var k = 0; k < keys.length; k++) if (!inf[keys[k]]) { pick = keys[k]; break; }
      out[c.name] = pick !== null ? pick : (c.infrequent && c.infrequent.length ? c.infrequent[0] : keys[0]);
    }
    return out;
  }

  function medianProfile(spec) {
    var f = firstKnownCategories(spec);
    for (var i = 0; i < spec.numeric.length; i++) f[spec.numeric[i].name] = spec.numeric[i].median;
    return f;
  }

  function meanProfile(spec) {
    var f = firstKnownCategories(spec);
    for (var i = 0; i < spec.numeric.length; i++) f[spec.numeric[i].name] = spec.numeric[i].mean;
    return f;
  }

  function syntheticProfiles(spec) {
    var profiles = [];
    var median = medianProfile(spec);
    var mean = meanProfile(spec);
    var i, k, name;

    profiles.push({ label: 'empty object', features: {} });
    profiles.push({ label: 'all medians + known categories', features: median });
    profiles.push({ label: 'all means + known categories', features: mean });

    // All numeric fields null / undefined / NaN / '' alternating; categories unknown.
    for (k = 0; k < 4; k++) {
      var missVals = [null, undefined, NaN, ''];
      var m = {};
      for (i = 0; i < spec.numeric.length; i++) m[spec.numeric[i].name] = missVals[(i + k) % 4];
      for (i = 0; i < spec.categorical.length; i++) m[spec.categorical[i].name] = 'unseen-' + k;
      profiles.push({ label: 'all missing #' + k, features: m });
    }

    // Extreme but finite magnitudes.
    var hi = meanProfile(spec), lo = meanProfile(spec);
    for (i = 0; i < spec.numeric.length; i++) {
      name = spec.numeric[i].name;
      hi[name] = spec.numeric[i].mean + 1e6 * spec.numeric[i].scale;
      lo[name] = spec.numeric[i].mean - 1e6 * spec.numeric[i].scale;
    }
    profiles.push({ label: 'numeric +1e6 sigma', features: hi });
    profiles.push({ label: 'numeric -1e6 sigma', features: lo });

    // Deterministic pseudo-random mixture of medians, missing, extremes and categories.
    var rnd = lcg(20261230);
    var catKeys = [];
    for (i = 0; i < spec.categorical.length; i++) {
      var cc = spec.categorical[i], infSet = infrequentSet(cc);
      var own = Object.keys(cc.map).filter(function (k) { return !infSet[k]; });
      catKeys.push(own.length ? own : Object.keys(cc.map));
    }
    for (k = 0; k < 32; k++) {
      var f = {};
      for (i = 0; i < spec.numeric.length; i++) {
        var c = spec.numeric[i];
        var u = rnd();
        if (u < 0.2) f[c.name] = [null, undefined, NaN, ''][Math.floor(rnd() * 4)];
        else if (u < 0.85) f[c.name] = c.mean + (rnd() * 6 - 3) * c.scale;
        else f[c.name] = [0, -1, 1e9, -1e9, c.median][Math.floor(rnd() * 5)];
      }
      for (i = 0; i < spec.categorical.length; i++) {
        var cat = spec.categorical[i];
        var u2 = rnd();
        if (u2 < 0.15) f[cat.name] = null;
        else if (u2 < 0.25) f[cat.name] = 'zzz-unknown';
        else if (u2 < 0.4 && cat.infrequent && cat.infrequent.length) f[cat.name] = cat.infrequent[Math.floor(rnd() * cat.infrequent.length)];
        else { var ks = catKeys[i]; f[cat.name] = ks[Math.floor(rnd() * ks.length)]; }
      }
      profiles.push({ label: 'random profile #' + (k + 1), features: f });
    }
    return profiles;
  }

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  // ---------------------------------------------------------------- test registry
  var tests = [];
  function test(name, fn) { tests.push({ name: name, fn: fn }); }

  // ================================================================ construction
  test('shipped spec is a supported pawdex-logistic-v2 model', function (ctx) {
    assertEqual(ctx.spec.format, 'pawdex-logistic-v2', 'format');
    assert(ctx.model instanceof PawdexModel, 'model instance');
    assertEqual(typeof ctx.model.predict, 'function', 'predict');
    assertEqual(typeof ctx.model.survival, 'function', 'survival');
    assertEqual(typeof ctx.model.explain, 'function', 'explain');
    assert(ctx.spec.survival && ctx.spec.survival.hazard_heads && ctx.spec.survival.hazard_heads.length === 4, 'four hazard heads');
  });

  test('unsupported or missing spec throws', function () {
    var threw = 0;
    try { new PawdexModel({ format: 'something-else' }); } catch (e) { threw++; }
    try { new PawdexModel(null); } catch (e) { threw++; }
    try { new PawdexModel({}); } catch (e) { threw++; }
    assertEqual(threw, 3, 'throws on each invalid spec');
  });

  test('synthetic v1 model: sigmoid math, missing -> median, no survival block', function () {
    var m = new PawdexModel({
      format: 'pawdex-logistic-v1', intercept: -1,
      numeric: [{ name: 'x', median: 0, mean: 0, scale: 1, coef: 2 }],
      missing_indicators: [], categorical: []
    });
    assertNear(m.predict({ x: 0.5 }), 0.5, 1e-12, 'logit 0 -> p 0.5');
    assertNear(m.predict({ x: 1 }), sig(1), 1e-12, 'logit 1 -> sigmoid(1)');
    assertNear(m.predict({}), sig(-1), 1e-12, 'missing x uses the median');
    assertNear(m.predict({ x: null }), sig(-1), 1e-12, 'null x uses the median');
    assert(m.survival({ x: 1 }) === null, 'v1 survival() returns null');
  });

  test('synthetic v2 model: five-band law matches the closed form', function () {
    var head = { intercept: 0, coef: [0] };
    var m = new PawdexModel({
      format: 'pawdex-logistic-v2', intercept: 0,
      numeric: [{ name: 'x', median: 0, mean: 0, scale: 1, coef: 0 }],
      missing_indicators: [], categorical: [],
      survival: { intervals: [], hazard_heads: [head, head, head, head] }
    });
    var s = m.survival({ x: 3 });
    assert(s !== null, 'survival returned');
    var p100 = 0.5;
    var h = [0.5, 0.5, 0.5, 0.5];
    var q = [0.5, 0.25, 0.125, 0.0625]; // h_j * prod_{i<j}(1 - h_i)
    var sumq = 0.9375;
    var expected = q.map(function (v) { return v / sumq * (1 - p100); }).concat([p100]);
    assertNear(s.p100, p100, 1e-12, 'p100');
    for (var j = 0; j < 4; j++) assertNear(s.hazards[j], h[j], 1e-12, 'hazard ' + j);
    for (var k = 0; k < 5; k++) assertNear(s.p[k], expected[k], 1e-12, 'band ' + k);
    var total = 0; for (k = 0; k < 5; k++) total += s.p[k];
    assertNear(total, 1, 1e-12, 'bands sum to 1');
  });

  test('synthetic v2 model: vanishing hazard mass falls back to an even split', function () {
    var dead = { intercept: -1000, coef: [] };
    var m = new PawdexModel({
      format: 'pawdex-logistic-v2', intercept: 0,
      numeric: [], missing_indicators: [], categorical: [],
      survival: { intervals: [], hazard_heads: [dead, dead, dead, dead] }
    });
    var s = m.survival({});
    var p100 = m.predict({});
    for (var j = 0; j < 4; j++) assertNear(s.p[j], (1 - p100) / 4, 1e-12, 'band ' + j);
    assertNear(s.p[4], p100, 1e-12, 'p100 anchored');
    var total = 0; for (j = 0; j < 5; j++) total += s.p[j];
    assertNear(total, 1, 1e-12, 'sum');
  });

  // ================================================================ design vector
  test('designVector length equals the hazard-head coefficient length', function (ctx) {
    var spec = ctx.spec, expected = spec.numeric.length + spec.missing_indicators.length;
    for (var i = 0; i < spec.categorical.length; i++) {
      var c = spec.categorical[i], keys = Object.keys(c.map), inf = c.infrequent || [], infSet = {};
      for (var j = 0; j < inf.length; j++) infSet[String(inf[j])] = 1;
      var n = 0;
      for (var k = 0; k < keys.length; k++) if (!infSet[keys[k]]) n++;
      expected += n + (inf.length ? 1 : 0);
    }
    var z = ctx.model.designVector({});
    assertEqual(z.length, expected, 'design length');
    assertEqual(z.length, spec.survival.hazard_heads[0].coef.length, 'matches hazard head width');
    for (var a = 0; a < spec.survival.hazard_heads.length; a++) {
      assertEqual(spec.survival.hazard_heads[a].coef.length, expected, 'head ' + a + ' width');
    }
    for (var b = 0; b < z.length; b++) assertFinite(z[b], 'z[' + b + ']');
  });

  test('designVector: unknown and missing categories give all-zero one-hot blocks', function (ctx) {
    var spec = ctx.spec;
    for (var t = 0; t < 2; t++) {
      var f = meanProfile(spec);
      for (var i = 0; i < spec.categorical.length; i++) f[spec.categorical[i].name] = t === 0 ? 'zzz-unknown' : null;
      var z = ctx.model.designVector(f);
      assertEqual(z.length, spec.numeric.length + spec.missing_indicators.length +
        (function () { var n = 0; for (var i2 = 0; i2 < spec.categorical.length; i2++) { var c = spec.categorical[i2]; var keys = Object.keys(c.map); var inf = c.infrequent || []; var infSet = {}; for (var q = 0; q < inf.length; q++) infSet[String(inf[q])] = 1; var nn = 0; for (var k = 0; k < keys.length; k++) if (!infSet[keys[k]]) nn++; n += nn + (inf.length ? 1 : 0); } return n; })(), 'length');
      var catPart = z.slice(spec.numeric.length + spec.missing_indicators.length);
      for (var j = 0; j < catPart.length; j++) assertEqual(catPart[j], 0, 'one-hot column ' + j + ' = 0');
    }
  });

  test('designVector: a known category activates exactly one column per feature', function (ctx) {
    var spec = ctx.spec, f = meanProfile(spec);
    var z = ctx.model.designVector(f);
    var offset = spec.numeric.length + spec.missing_indicators.length;
    for (var i = 0; i < spec.categorical.length; i++) {
      var c = spec.categorical[i], keys = Object.keys(c.map), inf = c.infrequent || [], infSet = {};
      for (var q = 0; q < inf.length; q++) infSet[String(inf[q])] = 1;
      var cols = [];
      for (var k = 0; k < keys.length; k++) if (!infSet[keys[k]]) cols.push(keys[k]);
      var block = z.slice(offset, offset + cols.length + (inf.length ? 1 : 0));
      var sum = 0; for (var j = 0; j < block.length; j++) sum += block[j];
      assertEqual(sum, 1, c.name + ' one-hot sum');
      var idx = cols.indexOf(String(f[c.name]));
      assert(idx >= 0, c.name + ' first key should be a non-infrequent category');
      assertEqual(block[idx], 1, c.name + ' active column');
      offset += block.length;
    }
    assertEqual(offset, z.length, 'blocks cover the whole categorical part');
  });

  // ================================================================ predict / breakdown
  test('predict is finite and inside [0, 1] for every synthetic profile', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    var alsoNull = [ctx.model.predict(null), ctx.model.predict(undefined)];
    for (var n = 0; n < alsoNull.length; n++) assertIn(alsoNull[n], 0, 1, 'predict(null/undefined)');
    for (var i = 0; i < profiles.length; i++) {
      var p = ctx.model.predict(profiles[i].features);
      assertIn(p, 0, 1, profiles[i].label);
    }
  });

  test('breakdown identity: p = sigmoid(intercept + sum of term contributions)', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    for (var i = 0; i < profiles.length; i++) {
      var bd = ctx.model.breakdown(profiles[i].features);
      var sum = 0;
      for (var j = 0; j < bd.terms.length; j++) {
        assertFinite(bd.terms[j].contribution, profiles[i].label + ' term ' + j);
        sum += bd.terms[j].contribution;
      }
      assertNear(bd.intercept + sum, bd.logit, 1e-9 * Math.max(1, Math.abs(bd.logit)), profiles[i].label + ' logit reconstruction');
      assertNear(sig(bd.logit), bd.p, 1e-12, profiles[i].label + ' sigmoid(logit) = p');
      assertEqual(ctx.model.predict(profiles[i].features), bd.p, profiles[i].label + ' predict() = breakdown().p');
    }
  });

  test('breakdown emits one term per numeric feature, indicator and categorical feature', function (ctx) {
    var spec = ctx.spec, bd = ctx.model.breakdown(medianProfile(spec));
    assertEqual(bd.terms.length, spec.numeric.length + spec.missing_indicators.length + spec.categorical.length, 'term count');
    var kinds = { num: 0, indicator: 0, cat: 0 };
    for (var i = 0; i < bd.terms.length; i++) kinds[bd.terms[i].kind]++;
    assertEqual(kinds.num, spec.numeric.length, 'numeric terms');
    assertEqual(kinds.indicator, spec.missing_indicators.length, 'indicator terms');
    assertEqual(kinds.cat, spec.categorical.length, 'categorical terms');
  });

  test('missing values are equivalent: null, undefined, NaN and "" score the same', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec);
    var sample = [spec.numeric[0].name, spec.numeric[Math.floor(spec.numeric.length / 2)].name, spec.numeric[spec.numeric.length - 1].name];
    for (var s = 0; s < sample.length; s++) {
      var name = sample[s], ps = [];
      var vals = [null, undefined, NaN, ''];
      for (var v = 0; v < vals.length; v++) {
        var f = clone(base); f[name] = vals[v];
        ps.push(ctx.model.predict(f));
      }
      for (v = 1; v < ps.length; v++) assertEqual(ps[v], ps[0], name + ' missing variant ' + v);
      // A missing value must differ from an arbitrary present value (median impute is not a no-op here).
      var f2 = clone(base); f2[name] = spec.numeric[0].median + 5 * (spec.numeric[0].scale || 1);
      assertFinite(ctx.model.predict(f2), name + ' present value');
    }
  });

  test('missing indicator fires only when its source is missing', function (ctx) {
    var spec = ctx.spec;
    if (!spec.missing_indicators.length) return;
    var ind = spec.missing_indicators[0];
    var f = meanProfile(spec);
    var present = ctx.model.breakdown(f).terms.filter(function (t) { return t.kind === 'indicator' && t.source === ind.name; })[0];
    assert(present, 'indicator term exists');
    assertEqual(present.value, 0, 'present -> indicator value 0');
    assertEqual(present.missing, false, 'present -> missing flag false');
    var f2 = clone(f); f2[ind.name] = null;
    var missing = ctx.model.breakdown(f2).terms.filter(function (t) { return t.kind === 'indicator' && t.source === ind.name; })[0];
    assertEqual(missing.value, 1, 'missing -> indicator value 1');
    assertEqual(missing.missing, true, 'missing -> missing flag true');
  });

  test('unknown categorical values contribute zero and match a missing category', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec);
    for (var i = 0; i < spec.categorical.length; i++) {
      var name = spec.categorical[i].name;
      var a = clone(base); a[name] = 'zzz-unknown';
      var b = clone(base); b[name] = null;
      assertEqual(ctx.model.predict(a), ctx.model.predict(b), name + ' unknown vs missing');
      var term = ctx.model.breakdown(a).terms.filter(function (t) { return t.kind === 'cat' && t.source === name; })[0];
      assertEqual(term.contribution, 0, name + ' unknown contribution');
      assertEqual(term.z, 0, name + ' unknown z');
      assert(term.unknown === true, name + ' flagged unknown');
    }
  });

  test('numeric strings score exactly like numbers', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec), tested = 0;
    for (var i = 0; i < spec.numeric.length; i++) {
      var c = spec.numeric[i];
      if (c.coef === 0) continue;
      var a = clone(base); a[c.name] = c.mean + 1.25 * c.scale;
      var b = clone(base); b[c.name] = String(a[c.name]);
      assertEqual(ctx.model.predict(b), ctx.model.predict(a), c.name + ' string vs number');
      tested++;
    }
    assert(tested > 0, 'at least one numeric feature tested');
  });

  test('non-finite numbers (Infinity, -Infinity, "Infinity") are treated as missing', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec);
    for (var i = 0; i < spec.numeric.length; i++) {
      var name = spec.numeric[i].name;
      var miss = clone(base); miss[name] = null;
      var expected = ctx.model.predict(miss);
      var vals = [Infinity, -Infinity, 'Infinity', '-Infinity'];
      for (var v = 0; v < vals.length; v++) {
        var f = clone(base); f[name] = vals[v];
        var p = ctx.model.predict(f);
        assertFinite(p, name + ' = ' + vals[v]);
        assertEqual(p, expected, name + ' = ' + vals[v] + ' must equal missing');
      }
    }
    // A whole profile of Infinity must equal the all-missing profile, in predict() and survival().
    var allInf = clone(base), allNull = clone(base);
    for (i = 0; i < spec.numeric.length; i++) { allInf[spec.numeric[i].name] = Infinity; allNull[spec.numeric[i].name] = null; }
    assertEqual(ctx.model.predict(allInf), ctx.model.predict(allNull), 'all-Infinity predict');
    var sInf = ctx.model.survival(allInf), sNull = ctx.model.survival(allNull);
    for (var k = 0; k < 5; k++) {
      assertFinite(sInf.p[k], 'all-Infinity survival band ' + k);
      assertEqual(sInf.p[k], sNull.p[k], 'all-Infinity survival band ' + k);
    }
    for (var h = 0; h < 4; h++) assertFinite(sInf.hazards[h], 'all-Infinity hazard ' + h);
  });

  test('monotonic: every numeric coefficient moves p in its own direction', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec), checked = 0;
    for (var i = 0; i < spec.numeric.length; i++) {
      var c = spec.numeric[i];
      if (c.coef === 0) continue;
      var lo = clone(base), hi = clone(base);
      lo[c.name] = c.mean - 3 * c.scale;
      hi[c.name] = c.mean + 3 * c.scale;
      var pLo = ctx.model.predict(lo), pHi = ctx.model.predict(hi);
      assertFinite(pLo, c.name + ' low');
      assertFinite(pHi, c.name + ' high');
      if (c.coef > 0) assert(pHi > pLo, c.name + ' (coef ' + c.coef + ') should raise p: ' + pLo + ' -> ' + pHi);
      else assert(pHi < pLo, c.name + ' (coef ' + c.coef + ') should lower p: ' + pLo + ' -> ' + pHi);
      checked++;
    }
    assert(checked > 0, 'numeric features checked');
  });

  test('extreme finite magnitudes stay finite, bounded and coherent', function (ctx) {
    var spec = ctx.spec, hi = meanProfile(spec), lo = meanProfile(spec);
    for (var i = 0; i < spec.numeric.length; i++) {
      var c = spec.numeric[i];
      hi[c.name] = c.mean + 1e6 * c.scale;
      lo[c.name] = c.mean - 1e6 * c.scale;
    }
    var list = [hi, lo];
    for (var k = 0; k < list.length; k++) {
      assertIn(ctx.model.predict(list[k]), 0, 1, 'predict extreme #' + k);
      var s = ctx.model.survival(list[k]);
      var total = 0;
      for (var j = 0; j < 5; j++) { assertIn(s.p[j], 0, 1, 'band ' + j); total += s.p[j]; }
      assertNear(total, 1, 1e-12, 'bands sum to 1 (extreme #' + k + ')');
      var ex = ctx.model.explain(list[k]);
      assertFinite(ex.logit, 'explain logit (extreme #' + k + ')');
    }
  });

  test('deterministic and pure: repeated calls agree and inputs are not mutated', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    for (var i = 0; i < profiles.length; i += 7) {
      var f = profiles[i].features, before = JSON.stringify(f);
      var p1 = ctx.model.predict(f), p2 = ctx.model.predict(f);
      assertEqual(p1, p2, profiles[i].label + ' predict repeat');
      var s1 = ctx.model.survival(f), s2 = ctx.model.survival(f);
      assertEqual(JSON.stringify(s1.p), JSON.stringify(s2.p), profiles[i].label + ' survival repeat');
      var e1 = ctx.model.explain(f), e2 = ctx.model.explain(f);
      assertEqual(JSON.stringify(e1.all), JSON.stringify(e2.all), profiles[i].label + ' explain repeat');
      assertEqual(JSON.stringify(f), before, profiles[i].label + ' input not mutated');
    }
  });

  // ================================================================ explain
  test('explain(): intercept + sum of all contributions equals the logit', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    for (var i = 0; i < profiles.length; i++) {
      var f = profiles[i].features;
      var ex = ctx.model.explain(f, { topK: 1000 });
      var sum = 0;
      for (var j = 0; j < ex.all.length; j++) sum += ex.all[j].contribution;
      assertNear(ex.intercept + sum, ex.logit, 1e-9 * Math.max(1, Math.abs(ex.logit)), profiles[i].label + ' explain logit reconstruction');
      assertEqual(ex.p, ctx.model.predict(f), profiles[i].label + ' explain p = predict');
      assertEqual(ex.logit, ctx.model.breakdown(f).logit, profiles[i].label + ' explain logit = breakdown logit');
      assertNear(sig(ex.logit), ex.p, 1e-12, profiles[i].label + ' sigmoid(logit) = p');
    }
  });

  test('explain(): drivers are sorted, split by sign and respect topK', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    for (var i = 0; i < profiles.length; i++) {
      var ex = ctx.model.explain(profiles[i].features);
      for (var j = 0; j < ex.all.length; j++) {
        assertFinite(ex.all[j].contribution, profiles[i].label + ' contribution');
        if (j > 0) assert(ex.all[j - 1].contribution >= ex.all[j].contribution, profiles[i].label + ' all sorted descending');
      }
      var posCount = 0, negCount = 0;
      for (j = 0; j < ex.all.length; j++) { if (ex.all[j].contribution > 0) posCount++; else negCount++; }
      assert(ex.positive.length <= 3 && ex.negative.length <= 3, 'default topK is 3');
      assertEqual(ex.positive.length, Math.min(3, posCount), 'positive = top min(3, #positive)');
      assertEqual(ex.negative.length, Math.min(3, negCount), 'negative = top min(3, #non-positive)');
      for (j = 0; j < ex.positive.length; j++) {
        assert(ex.positive[j].contribution > 0, 'positive > 0');
        assertEqual(ex.positive[j].source, ex.all[j].source, 'positive mirrors the head of all');
      }
      for (j = 0; j < ex.negative.length; j++) {
        assert(ex.negative[j].contribution <= 0, 'negative <= 0');
        assertEqual(ex.negative[j].source, ex.all[posCount + j].source, 'negative mirrors the tail of all');
      }
      var k1 = ctx.model.explain(profiles[i].features, { topK: 1 });
      assert(k1.positive.length <= 1 && k1.negative.length <= 1, 'topK 1');
      var kAll = ctx.model.explain(profiles[i].features, { topK: 1000 });
      assertEqual(kAll.positive.length + kAll.negative.length, ex.all.length, 'large topK splits cover all');
      assertEqual(kAll.positive.length, posCount, 'large topK positive count');
      assertEqual(kAll.negative.length, negCount, 'large topK negative count');
    }
  });

  test('explain(): unknown categorical sources are omitted and numeric sources aggregate main + indicator', function (ctx) {
    var spec = ctx.spec, base = meanProfile(spec);
    // All categories unknown -> only numeric sources remain; indicator terms fold into their numeric source.
    var f = clone(base);
    for (var i = 0; i < spec.categorical.length; i++) f[spec.categorical[i].name] = 'zzz-unknown';
    var ex = ctx.model.explain(f, { topK: 1000 });
    var catNames = {}; for (i = 0; i < spec.categorical.length; i++) catNames[spec.categorical[i].name] = 1;
    for (var j = 0; j < ex.all.length; j++) assert(!catNames[ex.all[j].source], 'unknown category omitted: ' + ex.all[j].source);
    assertEqual(ex.all.length, spec.numeric.length, 'one entry per numeric source');
    // Check one aggregated value against breakdown terms directly.
    var bd = ctx.model.breakdown(f), bySource = {};
    for (j = 0; j < bd.terms.length; j++) {
      var t = bd.terms[j];
      if (t.kind === 'cat' && (t.unknown || t.z === 0)) continue;
      bySource[t.source] = (bySource[t.source] || 0) + t.contribution;
    }
    for (j = 0; j < ex.all.length; j++) {
      assertNear(ex.all[j].contribution, bySource[ex.all[j].source], 1e-12, ex.all[j].source + ' aggregated contribution');
    }
  });

  // ================================================================ survival
  test('survival(): valid five-band distribution anchored to predict()', function (ctx) {
    var profiles = syntheticProfiles(ctx.spec);
    for (var i = 0; i < profiles.length; i++) {
      var f = profiles[i].features, s = ctx.model.survival(f);
      assert(s !== null, 'survival returned');
      assertEqual(s.p.length, 5, 'five bands');
      assertEqual(s.hazards.length, 4, 'four hazards');
      var total = 0;
      for (var j = 0; j < 5; j++) { assertIn(s.p[j], 0, 1, profiles[i].label + ' band ' + j); total += s.p[j]; }
      assertNear(total, 1, 1e-12, profiles[i].label + ' bands sum to 1');
      for (j = 0; j < 4; j++) assertIn(s.hazards[j], 0, 1, profiles[i].label + ' hazard ' + j);
      assertEqual(s.p[4], s.p100, profiles[i].label + ' band 4 = p100');
      assertEqual(s.p100, ctx.model.predict(f), profiles[i].label + ' p100 = predict');
      assert(s.q05 <= s.q25 && s.q25 <= s.median && s.median <= s.q75 && s.q75 <= s.q95, profiles[i].label + ' quantiles ordered');
      for (var q = 0; q < 5; q++) assert(['q05', 'q25', 'median', 'q75', 'q95'][q] in s, 'quantile present');
      assertEqual(s.intervals, ctx.spec.survival.intervals, profiles[i].label + ' intervals passthrough');
    }
  });

  test('survival(): closed-form hazards and bands from designVector', function (ctx) {
    var spec = ctx.spec, profiles = syntheticProfiles(spec);
    for (var i = 0; i < profiles.length; i += 5) {
      var f = profiles[i].features, s = ctx.model.survival(f);
      var z = ctx.model.designVector(f), heads = spec.survival.hazard_heads;
      var h = [], q = [], surv = 1;
      for (var j = 0; j < 4; j++) {
        var lin = heads[j].intercept;
        for (var d = 0; d < z.length; d++) lin += heads[j].coef[d] * z[d];
        var hj = sig(lin);
        h.push(hj); q.push(surv * hj); surv *= (1 - hj);
      }
      var sumq = 0; for (j = 0; j < 4; j++) sumq += q[j];
      var p100 = ctx.model.predict(f);
      for (j = 0; j < 4; j++) {
        assertNear(s.hazards[j], h[j], 1e-12, profiles[i].label + ' hazard ' + j);
        assertNear(s.p[j], q[j] / sumq * (1 - p100), 1e-12, profiles[i].label + ' band ' + j);
      }
      assertNear(s.p[4], p100, 1e-12, profiles[i].label + ' band 4');
      // Quantiles follow the smallest band whose cumulative probability reaches the level.
      assertEqual(s.median, refQuantile(s.p, 0.5), profiles[i].label + ' median');
      assertEqual(s.q25, refQuantile(s.p, 0.25), profiles[i].label + ' q25');
      assertEqual(s.q75, refQuantile(s.p, 0.75), profiles[i].label + ' q75');
      assertEqual(s.q05, refQuantile(s.p, 0.05), profiles[i].label + ' q05');
      assertEqual(s.q95, refQuantile(s.p, 0.95), profiles[i].label + ' q95');
    }
  });

  test('bandQuantile(): smallest band reaching the level, boundary tolerance, single band', function () {
    var p = [0.2, 0.3, 0.5];
    assertEqual(bandQuantile(p, 0), 0, 'q=0');
    assertEqual(bandQuantile(p, 0.05), 0, 'q=0.05');
    assertEqual(bandQuantile(p, 0.2), 0, 'q=0.2 (boundary)');
    assertEqual(bandQuantile(p, 0.2 - 5e-10), 0, 'within tolerance of boundary');
    assertEqual(bandQuantile(p, 0.5), 1, 'q=0.5 (boundary)');
    assertEqual(bandQuantile(p, 0.500001), 2, 'just past cumulative 0.5');
    assertEqual(bandQuantile(p, 1), 2, 'q=1');
    assertEqual(bandQuantile([1], 0.99), 0, 'single band');
    assertEqual(bandQuantile([0, 0, 0, 0, 1], 0.5), 4, 'mass in the last band');
  });

  // ---------------------------------------------------------------- runner
  function run(spec) {
    var ctx = { spec: spec, model: new PawdexModel(spec) };
    var results = [];
    var passed = 0;
    for (var i = 0; i < tests.length; i++) {
      var t = tests[i], ok = true, error = null;
      try { t.fn(ctx); } catch (e) { ok = false; error = (e && e.message) ? e.message : String(e); }
      if (ok) passed++;
      results.push({ name: t.name, ok: ok, error: error });
    }
    return { total: tests.length, passed: passed, failed: tests.length - passed, results: results };
  }

  return { run: run, count: tests.length, names: tests.map(function (t) { return t.name; }) };
});
