/*!
 * Pawdex — pure-JavaScript evaluator for the exported logistic-regression pipeline.
 *
 * Mirrors scikit-learn's Pipeline:
 *   numeric  : median impute (+ missing indicator) -> StandardScaler -> coef
 *   category : OneHotEncoder(min_frequency=20, handle_unknown="ignore") -> coef
 *   probability = sigmoid(intercept + sum(coef_i * z_i))
 *
 * Phase 4 adds an interval-censored wait distribution (model.json format "pawdex-logistic-v2"):
 *   survival(features) -> { p:[p0..p4], p100, hazards, median, q25, q75, q05, q95, ... }
 *   h_j = sigmoid(intercept_j + coef_j . z)      j = 0..3   (conditional hazard of band j given Y >= j)
 *   q_j = h_j * prod_{i<j}(1 - h_i);  P(Y=j) = q_j / sum(q) * (1 - p100);  P(Y=4) = p100
 *   where p100 is the primary binary logistic score (predict()).
 *
 * No dependencies. Works in a browser (window.PawdexModel) and in QuickJS/Node for the parity test.
 * Spec = app/data/model.json  (formats "pawdex-logistic-v1", "pawdex-logistic-v2")
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PawdexModel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function isMissing(v) {
    return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) || v === '';
  }
  function num(v) {
    if (isMissing(v)) return NaN;
    var n = typeof v === 'number' ? v : Number(v);
    // Non-finite values (Infinity, -Infinity) are treated like a missing value, so one bad field
    // cannot turn the whole logit into NaN/Infinity.
    return Number.isFinite(n) ? n : NaN;
  }
  function sigmoid(x) {
    if (x >= 0) { var z = Math.exp(-x); return 1 / (1 + z); }
    var z2 = Math.exp(x); return z2 / (1 + z2);
  }
  function dot(coef, z) {
    var s = 0;
    for (var i = 0; i < coef.length; i++) s += coef[i] * z[i];
    return s;
  }
  /** Smallest band k whose cumulative probability is >= q (same rule as the Python parity script). */
  function bandQuantile(p, q) {
    var c = 0;
    for (var k = 0; k < p.length; k++) {
      c += p[k];
      if (c >= q - 1e-9) return k;
    }
    return p.length - 1;
  }

  function PawdexModel(spec) {
    if (!spec || (spec.format !== 'pawdex-logistic-v1' && spec.format !== 'pawdex-logistic-v2')) throw new Error('Unsupported model format');
    this.spec = spec;
    this.intercept = spec.intercept;
    this.numeric = spec.numeric;
    this.indicators = spec.missing_indicators;
    this.categorical = spec.categorical;
    var indBySource = {};
    for (var j = 0; j < this.indicators.length; j++) {
      indBySource[this.indicators[j].name] = { mean: this.indicators[j].mean, scale: this.indicators[j].scale, coef: this.indicators[j].coef };
    }
    this.indBySource = indBySource;
  }

  /** Full linear breakdown: one term per transformed column (matches sklearn's 144 dims). */
  PawdexModel.prototype.breakdown = function (features) {
    var f = features || {};
    var terms = [];
    var logit = this.intercept;
    var i, c;
    for (i = 0; i < this.numeric.length; i++) {
      c = this.numeric[i];
      var raw = num(f[c.name]);
      var miss = Number.isNaN(raw);
      var v = miss ? c.median : raw;
      var z = (v - c.mean) / c.scale;
      var contrib = c.coef * z;
      logit += contrib;
      terms.push({ kind: 'num', source: c.name, value: miss ? null : raw, missing: miss, z: z, coef: c.coef, contribution: contrib });
      var ind = this.indBySource[c.name];
      if (ind) {
        var ival = miss ? 1 : 0;
        var iz = (ival - ind.mean) / ind.scale;
        var ic = ind.coef * iz;
        logit += ic;
        terms.push({ kind: 'indicator', source: c.name, value: ival, missing: miss, z: iz, coef: ind.coef, contribution: ic });
      }
    }
    for (i = 0; i < this.categorical.length; i++) {
      c = this.categorical[i];
      var rawv = f[c.name];
      var key = (rawv === null || rawv === undefined) ? '\u0000missing' : String(rawv);
      if (Object.prototype.hasOwnProperty.call(c.map, key)) {
        var cc = c.map[key];
        logit += cc;
        terms.push({ kind: 'cat', source: c.name, value: rawv, missing: false, z: 1, coef: cc, contribution: cc });
      } else {
        terms.push({ kind: 'cat', source: c.name, value: rawv, missing: isMissing(rawv), z: 0, coef: 0, contribution: 0, unknown: true });
      }
    }
    return { intercept: this.intercept, logit: logit, p: sigmoid(logit), terms: terms };
  };

  /** Calibrated probability of waiting 100+ days. */
  PawdexModel.prototype.predict = function (features) {
    return this.breakdown(features).p;
  };

  /**
   * Standardized 144-dim design vector in sklearn column order:
   *   numeric main terms -> missing indicators -> one-hot blocks (non-infrequent categories ascending,
   *   then one "infrequent" column per feature when present; unseen values give all zeros).
   * Used by the survival/hazard heads, which were fitted on exactly this matrix.
   */
  PawdexModel.prototype.designVector = function (features) {
    var f = features || {};
    var z = [];
    var i, c;
    for (i = 0; i < this.numeric.length; i++) {
      c = this.numeric[i];
      var raw = num(f[c.name]);
      var miss = Number.isNaN(raw);
      var v = miss ? c.median : raw;
      z.push((v - c.mean) / c.scale);
    }
    for (i = 0; i < this.indicators.length; i++) {
      var ind = this.indicators[i];
      var raw2 = num(f[ind.name]);
      var miss2 = Number.isNaN(raw2);
      z.push(((miss2 ? 1 : 0) - ind.mean) / ind.scale);
    }
    for (i = 0; i < this.categorical.length; i++) {
      c = this.categorical[i];
      var rawv = f[c.name];
      var unknown = (rawv === null || rawv === undefined || rawv === '');
      var sv = unknown ? '\u0000missing' : String(rawv);
      var keys = Object.keys(c.map);
      var inf = c.infrequent || [];
      var infSet = {};
      for (var j = 0; j < inf.length; j++) infSet[String(inf[j])] = 1;
      for (var k = 0; k < keys.length; k++) {
        if (infSet[keys[k]]) continue;          // infrequent values share one column emitted below
        z.push((!unknown && keys[k] === sv) ? 1 : 0);
      }
      if (inf.length) z.push((!unknown && infSet[sv]) ? 1 : 0);
    }
    return z;
  };

  /**
   * Interval-censored wait distribution (anchored discrete-time hazard).
   * Returns null when the spec has no survival block (v1).
   */
  PawdexModel.prototype.survival = function (features) {
    var s = this.spec.survival;
    if (!s || !s.hazard_heads) return null;
    var z = this.designVector(features);
    var heads = s.hazard_heads;
    var h = [];
    var j;
    for (j = 0; j < heads.length; j++) {
      h.push(sigmoid(heads[j].intercept + dot(heads[j].coef, z)));
    }
    var q = [];
    var surv = 1;
    for (j = 0; j < h.length; j++) { q.push(surv * h[j]); surv *= (1 - h[j]); }
    var sumq = 0;
    for (j = 0; j < q.length; j++) sumq += q[j];
    var p100 = this.predict(features);
    var rest = 1 - p100;
    var p = [0, 0, 0, 0, p100];
    if (sumq > 1e-12) { for (j = 0; j < 4; j++) p[j] = q[j] / sumq * rest; }
    else { for (j = 0; j < 4; j++) p[j] = rest / 4; }
    return {
      p: p, p100: p100, hazards: h,
      median: bandQuantile(p, 0.5), q25: bandQuantile(p, 0.25), q75: bandQuantile(p, 0.75),
      q05: bandQuantile(p, 0.05), q95: bandQuantile(p, 0.95),
      intervals: s.intervals
    };
  };

  /**
   * Human-readable drivers: logistic contributions aggregated back to the source feature
   * (main effect + its missing-indicator), sorted most risk-raising first.
   * Returns [{ source, contribution, value, missing }]
   */
  PawdexModel.prototype.explain = function (features, opts) {
    opts = opts || {};
    var bd = this.breakdown(features);
    var agg = {};
    var order = [];
    for (var i = 0; i < bd.terms.length; i++) {
      var t = bd.terms[i];
      if (t.kind === 'cat' && (t.unknown || t.z === 0)) continue;
      if (!agg[t.source]) { agg[t.source] = { source: t.source, contribution: 0, value: t.value, missing: !!t.missing }; order.push(t.source); }
      agg[t.source].contribution += t.contribution;
      if (t.kind === 'num') { agg[t.source].value = t.value; agg[t.source].missing = !!t.missing; }
      if (t.kind === 'cat') { agg[t.source].value = t.value; }
    }
    var out = order.map(function (k) { return agg[k]; });
    out.sort(function (a, b) { return b.contribution - a.contribution; });
    var positives = out.filter(function (d) { return d.contribution > 0; });
    var negatives = out.filter(function (d) { return d.contribution <= 0; });
    var k = typeof opts.topK === 'number' ? opts.topK : 3;
    return { positive: positives.slice(0, k), negative: negatives.slice(0, k), all: out, logit: bd.logit, intercept: bd.intercept, p: bd.p };
  };

  return { PawdexModel: PawdexModel, version: '2.0.0', bandQuantile: bandQuantile };
});
