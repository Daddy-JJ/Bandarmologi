"""Deterministic EOD evaluator; all broker volumes are lots of 100 shares."""
from __future__ import annotations
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from math import ceil, floor, isfinite
from statistics import correlation, mean, median, StatisticsError
from typing import Any, Mapping, NotRequired, Sequence, TypedDict

RULES_VERSION = '1.0.0'
DOMINANCE_NEUTRAL_THRESHOLD = 0.05


def classify_market_dominance(foreign_net: float | None, trade_value: float | None) -> tuple[str | None, float | None, str | None]:
    """Classify session dominance as FOREIGN, DOMESTIC, or NETRAL with % turnover ratio."""
    if not _num(foreign_net):
        return None, None, 'no_foreign_flow'
    if not _num(trade_value) or trade_value <= 0:
        return None, None, 'no_turnover'
    ratio = float(foreign_net) / float(trade_value)
    if abs(ratio) < DOMINANCE_NEUTRAL_THRESHOLD:
        regime = 'NETRAL'
    elif ratio > 0:
        regime = 'FOREIGN'
    else:
        regime = 'DOMESTIC'
    return regime, round(ratio * 100.0, 1), None


def build_market_dominance_series(
    days: Sequence[str],
    bars_by_date: Mapping[str, Mapping[str, Any]],
    foreign_by_date: Mapping[str, float | None],
) -> list[dict[str, Any]]:
    """Classify each session as FOREIGN, DOMESTIC, or NETRAL from net foreign vs turnover."""
    out: list[dict[str, Any]] = []
    for d in days:
        fn = foreign_by_date.get(d)
        bar = bars_by_date.get(d) or {}
        tv = bar.get('tradeValue') if bar.get('tradeValue') is not None else bar.get('value')
        regime, pct_share, why = classify_market_dominance(fn, tv)
        if regime is None:
            out.append({'r': None, 'f': None, 'p': None, 'why': why})
        else:
            out.append({'r': regime, 'f': int(round(fn)), 'p': pct_share})
    return out


class PriceBar(TypedDict):
    date: str
    open: float
    high: float
    low: float
    close: float
    volume: NotRequired[float | None]
    tradeValue: NotRequired[float | None]
    ticker: NotRequired[str]


class BrokerFlowDaily(TypedDict):
    date: str
    brokerCode: str
    buyValue: float
    sellValue: float
    buyVolume: NotRequired[float | None]
    sellVolume: NotRequired[float | None]
    brokerOrigin: NotRequired[str | None]
    brokerName: NotRequired[str | None]
    ticker: NotRequired[str]
    netValue: NotRequired[float | None]


def _num(x):
    return type(x) in (int,float) and isfinite(x)


def _window(days, n, rows, prices):
    tail = days[-n:]
    obs = [rows[d] for d in tail if d in rows]
    net = {d: rows[d]['buyValue']-rows[d]['sellValue'] for d in tail if d in rows}
    def total(k):
        return sum(r[k] for r in obs) if obs and all(_num(r.get(k)) and r[k]>=0 for r in obs) else None
    bv,sv,bl,sl = map(total,('buyValue','sellValue','buyVolume','sellVolume'))
    nv = bv-sv if obs else None
    nl = bl-sl if bl is not None and sl is not None else None
    buy,sell = bv/(100*bl) if bv and bl else None, sv/(100*sl) if sv and sl else None
    cost = None
    if nv and nv>0 and nl and nl>0 and abs(nl)>=.1*(bl+sl) and (buy or bv==bl==0) and (sell or sv==sl==0):
        candidate = nv/(100*nl)
        anchors = [x for x in (buy,sell) if x is not None]
        if .95*min(anchors)<=candidate<=1.05*max(anchors):
            cost = candidate
    streak = 0
    for d in reversed(tail):
        v = net.get(d)
        if not v or (streak and (v>0)!=(streak>0)):
            break
        streak += 1 if v>0 else -1
    correlations = {}
    for lag in (0,1,3,5):
        pairs = []
        for i in range(max(0,len(days)-n),len(days)-lag):
            a,b = (i,i+lag) if lag else (i-1,i)
            if a>=0 and days[i] in net and all(d in prices for d in days[a:b+1]):
                pairs.append((net[days[i]],prices[days[b]]['close']/prices[days[a]]['close']-1))
        r = None
        if len(pairs)>=5:
            try:
                r = correlation(*zip(*pairs))
            except StatisticsError:
                pass
        correlations[str(lag)] = dict(value=r,pairs=len(pairs))
    buys,sells = sum(x>0 for x in net.values()),sum(x<0 for x in net.values())
    return dict(expectedSessions=n,observedSessions=len(obs),coverage=len(obs)/n,netValue=nv,netLots=nl,
                grossValue=bv+sv if obs else None,vwapBuy=buy,vwapSell=sell,netCost=cost,buyDays=buys,sellDays=sells,
                buyDayRatio=buys/len(obs) if obs else None,sellDayRatio=sells/len(obs) if obs else None,
                streak=streak,correlations=correlations)


def _campaign(code, days, rows, prices):
    w = {str(n): _window(days, n, rows, prices) for n in (5, 10, 21, 63)}
    w5, w10, w21, w63 = w['5'], w['10'], w['21'], w['63']
    def direction(x, sign, p):
        return (
            x['coverage'] >= .8
            and x['netValue'] is not None
            and x['grossValue'] is not None
            and sign * x['netValue'] > .1 * x['grossValue']
            and x['buyDayRatio' if sign > 0 else 'sellDayRatio'] >= p
        )
    if direction(w5, 1, .6) and direction(w10, 1, .6) and w5['streak'] > 0:
        label = 'strong' if direction(w63, 1, .7) else 'acc'
    elif direction(w5, -1, .6) and direction(w10, -1, .6):
        label = 'distribution'
    else:
        anchor_w = w21 if w21['coverage'] >= .8 else w10
        label = (
            'mixed'
            if anchor_w['coverage'] >= .8
            and anchor_w['netValue'] is not None
            and anchor_w['grossValue'] is not None
            and abs(anchor_w['netValue']) > .1 * anchor_w['grossValue']
            else 'noise'
        )
    latest = rows[max(rows)]
    return dict(brokerCode=code, brokerOrigin=latest.get('brokerOrigin') or 'unknown', brokerName=latest.get('brokerName'),
                classification=label, rotation=label == 'distribution' and (w63['netValue'] or 0) > 0, windows=w)


def _structure(bs, flow):
    if len(bs)<21:
        return 'unclassified',{},['Butuh 21 bar berturut-turut.'],['Struktur belum dapat dinilai.']
    a,b = bs[-21:-11],bs[-11:-1]
    h1,h2 = [max(r['high'] for r in p) for p in (a,b)]
    l1,l2 = [min(r['low'] for r in p) for p in (a,b)]
    m1,m2 = [median(r['close'] for r in p) for p in (a,b)]
    hi,lo,c = max(h1,h2),min(l1,l2),bs[-1]['close']
    sideways = hi<=1.12*lo and abs(m2/m1-1)<=.035
    older = bs[-41:-21]
    prior = median(r['close'] for r in older) if len(older)>=10 else None
    if (h2<h1*.99 and l2<l1*.99 and c<=m2) or (sideways and c<lo):
        phase,why = 'markdown','Lower high/lower low atau lantai range ditembus.'
    elif h2>h1*1.01 and l2>l1*1.01 and c>=m2:
        phase,why = 'markup','Higher high dan higher low pada dua blok 10 sesi.'
    elif sideways and ((prior and prior>m2*1.04) or (min(r['close'] for r in bs[-21:]) < m2*.85)) and flow in ('strong','acc'):
        phase,why = 'accumulation','Range bertahan setelah penurunan dengan beli berulang.'
    elif sideways and prior and prior<m2*.96 and flow=='distribution':
        phase,why = 'distribution','Range setelah kenaikan dengan jual berulang.'
    else:
        phase,why = 'unclassified','Kombinasi struktur dan flow belum jelas.'
    counter = [f'Close di bawah {lo:g} membantah tesis bullish.' if phase in ('markup','accumulation') else
               f'Reclaim {hi:g} dengan volume perlu diuji sebagai bukti pembalikan.']
    if (phase=='markup' and flow not in ('strong','acc')) or (phase=='markdown' and flow in ('strong','acc')):
        counter.append('Arah flow tidak sejalan dengan struktur harga.')
    return phase,dict(rangeHigh=hi,rangeLow=lo,rangeValid=sideways),[why],counter


def _trigger(bs, phase, levels, atr):
    if phase not in ('markup','accumulation'):
        return None
    r,p = bs[-1],bs[-2]
    h,l,o,c = (r[k] for k in ('high','low','open','close'))
    if not (c>o and c>=l+.6*(h-l)):
        return None
    hi,lo = levels['rangeHigh'],levels['rangeLow']
    ref = max(x['high'] for x in bs[-22:-2])
    base = min(x['low'] for x in bs[-11:-3])
    peak = max(x['high'] for x in bs[-11:-3])
    if p['close']>ref>=p['open'] and ref*.98<=l<=ref*1.01 and c>ref:
        kind,anchor,support,threshold = 'breakout_retest',ref,min(ref,l),1.
    elif levels['rangeValid'] and c>hi and o<=hi*1.02:
        kind,anchor,support,threshold = 'range_breakout',hi,hi,1.5
    elif phase=='accumulation' and l<=lo*1.01 and c>lo and o-l>=.25*(h-l):
        kind,anchor,support,threshold = 'support_rejection',lo,min(lo,l),1.2
    elif phase=='markup' and base*.99<=l<=base*1.02 and p['close']<peak*.99 and c>p['close']:
        kind,anchor,support,threshold = 'markup_pullback',base,min(base,l),1.
    else:
        return None
    vols = [x.get('volume') for x in bs[-21:-1]]
    avg = mean(vols) if all(_num(v) and v>=0 for v in vols) else None
    ratio = r['volume']/avg if avg and _num(r.get('volume')) and r['volume']>=0 else None
    volume = ratio>=threshold if ratio is not None else None
    extended = c-anchor>.04*anchor or (atr is not None and c-anchor>1.5*atr)
    return dict(type=kind,reference=anchor,support=support,volumeRatio=ratio,volumeThreshold=threshold,
                volumeConfirmed=volume,extended=extended,confirmed=volume is True and not extended,
                evidence=[f'Close {c:g}, level pemicu {anchor:g}; volume '+(f'{ratio:.2f}×.' if ratio is not None else 'belum tersedia.')])


def _tick(p):
    return 1 if p<200 else 2 if p<500 else 5 if p<2000 else 10 if p<5000 else 25


def evaluate(ticker: str, bars: Sequence[PriceBar], flows: Sequence[BrokerFlowDaily], sessions: Sequence[str],
             as_of: str, evaluated_at: str, foreign: Mapping[str,float | None] | None=None,
             ihsg: Mapping[str,float | None] | None=None,
             source: Sequence[str] | None=None,
             holidays: Sequence[str] | None=None) -> dict[str, Any]:
    """A actionable, B watchlist, C avoid, D insufficient/stale. Optional series map dates to IDR/close."""
    src = [str(s) for s in source if str(s).strip()] if source else ['EODMAX']
    holiday_set = {str(h)[:10] for h in (holidays or ()) if str(h).strip()}
    wib = timezone(timedelta(hours=7))
    def stamp(s):
        ts = datetime.fromisoformat(s)
        return ts.astimezone(wib) if ts.tzinfo else ts.replace(tzinfo=wib)
    snapshot,now = stamp(as_of),stamp(evaluated_at)
    day = snapshot.date().isoformat()
    calendar = sorted(set(sessions))
    days = [d for d in calendar if d<=day]
    active = set(days)
    cutoff = now.date()-timedelta(days=int(now.hour<18))
    stale = any(day<d<=cutoff.isoformat() and d not in holiday_set for d in calendar)
    cursor = datetime.fromisoformat(max(calendar,default=day)).date()+timedelta(days=1)
    while not stale and cursor<=cutoff:
        stale = cursor.weekday()<5 and cursor.isoformat() not in holiday_set
        cursor += timedelta(days=1)
    warnings = ['Asal broker adalah metadata perantara, bukan identitas, asal klien, atau kepemilikan investor.']
    prices,buckets,seen,rejected,future_skipped = {},defaultdict(dict),set(),0,0
    for b in bars:
        d = b.get('date')
        if d and d > day:
            future_skipped += 1
            continue
        if d not in active or b.get('ticker',ticker)!=ticker:
            continue
        o,h,l,c = (b.get(k) for k in ('open','high','low','close'))
        if (None,d) in seen or not (all(_num(x) and x>0 for x in (o,h,l,c)) and l<=min(o,c)<=max(o,c)<=h):
            prices.pop(d,None)
            rejected += 1
        else:
            prices[d] = b
        seen.add((None,d))
    for f in flows:
        d,code = f.get('date'),f.get('brokerCode')
        if d and d > day:
            future_skipped += 1
            continue
        if d not in active or not code or f.get('ticker',ticker)!=ticker:
            continue
        bv,sv,nv = (f.get(k) for k in ('buyValue','sellValue','netValue'))
        if (code,d) in seen or not (all(_num(x) and x>=0 for x in (bv,sv)) and (nv is None or (_num(nv) and abs(nv-(bv-sv))<=1))):
            buckets[code].pop(d,None)
            rejected += 1
        else:
            buckets[code][d] = f
        seen.add((code,d))
    if future_skipped:
        warnings.append(f'{future_skipped} baris masa depan (> {day}) diabaikan untuk mencegah future leakage.')
    if rejected:
        warnings.append(f'{rejected} baris tidak valid atau duplikat ditolak.')
    campaigns = [_campaign(code,days,r,prices) for code,r in sorted(buckets.items()) if r]
    buyers = [x for x in campaigns if x['classification'] in ('strong','acc')]
    sellers = [x for x in campaigns if x['classification']=='distribution']
    flow = ('mixed' if buyers and sellers else 'strong' if any(x['classification']=='strong' for x in buyers) else
            'acc' if buyers else 'distribution' if sellers else 'mixed' if any(x['classification']=='mixed' for x in campaigns) else 'noise')
    bs = []
    for d in reversed(days):
        if d not in prices:
            if not bs:
                continue
            break
        bs.append(prices[d])
    bs.reverse()
    if days and days[-1] not in prices and bs:
        stale = True
        warnings.append(f'Harga {ticker} tertinggal dari sesi pasar terbaru ({days[-1]}).')
    if len(bs) < len(prices):
        warnings.append(f'Gap tanggal membatasi deret harga kontigu menjadi {len(bs)} dari {len(prices)} sesi.')
    c = bs[-1]['close'] if bs else None
    enough = len(bs)>=21 and any(x['windows']['10']['coverage']>=.8 for x in campaigns)
    status = ('stale' if stale else 'insufficient' if not enough or snapshot>now else
              'partial' if len(bs)<63 or rejected or not any(x['windows']['63']['coverage']>=.8 for x in campaigns) else 'ok')
    phase,levels,evidence,counter = _structure(bs,flow)
    atr = mean(max(b['high']-b['low'],abs(b['high']-a['close']),abs(b['low']-a['close'])) for a,b in zip(bs[-15:-1],bs[-14:])) if len(bs)>=15 else None
    if atr is None:
        warnings.append('ATR14 belum tersedia.')
    trigger = _trigger(bs,phase,levels,atr)
    vals = [b.get('tradeValue') for b in bs[-20:]]
    liquidity = median(vals) if len(vals)==20 and all(_num(v) and v>=0 for v in vals) else None
    support = trigger['support'] if trigger else None
    stop,loss,targets = None,None,[]
    buy_fee,sell_fee = .0015,.0025
    if support:
        below = support-_tick(support-1e-9)
        stop = floor(below/_tick(below))*_tick(below)
        if 0<stop<c:
            paid = c*(1+buy_fee)
            loss = paid-stop*(1-sell_fee)
            tail = bs[-63:]
            peaks = {b['high']:b['date'] for a,b,n in zip(tail,tail[1:-1],tail[2:])
                     if b['high']>=max(a['high'],n['high']) and b['high']>min(a['high'],n['high'])
                     and b['high']>max(c,trigger['reference'])}
            targets = [dict(price=h,date=peaks[h],kind='observed_resistance',rrNet=(h*(1-sell_fee)-paid)/loss) for h in sorted(peaks)[:2]]
        else:
            stop = None
        if not targets:
            warnings.append('Resistance teramati di atas entry belum tersedia.')
    rr = targets[0]['rrNet'] if targets else None
    if stop and atr and c-stop<1.5*atr:
        warnings.append('Stop kurang dari 1,5× ATR14; risiko noise meningkat.')
    core = max(
        buyers,
        key=lambda x: (
            x['windows']['21']['netValue']
            if x['windows']['21']['coverage'] >= .8 and x['windows']['21']['netValue'] is not None
            else (x['windows']['10']['netValue'] or -1)
        ),
        default=None,
    )
    if core:
        w21_core, w10_core, l = core['windows']['21'], core['windows']['10'], core['windows']['63']
        m = w21_core if w21_core['coverage'] >= .8 and w21_core.get('netCost') is not None else w10_core
    else:
        m, l = {}, {}
    cost = m.get('netCost')
    f = [(foreign or {}).get(d) for d in days[-5:]]
    i = [(ihsg or {}).get(d) for d in days[-5:]]
    client = sum(f) if len(f)==5 and all(map(_num,f)) else None
    index = i[-1]/i[0]-1 if len(i)==5 and all(_num(v) and v>0 for v in i) else None
    gates = dict(freshData=status in ('ok','partial'),persistentFlow=flow in ('strong','acc'),
                 bullishPhase=phase in ('markup','accumulation'),priceTrigger=trigger is not None,
                 volume=trigger['volumeConfirmed'] if trigger else None,notExtended=not trigger['extended'] if trigger else None,
                 netCostDistance=c<=1.12*cost if c and cost else None,liquidity=liquidity>=5e9 if liquidity is not None else None,
                 structuralStop=(c-stop)/c<=.10 if stop else None,rrNet=rr>=1.5 if rr is not None else None,
                 targetsAvailable=len(targets)==2)
    risk = dict(atr14=atr,medianTradeValue20=liquidity,entry=c if trigger else None,support=support,stopLoss=stop,
                targets=targets,rrNet=rr,buyFee=buy_fee,sellFee=sell_fee,gates=gates)
    peers = [x for x in campaigns if x['brokerOrigin']=='foreign' and x['windows']['10']['coverage']>=.8]
    metrics = dict(campaignConsistency=(2,l['buyDayRatio']>=.7 if l and l['coverage']>=.8 else None),
                   costQuality=(2,m['vwapBuy']>=m['vwapSell'] and cost<c if cost and c and m.get('vwapBuy') and m.get('vwapSell') else None),
                   structure=(2,gates['bullishPhase'] if levels else None),volume=(1,gates['volume']),
                   brokerAlignment=(1,sum(x in buyers for x in peers)>=2 if len(peers)>=2 else None),
                   marketContext=(1,client>0 and index>0 if client is not None and index is not None else None),riskReward=(1,gates['rrNet']))
    components = {
        k: dict(
            max=w,
            points=w if p is True else 0 if p is False else None,
            status='passed' if p is True else 'failed' if p is False else 'unavailable',
            tested=p is not None,
        )
        for k, (w, p) in metrics.items()
    }
    known = [v for v in components.values() if v['points'] is not None]
    score = dict(total=sum(v['points'] for v in known) if known else None,max=10,assessedMax=sum(v['max'] for v in known),components=components)
    rating = ('D' if not gates['freshData'] or phase in ('markdown','distribution') or gates['liquidity'] is False else
              'A' if len(targets)==2 and all(v is True for v in gates.values()) else
              'C' if trigger and (len(targets)<2 or not gates['structuralStop'] or gates['rrNet'] is not True) else
              'B' if gates['persistentFlow'] and phase in ('markup','accumulation','unclassified') else 'C')
    decision = dict(A='BUY_SETUP',B='WATCHLIST_ACTIVE',C='WATCHLIST_PASSIVE',D='WAIT_AND_SEE')[rating]
    if status == 'insufficient': decision = 'WAIT_AND_SEE'
    labels = dict(freshData='Perbarui cakupan sesi EOD.',persistentFlow='Tunggu beli berulang pada jendela 5 (≥3/5 + streak) dan 10 sesi (≥60%).',
                  bullishPhase='Tunggu struktur akumulasi atau markup.',priceTrigger='Tunggu pola harga yang valid.',
                  volume='Konfirmasi volume pemicu.',notExtended='Tunggu harga dekat pemicu.',
                  netCostDistance='Konfirmasi estimasi biaya dan jarak harga maksimal 12%.',liquidity='Konfirmasi likuiditas median Rp5 miliar.',
                  structuralStop='Butuh stop struktural maksimum 10%.',rrNet='Butuh resistance teramati dengan R:R bersih minimal 1,5.',targetsAvailable='Butuh dua target dari swing high teramati.')
    blocked = [labels[k] for k,v in gates.items() if v is not True]
    stages = [
        ('FLOW','Apakah beli berulang?',flow,[f'{len(buyers)} broker beli dan {len(sellers)} broker jual konsisten.'],('freshData','persistentFlow')),
        ('FASE','Apa fase Wyckoff?',phase,evidence+counter,('bullishPhase',)),
        ('TRIGGER','Apakah ada pemicu?',trigger['type'] if trigger else 'tidak ada',trigger['evidence'] if trigger else ['Belum ada pola harga.'],('priceTrigger','volume','notExtended')),
        ('RISK','Apakah risiko lolos?', 'lolos' if rating=='A' else 'terblokir',[f'R:R bersih {rr:.2f}.' if rr is not None else 'R:R bersih belum terukur.'],('netCostDistance','liquidity','structuralStop','rrNet','targetsAvailable')),
    ]
    tree = [dict(nodeId=k,question=q,answer=a,evidence=e,nextNode=stages[j+1][0] if j+1<len(stages) else None,
                 blockedReason=next((labels[g] for g in keys if gates[g] is not True),None)) for j,(k,q,a,e,keys) in enumerate(stages)]
    invalidation = [f'Close di bawah support {support:g}.' if support else 'Close merusak support struktural.',
                    'Broker inti berbalik jual atau fase masuk markdown.']
    plan = None
    if rating == 'A':
        def target(row):
            return dict(price=row['price'], percentage=(row['price']/c-1)*100, rationale=f"Swing high {row['date']}")
        t_lo = _tick(support) if support else _tick(c)
        entry_lo = min(c, ceil(support / t_lo) * t_lo) if support and 0 < c - support <= .04 * c else c
        plan = dict(entryType=trigger['type'],
                    entryZone=dict(low=entry_lo,high=c,rationale='Reclaim terkonfirmasi EOD; R:R dihitung konservatif dari batas atas entryZone (close).'),
                    stopLoss=dict(price=stop,percentage=(stop/c-1)*100,rationale='Di bawah support dengan buffer fraksi harga.'),
                    tp1=target(targets[0]), tp2=target(targets[1]), riskRewardTP1=rr, riskRewardTP2=targets[1]['rrNet'],
                    riskPerShareNet=loss, sampleLotPer1JtRisk=floor(1_000_000 / (100 * loss)) if loss and loss > 0 else None,
                    invalidationConditions=invalidation, holdingPeriod='10–40 sesi, atau lebih cepat jika tesis gugur',
                    positionSizingFormula='floor(riskBudget / (100 × risiko bersih per lembar)); batasi kas dan likuiditas.',
                    warnings=list(warnings))

    def stage_status(idx: int, name: str, keys: tuple[str, ...]) -> str:
        if not gates['freshData']:
            if idx == 0:
                return 'FAIL' if status == 'stale' else 'UNAVAILABLE'
            return 'UNAVAILABLE'
        if idx == 0:
            if not gates['persistentFlow']:
                return 'FAIL'
            return 'WARN' if status == 'partial' else 'PASS'
        if idx == 1:
            if phase in ('markdown', 'distribution'):
                return 'FAIL'
            return 'PASS' if gates['bullishPhase'] else 'UNAVAILABLE'
        if idx == 2:
            if not gates['bullishPhase']:
                return 'UNAVAILABLE'
            if not trigger:
                return 'WARN'
            if gates['volume'] is False or gates['notExtended'] is False:
                return 'FAIL'
            if gates['volume'] is None:
                return 'UNAVAILABLE'
            return 'PASS'
        # RISK
        if not gates['bullishPhase'] or not trigger:
            return 'UNAVAILABLE'
        if any(gates[g] is False for g in keys):
            return 'FAIL'
        if all(gates[g] is True for g in keys):
            return 'WARN' if atr is None else 'PASS'
        return 'UNAVAILABLE'

    return dict(rulesVersion=RULES_VERSION,data_as_of=as_of,source=src,date_range=dict(start=min(prices,default=None),end=max(prices,default=None)),
                number_of_sessions=len(prices),data_quality_status=status,
                fact=dict(ticker=ticker,evaluatedAt=evaluated_at,lastClose=c,lastSession=days[-1] if days else None,
                          calendarSessions=len(days),foreignClientNetValue5=client,ihsgReturnAcross5Sessions=index),
                estimate=dict(coreBroker=core['brokerCode'] if core else None,netCost21=cost,netCostWindow='21' if core and core['windows']['21']['coverage']>=.8 and core['windows']['21'].get('netCost') is not None else '10' if cost is not None else None,atr14=atr),
                opinion=dict(phaseEvidence=evidence,phaseCounterEvidence=counter,structure=levels),rating=rating,decision=decision,
                pipeline=[dict(name=k,status=stage_status(j, k, keys),evidence=e,
                               blockedReason=next((labels[g] for g in keys if gates[g] is not True),None))
                          for j,(k,q,a,e,keys) in enumerate(stages)],tree=tree,campaigns=campaigns,phase=phase,trigger=trigger,flow=flow,risk=risk,score=score,
                tradingPlan=plan,whyNotBuyNow=blocked[0] if blocked else None,requiredConfirmation=blocked,
                invalidationConditions=[f'Close di bawah support {support:g}.' if support else 'Close merusak support struktural.',
                                        'Broker inti berbalik jual atau fase masuk markdown.'],
                nextReviewTrigger='Tinjau setelah EOD sesi berikutnya atau saat support ditembus.',warnings=warnings)
