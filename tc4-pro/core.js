// TC4 v1.2 기본값과 같은 계산 + 누른 시점 1순위 선정. 공개 시세 읽기만 한다.
(function (root, f) { const a = f(); if (typeof module === 'object' && module.exports) module.exports = a; else root.TC4 = a; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DAY = 86400000, LENS = [20, 50, 100, 200], BAND = 0.02, VOLT = 0.5, VOLN = 30, STEP = 0.1;
  const BARS = 500, TOP = 60, MIN_USD = 1e6, BATCH = 6, EXTRA = 30, STALE = 10000;

  // c: 일봉 종가 배열(오래된 것부터). flips[j]: 다음 종가가 이 값을 넘으면(아래면) j번째 평균의 투표가 바뀐다.
  function compute(c) {
    const n = c.length, pre = [0], lr = [0], st = LENS.map(() => 0);
    for (let i = 0; i < n; i++) { pre.push(pre[i] + c[i]); if (i) lr.push(Math.log(c[i] / c[i - 1])); }
    let cur = 0, vol = null, scale = 0;
    for (let i = 0; i < n; i++) {
      LENS.forEach((m, j) => {
        if (i + 1 < m) return;
        const a = (pre[i + 1] - pre[i + 1 - m]) / m;
        st[j] = c[i] > a * (1 + BAND) ? 1 : c[i] < a * (1 - BAND) ? 0 : st[j];
      });
      if (i >= VOLN) {
        let s = 0, q = 0;
        for (let k = i - VOLN + 1; k <= i; k++) s += lr[k];
        for (let k = i - VOLN + 1; k <= i; k++) q += (lr[k] - s / VOLN) ** 2;
        vol = Math.sqrt(q / (VOLN - 1)) * Math.sqrt(365);
      }
      scale = vol === null ? 0 : vol <= 0 ? 1 : Math.min(1, VOLT / vol);
      const want = st.reduce((x, y) => x + y, 0) / 4 * scale;
      if (Math.abs(want - cur) >= STEP || (want === 0 && cur > 0)) cur = want;
    }
    const flips = LENS.map((m, j) => { const k = st[j] ? 1 - BAND : 1 + BAND; return (pre[n] - pre[n - (m - 1)]) * k / (m - k); });
    return { vote: st.reduce((x, y) => x + y, 0), vol, size: scale, weight: cur, flips };
  }

  // 확정된 일봉만, 빠진 날이 없는 최근 구간
  function closes(rows, last) {
    const got = new Map();
    for (const r of rows) if (Number(r.t) <= last) got.set(Number(r.t), Number(r.c));
    const out = [];
    for (let t = last; got.get(t) > 0; t -= DAY) out.push(got.get(t));
    return out.reverse();
  }

  // 지금 가격을 오늘 종가로 가정한 투표와, 확정 일봉 기준 투표
  function judge(coin, c) {
    const done = compute(c), live = compute(c.concat(coin.px));
    return Object.assign({}, coin, { vote: live.vote, confirmed: done.vote, vol: live.vol, size: live.size, weight: done.weight,
      longBreak: Math.max(...done.flips), shortBreak: Math.min(...done.flips) });
  }

  function universe(resp) {
    const [meta, ctx] = resp;
    if (!meta || !Array.isArray(ctx) || meta.universe.length !== ctx.length) throw new Error('종목 목록을 읽지 못했습니다.');
    const all = meta.universe.map((u, i) => ({ coin: u.name, dead: !!u.isDelisted, usd: Number(ctx[i].dayNtlVlm) || 0,
      fund: Number(ctx[i].funding) || 0, px: Number(ctx[i].midPx || ctx[i].markPx) || 0 })).filter(r => !r.dead && r.px > 0);
    const ranked = all.filter(r => r.usd >= MIN_USD).sort((a, b) => b.usd - a.usd).slice(0, TOP);
    return { ranked, base: ['BTC', 'ETH'].map(k => all.find(r => r.coin === k)).filter(Boolean) };
  }

  // 거래대금 큰 순서로 보다가 롱(4/4)과 숏(0/4)이 모두 나오면 멈춘다. 순위가 거래대금이므로 전부 본 것과 결과가 같다.
  // 미확정(마감 일봉과 다른) 신호가 뽑히면 상위 30개 안에서 확정된 1순위도 함께 찾는다.
  // io: { info(body), now(), history: Map(coin -> {last, c}), progress(text) }
  async function scan(io) {
    for (let round = 0; ; round++) {
      const at = io.now(), last = Math.floor(at / DAY) * DAY - DAY;
      const { ranked, base } = universe(await io.info({ type: 'metaAndAssetCtxs' }));
      if (!ranked.length) throw new Error('거래대금 조건에 맞는 종목이 없습니다.');
      const seen = [], failed = [], young = [];
      const one = async r => {
        let h = io.history.get(r.coin);
        if (!h || h.last !== last) {
          try {
            const rows = await io.info({ type: 'candleSnapshot', req: { coin: r.coin, interval: '1d', startTime: last - (BARS - 1) * DAY, endTime: at } });
            h = { last, c: closes(rows, last) }; io.history.set(r.coin, h);
          } catch (e) { return { fail: r.coin }; }
        }
        return h.c.length < LENS[3] ? { young: r.coin } : judge(r, h.c);
      };
      let long = null, short = null, longSure = null, shortSure = null, looked = 0;
      while (looked < ranked.length && (!(long && short) || (looked < EXTRA && !(longSure && shortSure)))) {
        const part = ranked.slice(looked, looked + BATCH); looked += part.length;
        io.progress(`${looked}/${ranked.length}개 확인 중`);
        for (const r of await Promise.all(part.map(one))) {
          if (r.fail) failed.push(r.fail); else if (r.young) young.push(r.young);
          else { seen.push(r); if (!long && r.vote === 4) long = r; if (!short && r.vote === 0) short = r;
            if (!longSure && r.vote === 4 && r.confirmed === 4) longSure = r; if (!shortSure && r.vote === 0 && r.confirmed === 0) shortSure = r; }
        }
      }
      const spot = [];
      for (const b of base) { const r = seen.find(x => x.coin === b.coin) || await one(b); if (!r.fail && !r.young) spot.push(r); }
      // 조회가 오래 걸렸으면 저장된 일봉으로 최신 가격만 다시 확인한다
      if ((io.now() - at > STALE || Math.floor(io.now() / DAY) * DAY - DAY !== last) && round < 3) continue;
      if (!seen.length) throw new Error('시세를 받지 못했습니다. 잠시 뒤 다시 눌러주세요.');
      // 실패한 종목이 뽑힌 종목보다 거래대금이 크면 순위를 확신할 수 없다
      const rank = k => ranked.findIndex(r => r.coin === k);
      const doubt = failed.filter(k => !long || !short || rank(k) < Math.max(rank(long.coin), rank(short.coin)));
      return { at, last, long, short, longSure, shortSure, spot, looked, total: ranked.length, young, doubt };
    }
  }

  // 분당 1,200 한도 안에서 쓰는 요청기(한 기기 기준 1,000까지)
  function client(fetcher, now, sleep) {
    const used = [];
    return async function info(body) {
      const cost = body.type === 'candleSnapshot' ? 20 + Math.ceil(BARS / 60) : 20;
      for (let k = 0; ; k++) {
        for (;;) {
          while (used.length && now() - used[0][0] > 61000) used.shift();
          if (used.reduce((s, x) => s + x[1], 0) + cost <= 1000) break;
          await sleep(500);
        }
        used.push([now(), cost]);
        try {
          const r = await fetcher('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', credentials: 'omit' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return await r.json();
        } catch (e) { if (k >= 2) throw e; await sleep(1500 * (k + 1) ** 2); }
      }
    };
  }

  function price(v) {
    const d = Math.min(10, Math.max(0, 4 - Math.floor(Math.log10(Math.abs(v)))));
    return v.toLocaleString('en-US', { maximumFractionDigits: d });
  }
  return { DAY, BARS, compute, closes, judge, universe, scan, client, price };
});
