import json
from datetime import date, timedelta
from pathlib import Path
import unittest

from scripts.decision_contract import validate_snapshot
from scripts.decision_engine import build_market_dominance_series, classify_market_dominance, evaluate
from scripts.decision_inputs import load_inputs


def bar(d, o, h, l, c, v=1000):
    return {'date': d, 'open': o, 'high': h, 'low': l, 'close': c, 'volume': v, 'tradeValue': c*v}


def bdays(end_str='2026-12-04', count=66):
    end = date.fromisoformat(end_str)
    dates = [end - timedelta(days=i) for i in reversed(range(count * 2 + 10))]
    return [d.isoformat() for d in dates if d.weekday() < 5][-count:]


def test_contract_and_insufficient_data_are_safe():
    out = evaluate('TEST', [bar('2026-01-01', 10, 11, 9, 10)], [], ['2026-01-01'], '2026-01-01', '2026-01-02T00:00:00Z')
    assert out['data_quality_status'] == 'insufficient'
    assert out['score']['total'] is None
    assert out['decision'] == 'WAIT_AND_SEE'
    assert out['source'] == ['EODMAX']
    assert out['rulesVersion']
    assert set(out) >= {'fact','estimate','opinion','pipeline','tree','risk','tradingPlan'}
    row = dict(out, ticker='TEST', calendar={'dates': ['2026-01-01'], 'brokers': [], 'rows': []})
    validate_snapshot({'schemaVersion': '1.0.0', 'decisions': [row]})


def test_accumulation_rejection_has_no_one_day_buy():
    dates = [f'2026-01-{i:02d}' for i in range(1, 22)]
    bars = [bar(d, 10, 10.4, 9.8, 10.1 if i < 20 else 10.25, 1000) for i,d in enumerate(dates)]
    flows = [{'date': d, 'brokerCode':'XX', 'brokerOrigin':'foreign', 'buyVolume':100, 'sellVolume':20,
              'buyValue':101000, 'sellValue':19800, 'netValue':81200} for d in dates]
    out = evaluate('TEST', bars, flows, dates, dates[-1], '2026-01-22T00:00:00Z')
    assert out['phase'] in {'accumulation','markup','unclassified'}
    assert out['flow'] in {'strong','acc','mixed','noise'}
    assert all(x['nodeId'] and 'question' in x for x in out['tree'])
    assert out['score'] is not None
    assert out['tradingPlan'] is None or out['decision'] == 'BUY_SETUP'


def test_origin_is_not_ownership_and_missing_atr_is_warning():
    b = [bar(f'2026-02-{i:02d}',10,10.5,9.5,10.2) for i in range(1,22)]
    f = [{'date': x['date'], 'brokerCode':'AB', 'brokerOrigin':'foreign', 'buyVolume':100,'sellVolume':50,'buyValue':100000,'sellValue':50000,'netValue':50000} for x in b]
    out = evaluate('X', b, f, [x['date'] for x in b], b[-1]['date'], '2026-02-22T00:00:00Z')
    assert out['fact']['foreignClientNetValue5'] is None
    assert out['campaigns'][0]['brokerOrigin'] == 'foreign'
    empty = evaluate('X', [], f, [x['date'] for x in b], b[-1]['date'], '2026-02-22T00:00:00Z')
    assert any('ATR' in w for w in empty['warnings'])


def test_calendar_staleness():
    out = evaluate('X', [bar('2026-12-04',10,11,9,10)], [], ['2026-12-04','2026-12-07'], '2026-12-04', '2026-12-07T19:00:00+07:00')
    assert out['data_quality_status'] == 'stale'
    assert out['rating'] == 'D'


def test_windows_and_score():
    days = [f'2026-11-{i:02d}' for i in range(1,22)]
    flows = [dict(date=d, brokerCode='AB', brokerOrigin='foreign', buyVolume=100, sellVolume=0, buyValue=100000, sellValue=0) for d in days if d != days[-2]]
    out = evaluate('X', [bar(d,10,11,9,10) for d in days], flows, days, days[-1], days[-1])
    w = out['campaigns'][0]['windows']['5']
    assert (w['observedSessions'], w['streak'], w['netCost']) == (4,1,10)
    assert sum(c['max'] for c in out['score']['components'].values()) == 10
    assert out['score']['components']['marketContext']['points'] is None


def test_phase_ratings_and_risk():
    from datetime import date, timedelta
    import json
    end = date(2026,12,4)
    dates = [end-timedelta(days=i) for i in reversed(range(100))]
    days = [d.isoformat() for d in dates if d.weekday()<5][-66:]
    for regime, label in [('accumulation','A'),('markup','B'),('distribution','D'),('markdown','D'),('unclassified','D')]:
        bars, flows = [], []
        for i,d in enumerate(days):
            if regime=='markup': c=700+5*i
            elif regime=='markdown': c=1600-8*i
            elif regime=='accumulation': c=1450-10*i if i<40 else 1015
            elif regime=='distribution': c=550+10*i if i<40 else 1015
            else: c=1015
            c+=5*(i%3)
            bars.append(bar(d,c-5,c+10,c-15,c,10_000_000))
            buy,sell=(20,100) if regime in ('distribution','markdown') else (100,20)
            flows.append(dict(date=d,brokerCode='AB',buyVolume=buy,sellVolume=sell,buyValue=buy*100*1005,sellValue=sell*100*1000))
        if regime=='accumulation':
            # Observed prior swing above the range; the final bar rejects support.
            bars[36].update(high=1140)
            # Flat highs around the range avoid incidental lower resistance pivots.
            for row in bars[40:-1]:
                row['high'] = 1025
            bars[-1]=bar(days[-1],1005,1025,995,1015,16_000_000)
            bars[28]=bar(days[28],1170,1240,1160,1180,10_000_000)
        if regime=='unclassified': flows=flows[-1:]
        out=evaluate('SIM',bars,flows,days,days[-1],days[-1]+'T19:00:00+07:00')
        assert (out['phase'],out['rating'])==(regime,label), (regime,out['phase'],out['rating'],out['risk'])
        assert bool(out['tradingPlan'])==(label=='A')
        if label=='A':
            assert out['trigger']['type']=='support_rejection'
            assert out['risk']['stopLoss']<out['risk']['support']
            assert out['risk']['rrNet']>=1.5
            tp = out['tradingPlan']
            assert tp['stopLoss']['price'] < tp['entryZone']['low'] <= tp['entryZone']['high'] < tp['tp1']['price'] < tp['tp2']['price']
        row = dict(out, ticker='SIM', calendar={'dates': days[-21:], 'brokers': ['AB'], 'rows': []})
        validate_snapshot({'schemaVersion': '1.0.0', 'decisions': [row]})
        json.dumps(out,allow_nan=False)


def test_campaign_precedence_5_and_10_sessions():
    days = bdays(count=30)
    bars = [bar(d, 1000, 1020, 990, 1010, 10_000_000) for d in days]
    # Broker baru masuk 10 sesi terakhir (9 hari net buy, 1 flat/kecil, latest buy)
    flows = [
        dict(date=d, brokerCode='AB', brokerOrigin='foreign', buyVolume=120, sellVolume=20,
             buyValue=120 * 100 * 1005, sellValue=20 * 100 * 1000)
        for d in days[-10:]
    ]
    out = evaluate('EARLY', bars, flows, days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert '10' in out['campaigns'][0]['windows']
    assert out['campaigns'][0]['classification'] == 'acc'
    assert out['flow'] == 'acc'
    assert out['data_quality_status'] == 'partial'
    assert out['rating'] == 'B'  # no price trigger -> max B
    assert out['tradingPlan'] is None

    # Jika hanya 5 sesi beli setelah 5 sesi jual berat pada jendela 10 sesi -> gagal 10 sesi
    mixed_10 = [
        dict(date=d, brokerCode='AB', brokerOrigin='foreign', buyVolume=10, sellVolume=120,
             buyValue=10_000_000, sellValue=120_000_000)
        for d in days[-10:-5]
    ] + flows[-5:]
    out2 = evaluate('FAIL10', bars, mixed_10, days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert out2['flow'] not in ('acc', 'strong')
    assert out2['rating'] in ('C', 'D')


def test_mixed_regime_low_rr_and_no_row_vs_flat():
    days = bdays(count=25)
    bars = [bar(d, 1000, 1020, 990, 1010, 10_000_000) for d in days]
    # Two opposing brokers -> mixed -> C
    flows = []
    for d in days:
        flows.append(dict(date=d, brokerCode='AB', brokerOrigin='foreign', buyVolume=120, sellVolume=20, buyValue=12_000_000, sellValue=2_000_000))
        flows.append(dict(date=d, brokerCode='CD', brokerOrigin='domestic', buyVolume=20, sellVolume=120, buyValue=2_000_000, sellValue=12_000_000))
    mixed = evaluate('MIX', bars, flows, days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert mixed['flow'] == 'mixed'
    assert mixed['rating'] == 'C'
    assert mixed['tradingPlan'] is None

    # Flat row (netValue == 0) enters denominator, whereas missing row does not
    flat_flows = [dict(date=d, brokerCode='AB', buyVolume=50, sellVolume=50, buyValue=5_000_000, sellValue=5_000_000) for d in days[-10:]]
    flat_out = evaluate('FLAT', bars, flat_flows, days, days[-1], days[-1] + 'T19:00:00+07:00')
    w10 = flat_out['campaigns'][0]['windows']['10']
    assert w10['observedSessions'] == 10
    assert w10['buyDayRatio'] == 0.0
    assert w10['netCost'] is None  # netLot <= 0 must not compute cost

    # Missing bar in recent 21 sessions breaks contiguous window -> insufficient
    gapped_bars = [b for b in bars if b['date'] != days[-5]]
    gap_out = evaluate('GAP', gapped_bars, flows[:25], days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert gap_out['data_quality_status'] == 'insufficient'
    assert gap_out['rating'] == 'D'

    # Trailing missing session marks stock stale/D but preserves prior 24 bars (close/ATR/phase)
    lagging_bars = bars[:-1]
    lag_out = evaluate('LAG', lagging_bars, flows[:-1], days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert lag_out['data_quality_status'] == 'stale'
    assert lag_out['rating'] == 'D'
    assert lag_out['fact']['lastClose'] == lagging_bars[-1]['close']
    assert lag_out['risk']['atr14'] is not None


def test_exchange_holidays_prevent_false_staleness():
    # Evaluate on Friday 2026-12-25 (Christmas weekday holiday) with snapshot on 2026-12-24
    days = bdays(end_str='2026-12-24', count=30)
    bars = [bar(d, 1000, 1020, 990, 1010, 10_000_000) for d in days]
    flows = [dict(date=d, brokerCode='AB', brokerOrigin='foreign', buyVolume=120, sellVolume=20,
                  buyValue=12_000_000, sellValue=2_000_000) for d in days]
    no_holiday = evaluate('HOL', bars, flows, days, '2026-12-24', '2026-12-25T19:00:00+07:00')
    assert no_holiday['data_quality_status'] == 'stale'

    with_holiday = evaluate('HOL', bars, flows, days, '2026-12-24', '2026-12-25T19:00:00+07:00', holidays=['2026-12-25'])
    assert with_holiday['data_quality_status'] != 'stale'
    assert with_holiday['rating'] == 'B'


def test_future_leakage_tick_boundaries_and_contract_rejection():
    days = bdays(count=30)
    bars = [bar(d, 1000, 1020, 990, 1010, 10_000_000) for d in days]
    # Add future bar beyond as_of
    future_day = '2026-12-10'
    bars_with_future = bars + [bar(future_day, 2000, 2100, 1950, 2050, 50_000_000)]
    flows = [dict(date=d, brokerCode='AB', buyVolume=100, sellVolume=20, buyValue=10_000_000, sellValue=2_000_000) for d in days]
    out = evaluate('FUT', bars_with_future, flows, days + [future_day], days[-1], days[-1] + 'T19:00:00+07:00')
    assert out['fact']['lastClose'] == 1010
    assert any('masa depan' in w.lower() or 'future' in w.lower() for w in out['warnings'])

    # Score components must carry status
    for comp in out['score']['components'].values():
        assert comp['status'] in ('passed', 'failed', 'unavailable')

    # Contract must reject NaN, missing rulesVersion, or non-A tradingPlan
    bad = dict(out, ticker='FUT', rulesVersion='1.0.0', rating='B', decision='WATCHLIST_ACTIVE',
               tradingPlan={'entryType': 'x'}, calendar={'dates': days[-10:], 'brokers': ['AB'], 'rows': []})
    try:
        validate_snapshot({'schemaVersion': '1.0.0', 'decisions': [bad]})
        assert False, 'Should reject non-A with tradingPlan'
    except ValueError:
        pass


def test_low_rr_one_day_spike_and_tick_boundaries():
    from scripts.decision_engine import _tick
    assert (_tick(199), _tick(200), _tick(499), _tick(500), _tick(1999), _tick(2000), _tick(4999), _tick(5000)) == (1, 2, 2, 5, 5, 10, 10, 25)

    days = bdays(count=66)
    # Build accumulation with support_rejection at the end, yet nearest peak too close -> R:R < 1.5 -> C
    bars = []
    for i, d in enumerate(days):
        c = 1450 - 10 * i if i < 40 else 1015
        c += 5 * (i % 3)
        bars.append(bar(d, c - 5, c + 10, c - 15, c, 10_000_000))
    bars[28] = bar(days[28], 1170, 1240, 1160, 1180, 10_000_000)
    for row in bars[40:-1]:
        row['high'] = 1025
    # Resistance peaks at 1030 and 1035 -> reward 15 vs risk ~20 -> R:R < 1.5
    bars[45]['high'] = 1030
    bars[50]['high'] = 1035
    bars[-1] = bar(days[-1], 1005, 1025, 995, 1015, 16_000_000)
    flows = [dict(date=d, brokerCode='AB', buyVolume=100, sellVolume=20, buyValue=100*100*1005, sellValue=20*100*1000) for d in days]
    low_rr = evaluate('LOWRR', bars, flows, days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert low_rr['trigger'] is not None
    assert low_rr['risk']['rrNet'] < 1.5
    assert low_rr['rating'] == 'C'
    assert low_rr['tradingPlan'] is None

    # One-day flow spike never yields A
    spike = evaluate('SPIKE', bars, flows[-1:], days, days[-1], days[-1] + 'T19:00:00+07:00')
    assert spike['rating'] == 'D'
    assert spike['tradingPlan'] is None


def load_tests(loader, tests, pattern):
    import unittest
    return unittest.TestSuite(unittest.FunctionTestCase(fn) for name,fn in globals().items() if name.startswith('test_'))


def test_market_dominance_series_classification_and_missing():
    days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']
    bars = {
        '2026-12-01': {'date': '2026-12-01', 'tradeValue': 100_000_000_000},
        '2026-12-02': {'date': '2026-12-02', 'tradeValue': 100_000_000_000},
        '2026-12-03': {'date': '2026-12-03', 'tradeValue': 100_000_000_000},
        '2026-12-04': {'date': '2026-12-04', 'tradeValue': 0},
    }
    foreign = {
        '2026-12-01': 12_000_000_000,   # +12.0% -> FOREIGN
        '2026-12-02': -8_500_000_000,   # -8.5%  -> DOMESTIC
        '2026-12-03': 3_200_000_000,    # +3.2%  -> NETRAL (< 5%)
        '2026-12-04': 5_000_000_000,    # turnover 0 -> None + reason
    }
    series = build_market_dominance_series(days, bars, foreign)
    assert len(series) == 5
    assert series[0] == {'r': 'FOREIGN', 'f': 12_000_000_000, 'p': 12.0}
    assert series[1] == {'r': 'DOMESTIC', 'f': -8_500_000_000, 'p': -8.5}
    assert series[2] == {'r': 'NETRAL', 'f': 3_200_000_000, 'p': 3.2}
    assert series[3]['r'] is None and series[3]['why'] == 'no_turnover'
    assert series[4]['r'] is None and series[4]['why'] == 'no_foreign_flow'

    with open('data/decisions.json', 'r', encoding='utf-8') as f:
        live = json.load(f)
    sample = live['decisions'][0]['calendar']
    assert 'dominance' in sample and len(sample['dominance']) == len(sample['dates'])


def test_load_inputs_preserves_all_mcp_broker_rows_for_coverage():
    inputs = load_inputs(Path('data/raw'))
    bbri = next((x for x in inputs if x['ticker'] == 'BBRI'), None)
    assert bbri is not None, 'BBRI must be present in loaded inputs'
    out = evaluate(
        bbri['ticker'],
        bbri['bars'],
        bbri['flows'],
        bbri['sessions'],
        bbri['as_of'],
        '2026-12-16T00:00:00+07:00',
        foreign=bbri['foreign'],
        ihsg=bbri['ihsg'],
        holidays=bbri['holidays'],
    )
    assert out['flow'] in ('strong', 'acc', 'mixed', 'dist'), f"Expected real flow verdict for BBRI, got {out['flow']}"
    assert out['flow'] != 'insufficient'
    assert classify_market_dominance(6_000_000_000, 100_000_000_000) == ('FOREIGN', 6.0, None)
    assert classify_market_dominance(-6_000_000_000, 100_000_000_000) == ('DOMESTIC', -6.0, None)
    assert classify_market_dominance(None, 100_000_000_000) == (None, None, 'no_foreign_flow')


if __name__ == '__main__':
    import unittest
    unittest.main()
